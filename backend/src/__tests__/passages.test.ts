import { describe, expect, it } from 'vitest';
import { passagesOf, rebuild } from '../changesets/passages';

const cases: [string, string, string][] = [
  ['an edit among paragraphs', 'One.\n\nTwo.\n\nThree.\n', 'One.\n\nTwo, changed.\n\nThree.\n\nFour.\n'],
  ['no newline at the end', 'One.\n\nTwo.', 'One!\n\nTwo.\n'],
  ['Windows line ends', 'One.\r\nTwo.\r\n', 'One.\r\nTwo!\r\n'],
  ['text without spaces', '昔々、\n\nある所に\n', '昔々、\n\n別の所に\n'],
  ['everything replaced', 'Old.\n', 'New.\n\nNewer.\n'],
  ['a passage cut', 'One.\n\nTwo.\n\nThree.\n', 'One.\n\nThree.\n'],
];

describe('passages of a change', () => {
  it.each(cases)('puts both texts back exactly: %s', (_name, before, after) => {
    const passages = passagesOf({ before, after });
    const all = new Set(passages.flatMap((p) => (p.kind === 'change' ? [p.n] : [])));
    expect(all.size).toBeGreaterThan(0);
    expect(rebuild(passages, new Set())).toBe(after);
    expect(rebuild(passages, all)).toBe(before);
  });

  it('rejects one passage and keeps the others', () => {
    const [, before, after] = cases[0] ?? ['', '', ''];
    expect(rebuild(passagesOf({ before, after }), new Set([0]))).toBe('One.\n\nTwo.\n\nThree.\n\nFour.\n');
  });
});
