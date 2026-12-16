import { describe, expect, it } from 'vitest';
import { applyWrite, applyWrites, type FileWrite } from '../changesets/fileWrites';

const write = (path: string, w: Partial<FileWrite>): FileWrite => ({ path, edits: [], content: '', remove: false, ...w });

describe('file writes', () => {
  it('applies exact-passage edits in order, in any language', () => {
    const r = applyWrite('Ana vio el río.\n\n彼女は川を見た。\n', write('a.md', { edits: [{ find: 'el río', replace: 'el mar' }, { find: '川', replace: '海' }] }));
    expect(r).toEqual({ text: 'Ana vio el mar.\n\n彼女は海を見た。\n', failures: [] });
  });

  it('skips and reports an edit that is missing or ambiguous, and applies the rest', () => {
    const r = applyWrite('one two one', write('a.md', { edits: [{ find: 'one', replace: '1' }, { find: 'three', replace: '3' }, { find: 'two', replace: '2' }] }));
    expect(r.text).toBe('one 2 one');
    expect(r.failures.map((f) => [f.edit, f.reason])).toEqual([
      [1, 'the passage occurs 2 times; include more of the text around it so it occurs once'],
      [2, 'the passage is not in the file as it stands now'],
    ]);
  });

  it('takes the whole content for a new file, deletes on remove, and treats replacement text literally', () => {
    expect(applyWrite(undefined, write('n.md', { content: 'new' })).text).toBe('new');
    expect(applyWrite('old', write('n.md', { remove: true })).text).toBeNull();
    expect(applyWrite('price', write('n.md', { edits: [{ find: 'price', replace: '$& and $1' }] })).text).toBe('$& and $1');
    expect(applyWrite(undefined, write('n.md', { edits: [{ find: 'x', replace: 'y' }] })).failures[0]?.reason).toContain('does not exist');
  });

  it('asks once for corrections, with the file as it stands, and reports what still fails', async () => {
    const files = { 'a.md': 'alpha beta gamma' };
    const seen: string[] = [];
    const out = await applyWrites(files, [write('a.md', { edits: [{ find: 'alpha', replace: 'A' }, { find: 'BETA', replace: 'B' }, { find: 'delta', replace: 'D' }] })], async (failures, current) => {
      seen.push(current['a.md'] ?? '');
      expect(failures.map((f) => f.find)).toEqual(['BETA', 'delta']);
      return [write('a.md', { edits: [{ find: 'beta', replace: 'B' }, { find: 'delta', replace: 'D' }] })];
    });
    expect(seen).toEqual(['A beta gamma']);
    expect(files['a.md']).toBe('A B gamma');
    expect(out.failures.map((f) => f.find)).toEqual(['delta']);
    expect([...out.changed.keys()]).toEqual(['a.md']);
  });
});
