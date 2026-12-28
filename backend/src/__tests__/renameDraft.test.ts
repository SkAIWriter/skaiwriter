import { afterEach, describe, expect, it } from 'vitest';
import { renameProblem, type RenameDraftRequest } from '@skai/shared';
import { listProfiles, readLayout, saveLayout } from '../build/profiles';
import { asIsIntents } from '../changesets/asIs';
import { authorshipReport, readProvenance, renderAuthorship } from '../changesets/provenance';
import { renameDraftFiles } from '../changesets/renameDraft';
import { addIntents, readPending, updatePending } from '../changesets/service';
import { readCanvasFile, saveCanvasFile } from '../projects/canvas';
import { readDraft } from '../projects/content';
import { excludedFiles, setInPublication } from '../projects/publication';
import { ALL_FIELDS, tempWorkspace } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

const ONE = '# One\n\nThe pond was still.\n';
const TWO = '# Two\n\nA fish jumped.\n';
const SWAP = [
  { from: 'chapter-01.md', to: 'chapter-02.md' },
  { from: 'chapter-02.md', to: 'chapter-01.md' },
];
const swap = (version: number, updateSauce = false): RenameDraftRequest => ({ version, files: SWAP, updateSauce });

async function project() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const store = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'AGENT_TEST_rename' }));
  await store.writeAssistant('assistant/sauce/plot.md', '# Plot\n\nChapter 1: the pond.\n');
  await store.writeVersion(1, { 'draft/chapter-01.md': ONE, 'draft/chapter-02.md': TWO, 'draft/notes.md': 'Notes.\n' }, { 'images/pond.png': new Uint8Array([1, 2, 3]) });
  return store;
}

describe('renaming draft files (spec §10.9)', () => {
  it('saves the same text under the new names as the next version, swaps included', async () => {
    const store = await project();
    expect(await renameDraftFiles(store, swap(1))).toBe(2);
    expect((await readDraft(store)).files).toEqual({ 'chapter-01.md': TWO, 'chapter-02.md': ONE, 'notes.md': 'Notes.\n' });
    expect((await readDraft(store, 1)).files['chapter-01.md']).toBe(ONE);
    expect(await store.read('output/v0002/sauce/plot.md')).toContain('Chapter 1');
    expect([...(await store.readBytes('output/v0002/images/pond.png'))]).toEqual([1, 2, 3]);
    // Nothing waits unless the author asked for it.
    expect((await readPending(store))?.intents ?? []).toEqual([]);
  });

  it('takes along everything kept by file name', async () => {
    const store = await project();
    const slug = (await listProfiles(store))[0]?.slug ?? '';
    await saveLayout(store, slug, { css: 'p{}', sheets: 'none', paper: { width: 0, height: 0 }, leaveOut: ['chapter-01.md', 'gone.md'], understood: '' });
    await setInPublication(store, 'output/v0001/draft/chapter-01.md', false);
    await saveCanvasFile(store, 'output/v0001/draft/chapter-01.md', `${ONE}More.\n`);
    await saveCanvasFile(store, 'output/v0001/draft/notes.md', 'More notes.\n');
    await saveCanvasFile(store, 'assistant/sauce/plot.md', '# Plot\n\nMine.\n');
    await addIntents(store, [{ source: 'voice', summary: 'Slower', detail: '', verbatim: [], authorRef: '', anchor: { path: 'draft/chapter-02.md', version: 1, passage: 3, excerpt: 'A fish' } }]);

    await renameDraftFiles(store, swap(1, true));
    expect(await excludedFiles(store, await store.readMeta(), 2)).toEqual(['chapter-02.md']);
    expect((await readLayout(store, slug))?.leaveOut).toEqual(['chapter-02.md', 'gone.md']);
    expect((await readCanvasFile(store, 'output/v0002/draft/chapter-02.md')).pendingEdit).toBe(`${ONE}More.\n`);
    expect((await readCanvasFile(store, 'output/v0002/draft/chapter-01.md')).pendingEdit).toBeNull();
    const intents = (await readPending(store))?.intents ?? [];
    expect(intents.map((i) => i.summary)).toEqual(['Direct edit to the draft: chapter-02.md', 'Direct edit to the draft: notes.md', 'Direct edit to sauce: plot.md', 'Slower', 'Update sauce for 2 renamed draft files']);
    expect(intents[3]?.anchor).toMatchObject({ path: 'draft/chapter-01.md', version: 2, passage: 3 });
    expect(intents[4]?.detail).toContain('- chapter-01.md → chapter-02.md');
    // Every edit can still be saved as it is, sauce's too: a rename doesn't change sauce.
    expect(await asIsIntents(store, intents)).toHaveLength(3);
  });

  it('does not exclude a file that takes the name of an excluded one long gone', async () => {
    const store = await project();
    await store.writeMeta({ ...(await store.readMeta()), notPublished: ['scratch.md'] });
    await renameDraftFiles(store, { version: 1, files: [{ from: 'notes.md', to: 'scratch.md' }], updateSauce: false });
    expect(await excludedFiles(store, await store.readMeta(), 2)).toEqual([]);
  });

  it('keeps each file’s own history in the authorship report', async () => {
    const store = await project();
    await authorshipReport(store);
    const record = await readProvenance(store, 1);
    expect(record?.renames).toEqual([]);
    await renameDraftFiles(store, swap(1));
    const second = await readProvenance(store, 2);
    expect(second?.renames).toEqual(SWAP);
    expect(second?.files.some((f) => f.changed)).toBe(false);
    const report = await authorshipReport(store);
    expect(report.integrityProblems).toEqual([]);
    const text = await store.read(report.path);
    expect(text).toContain('Files renamed by the author, with their text unchanged');
    expect(text).toContain('- chapter-01.md → chapter-02.md');

    // After a swap each chapter still has its own writer, not the one of the chapter that had its name.
    if (!record || !second) throw new Error('no record');
    const written = { ...record, files: record.files.map((f) => ({ ...f, changed: true, writtenBy: [f.path === 'draft/chapter-01.md' ? 'writer of One' : 'writer of Two'] })) };
    const swapped = await renderAuthorship(store, [written, second], []);
    expect(swapped).toMatch(/\*\*chapter-02\.md\*\*.*last changed in v1 · written by writer of One/);
    expect(swapped).toMatch(/\*\*chapter-01\.md\*\*.*last changed in v1 · written by writer of Two/);
  });

  it('refuses during a merge, on an old version, and names that can’t be', async () => {
    const store = await project();
    await expect(renameDraftFiles(store, swap(9))).rejects.toThrow(/newer version/);
    await expect(renameDraftFiles(store, { version: 1, files: [{ from: 'notes.md', to: 'chapter-01.md' }], updateSauce: false })).rejects.toThrow(/Two files/);
    await saveCanvasFile(store, 'output/v0001/draft/notes.md', 'x\n');
    await updatePending(store, (cs) => {
      cs.merge = {
        id: 'm', startedAt: '', intentIds: [], parameters: { kind: 'full', proofread: 'whole', maxRounds: 1, stopAt: 'minor', budgetUsd: 1, stopWhenStuck: true, atEnd: 'wait' }, guidance: [], round: 1, startSpentUsd: 0, seconds: 0,
        pauseRequested: false, seen: [], errors: [], ended: '', phase: 'merging', traceIds: [], excluded: [], excludedRef: '', review: { changes: {}, decisions: {} },
      };
    });
    await expect(renameDraftFiles(store, swap(1))).rejects.toThrow(/merge is in progress/);
    expect(await store.latestVersion()).toBe(1);

    const names = ['a.md', 'b.md'];
    const problem = (to: string) => renameProblem(names, [{ from: 'a.md', to }]);
    expect(problem('c.md')).toBeNull();
    expect(problem('第一章.md')).toBeNull();
    expect(problem('A.md')).toBeNull();
    for (const bad of ['B.md', '.md', ' .md', 'x/y.md', '../y.md', 'c.txt', 'c?.md', '.c.md', 'c .md', `${'c'.repeat(200)}.md`]) expect(problem(bad), bad).not.toBeNull();
  });
});
