import { afterEach, describe, expect, it } from 'vitest';
import { projectOverview } from '../projects/overview';
import { ALL_FIELDS, tempWorkspace } from './helpers';
import { PENDING_CHANGESET } from '../projects/folders';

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
    expect(empty.nextStep).toBe('start');

    await store.recordAuthorInput('chat', 'idea', 'A story about a pond.');
    expect((await projectOverview(store)).nextStep).toBe('keep-talking');
    await store.writeAssistant(PENDING_CHANGESET, JSON.stringify({ intents: [{ id: 'i1', dropped: false }, { id: 'i2', dropped: true }] }));
    expect(await projectOverview(store)).toMatchObject({ nextStep: 'merge', pendingIntents: 1 });

    await store.writeVersion(1, { 'draft/chapter-01.md': '# One\n\nThe pond was still.\n', 'draft/chapter-02.md': 'Then a fish jumped, twice.\n' });
    const one = await projectOverview(store);
    // Intents still wait (a test writes the version directly): merging stays the next step.
    await store.writeAssistant(PENDING_CHANGESET, JSON.stringify({ intents: [] }));
    expect((await projectOverview(store)).nextStep).toBe('edit-or-publish');
    expect(one).toMatchObject({ nextStep: 'merge', version: 1, chapters: 2, words: 10, outputs: { ebookProblem: null, audio: false } });
  });
});
