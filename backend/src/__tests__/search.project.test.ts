import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { saveCanvasFile } from '../projects/canvas';
import type { ProjectStore } from '../projects/projectStore';
import { searchProject } from '../projects/search';
import { ALL_FIELDS, tempWorkspace } from './helpers';

const CHAPTER = '# One\n\nThe fox’s  tail was still.\nCafé lights. A FOX again.\n';
let t: ReturnType<typeof tempWorkspace>;
let store: ProjectStore;
beforeEach(async () => {
  t = tempWorkspace();
  store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
  await store.writeVersion(1, { 'draft/chapter-01.md': 'An old fox slept.\n' });
  await store.writeVersion(2, { 'draft/chapter-01.md': CHAPTER, 'draft/chapter-02.md': 'The doorknob.\n' });
  await store.writeAssistant('assistant/sauce/animals.md', 'The fox sleeps by day.\n');
  await store.writeAssistant('assistant/runs/r1/brief.md', 'A fox in a brief.\n');
});
afterEach(() => t.cleanup());

const paths = async (q: string, older = false) => (await searchProject(store, q, older)).files.map((f) => f.path);

describe('searching a project', () => {
  it('finds the words in the current draft, then sauce and what the author said, and never in working files', async () => {
    const note = await store.recordAuthorInput('chat', 'make the fox smarter', 'Make the fox smarter.', 'md');
    const { files, total } = await searchProject(store, 'fox', false);
    expect(files.map((f) => [f.path, f.group, f.total])).toEqual([
      ['output/v0002/draft/chapter-01.md', 'draft', 2],
      ['assistant/sauce/animals.md', 'sauce', 1],
      [note, 'notes', 1],
    ]);
    expect(total).toBe(4);
    expect(files[2]).toMatchObject({ name: 'make the fox smarter', at: expect.stringMatching(/^\d{4}-/) });
  });

  it('ignores capitals, accents, curly quotes and spacing, and says exactly where the words are', async () => {
    for (const q of ["the fox's tail", 'THE FOX’S TAIL', 'still. cafe lights']) {
      const hit = (await searchProject(store, q, false)).files[0]?.hits[0];
      expect(CHAPTER.slice(hit?.from ?? 0, (hit?.from ?? 0) + (hit?.text.length ?? 0))).toBe(hit?.text);
    }
    expect((await searchProject(store, "fox's tail was", false)).files[0]?.hits).toEqual([{ from: 11, before: '# One The ', text: 'fox’s  tail was', after: ' still. Café lights. A FOX again. ' }]);
    expect(await paths('fox.*')).toEqual([]);
  });

  it('searches older versions only when asked, after everything else', async () => {
    expect(await paths('old fox')).toEqual([]);
    expect(await paths('old fox', true)).toEqual(['output/v0001/draft/chapter-01.md']);
  });

  it('searches an edit that waits to merge instead of the saved text, as the canvas shows it', async () => {
    await saveCanvasFile(store, 'output/v0002/draft/chapter-02.md', 'The windowsill.\n');
    expect(await paths('windowsill')).toEqual(['output/v0002/draft/chapter-02.md']);
    expect(await paths('doorknob')).toEqual([]);
  });

  it('searches unsaved typing first, in place of the waiting edit and the saved text', async () => {
    const path = 'output/v0002/draft/chapter-02.md';
    await saveCanvasFile(store, path, 'The windowsill.\n');
    const typed = 'The skylight.\n';
    const find = async (q: string) => (await searchProject(store, q, false, { [path]: typed })).files.map((f) => [f.path, f.hits[0]?.from]);
    expect(await find('skylight')).toEqual([[path, 4]]);
    expect(await find('windowsill')).toEqual([]);
    expect(await find('doorknob')).toEqual([]);
  });

  it('finds a file by its name', async () => {
    expect((await searchProject(store, 'chapter 02', false)).files).toMatchObject([{ path: 'output/v0002/draft/chapter-02.md', total: 0, hits: [] }]);
  });
});
