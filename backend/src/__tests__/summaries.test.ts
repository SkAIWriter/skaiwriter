import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider, ALL_FIELDS, tempWorkspace } from './helpers';
import { chapterSummaries, EDITED_NOTE, renderDraftIndex } from '../changesets/summaries';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

let cleanup = () => {};
afterEach(() => cleanup());

describe('chapter summaries', () => {
  it('summarizes each chapter text once, and again only when its words change', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const seen: string[] = [];
    fake.provider = new FakeProvider({
      'continuity_chapter-summary': (req) => {
        const text = req.messages.at(-1)?.content ?? '';
        seen.push(text.includes('Ana') ? 'one' : 'two');
        return { summary: text.includes('Ana') ? 'Ana sees the river.' : 'Ben leaves.' };
      },
    });
    const draft = { 'chapter-01.md': 'Ana vio el río.', 'chapter-02.md': 'Ben left.' };
    expect(await chapterSummaries(store, draft, { traceId: 't' })).toEqual({ 'chapter-01.md': 'Ana sees the river.', 'chapter-02.md': 'Ben leaves.' });
    await chapterSummaries(store, draft, { traceId: 't' });
    await chapterSummaries(store, { ...draft, 'chapter-02.md': 'Ben left at dawn.' }, { traceId: 't' });
    expect(seen.sort()).toEqual(['one', 'two', 'two']);
    expect(renderDraftIndex('The draft', draft, { 'chapter-01.md': 'Ana sees the river.' })).toContain('### chapter-01.md (15 characters)\n\nAna sees the river.');
  });

  it("keeps a chapter's last summary, marked, when a later round of a merge has edited it, and never for a chapter with none", async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    let calls = 0;
    fake.provider = new FakeProvider({
      'continuity_chapter-summary': () => {
        calls += 1;
        return { summary: `Summary ${calls}.` };
      },
    });
    await chapterSummaries(store, { 'chapter-01.md': 'Ana saw the river.' }, { traceId: 't' });
    expect(calls).toBe(1);
    // A later round: chapter 1 was edited, chapter 2 is new and has never been summarized.
    const later = await chapterSummaries(store, { 'chapter-01.md': 'Ana saw the wide river.', 'chapter-02.md': 'Ben left.' }, { traceId: 't' }, { reuseEdited: true });
    expect(calls).toBe(2);
    expect(later['chapter-01.md']).toBe(`${EDITED_NOTE}\n\nSummary 1.`);
    expect(later['chapter-02.md']).toBe('Summary 2.');
    // The next merge's first round writes a fresh one.
    const fresh = await chapterSummaries(store, { 'chapter-01.md': 'Ana saw the wide river.' }, { traceId: 't' });
    expect(calls).toBe(3);
    expect(fresh['chapter-01.md']).toBe('Summary 3.');
  });
});
