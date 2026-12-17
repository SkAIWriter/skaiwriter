import { afterEach, describe, expect, it } from 'vitest';
import { projectOverview } from '../projects/overview';
import { ALL_FIELDS, tempWorkspace } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

describe('the project home page', () => {
  it('starts empty, then counts the latest draft and says what can be published', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'AGENT_TEST_overview' }));

    const empty = await projectOverview(store);
    expect(empty).toMatchObject({ version: 0, chapters: 0, words: 0, pictures: 0, pendingIntents: 0, outputs: { pdfs: [], covers: 0, currentCover: null, audio: false } });
    expect(empty.outputs.ebookProblem).toMatch(/no draft yet/);
    expect(empty.lastWorkedAt).not.toBeNull();

    await store.writeVersion(1, { 'draft/chapter-01.md': '# One\n\nThe pond was still.\n', 'draft/chapter-02.md': 'Then a fish jumped, twice.\n' });
    const one = await projectOverview(store);
    expect(one).toMatchObject({ version: 1, chapters: 2, words: 10, outputs: { ebookProblem: null, audio: false } });
  });
});
