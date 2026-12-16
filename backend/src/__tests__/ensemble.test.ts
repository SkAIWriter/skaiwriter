import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeSet } from '@skai/shared';
import { encodeProjectId } from '@skai/shared';
import { buildServer } from '../server';
import { LlmConnectionError } from '../providers/llm/types';
import { addKept } from '../projects/keepExact';
import { sendChat } from '../producer/chat';
import { ALL_FIELDS, FakeProvider, mergeNow, tempWorkspace, type Responder } from './helpers';
import { promptOf } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown, noKey: new Set<string>() }));
vi.mock('../providers/llm/registry', () => ({
  // A provider in noKey falls back, as it would with no API key.
  resolveModel: (provider: string, model: string) => ({
    provider: fake.provider,
    model: model || 'claude-opus-5-5',
    ...(fake.noKey.has(provider) ? { substitutedFrom: `${provider}/(default)` } : {}),
  }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

const CHAPTER = 'chapter-02.md';
const candidate = (who: string): Responder => () => ({ content: `# Two\n\nThe ${who} version.\n`, notes: `${who} notes` });

const responders: Record<string, Responder> = {
  producer_chat: () => ({ reply: 'Captured.', intents: [{ summary: 'Write chapter 2', detail: 'Wren meets Otto Vale.', verbatim: [] }] }),
  'continuity_sauce-update': () => ({
    files: [{ path: 'characters/otto.md', content: '# Otto\n\n- Otto Vale is a lawyer. {story · author · planned · fact}\n', intentIds: [] }],
    chapterPlan: [{ path: CHAPTER, change: 'new', brief: 'Wren meets Otto.', intentIds: [] }],
  }),
  'drafter-claude_candidate': candidate('Claude'),
  'drafter-gpt_candidate': candidate('GPT'),
  'drafter-gemini_candidate': candidate('Gemini'),
  continuity_check: (req) => {
    // Only the brief: the shared material holds the committed draft, which every check sees.
    const brief = req.messages.at(-1)?.content ?? '';
    // The candidates' review sees one candidate; the final review sees the composed chapter.
    if (brief.includes('The GPT version')) return { findings: [{ severity: 'issue', text: 'GPT has Otto as a judge.' }] };
    if (brief.includes('Composed') && !brief.includes('[0]')) return { findings: [{ severity: 'issue', text: 'Otto is named twice.' }] };
    return { findings: [] };
  },
  audience_check: () => ({ findings: [] }),
  // The kept line is the author's own writing, so Voice has a benchmark and runs.
  voice_check: () => ({ findings: [] }),
  composer_compose: () => ({
    content: '# Two\n\nComposed: Wren meets Otto Vale.\n',
    used: [{ candidate: 'A', what: 'the opening' }, { candidate: 'B', what: 'nothing' }],
    keptConflicts: ['[kept-1] The plan moves this line out of the chapter.'],
    notes: 'Opened with Claude, avoided GPT\'s judge.',
  }),
  'composer_revise-1': () => ({ files: [{ path: CHAPTER, content: '# Two\n\nComposed and fixed: Wren meets Otto.\n', intentIds: [] }] }),
  'continuity_sauce-catchup': () => ({ files: [{ path: 'places/office.md', content: "# Office\n\n- Otto's office is above a pawnshop. {story · ai · committed · fact}\n" }] }),
  'producer_merge-summary': () => ({ summary: 'Composed chapter 2.' }),
};

let cleanup = () => {};
let provider: FakeProvider;
beforeEach(() => {
  provider = new FakeProvider(responders);
  fake.provider = provider;
  fake.noKey = new Set(['gemini', 'xai']);
});
afterEach(() => cleanup());

async function merge() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  const path = await t.workspace.createProject('', ALL_FIELDS);
  const store = t.workspace.project(path);
  await addKept(store, 'Your call is important to the reactor.', 'chapter 2', 'author/chat/x.md');
  const pid = encodeProjectId(path);
  await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'write chapter 2' } });
  await mergeNow(store);
  const cs = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/changeset` })).json<ChangeSet>();
  return { cs, store };
}

describe('writing a new chapter several ways', () => {
  it('drafts with every candidate that has a key, checks each, composes, reviews the result and updates sauce', async () => {
    const { cs, store } = await merge();
    expect(cs.merge?.pause).toBeUndefined();
    const names = provider.names();
    // Gemini has no key, so its candidate is skipped rather than run on another provider.
    expect(names).toContain('drafter-claude_candidate');
    expect(names).toContain('drafter-gpt_candidate');
    expect(names).not.toContain('drafter-gemini_candidate');
    expect(names).not.toContain('drafter_draft');
    // Every candidate was checked before the Composer wrote.
    expect(names.indexOf('composer_compose')).toBeGreaterThan(names.lastIndexOf('drafter-gpt_candidate'));
    const composeBrief = promptOf(provider.calls.find((c) => c.json?.name === 'composer_compose'));
    expect(composeBrief).toContain('GPT has Otto as a judge.');
    expect(composeBrief).toContain('The Claude version');
    // The final chapter goes through the normal review, and the Composer makes the revisions.
    expect(names).toContain('composer_revise-1');
    expect(names).not.toContain('drafter_revise-1');
    const chapter = cs.proposal?.fileChanges.find((c) => c.path === `draft/${CHAPTER}`);
    expect(chapter?.after).toContain('Composed and fixed');
    // What the draft introduced is in sauce, marked as coming from the draft.
    expect(cs.proposal?.sauceFromDraft).toEqual(['sauce/places/office.md']);
    expect(cs.proposal?.fileChanges.some((c) => c.path === 'sauce/places/office.md')).toBe(true);
    // The report says how the chapter was made, and the candidates can be read.
    const report = cs.proposal?.ensembles[0];
    expect(report?.path).toBe(`draft/${CHAPTER}`);
    expect(report?.candidates.map((c) => [c.agent, c.used])).toEqual([
      ['drafter-claude', 'the opening'],
      ['drafter-gpt', 'nothing'],
    ]);
    expect(report?.candidates[1]?.findings).toBe(1);
    expect(report?.skipped[0]).toContain('drafter-gemini');
    expect(await store.read(report?.candidates[0]?.file ?? '')).toContain('The Claude version');
    // Kept text the plan runs into goes to the author as a question.
    const summaryBrief = promptOf(provider.calls.find((c) => c.json?.name === 'producer_merge-summary'));
    expect(summaryBrief).toContain('Kept text in the way');
    // Notes from chapters composed in this run are told apart from carried ones, and the Producer can read the files to check a fix.
    expect(summaryBrief).toContain('## Chapters written several ways and composed in this run');
    expect(summaryBrief).not.toContain('composed in an earlier round');
    expect(promptOf(provider.calls.find((c) => c.json?.name === 'producer_read-files'))).toContain(`draft/${CHAPTER}`);
    // Every writer and checker sees the kept text.
    expect(composeBrief).toContain('Your call is important to the reactor.');
    const check = promptOf(provider.calls.find((c) => c.json?.name === 'continuity_check'));
    expect(check).toContain('keep-exact list');
  });

  it('keeps the best-reviewed candidate when the Composer fails, after one retry of a dropped connection', async () => {
    let tries = 0;
    provider = new FakeProvider({
      ...responders,
      composer_compose: () => {
        tries += 1;
        throw new LlmConnectionError('The connection to claude-fable-5-2 dropped after 902 s with nothing back (terminated).');
      },
    });
    fake.provider = provider;
    const { cs } = await merge();
    expect(cs.merge?.pause).toBeUndefined();
    expect(tries).toBe(2);
    // GPT's candidate had a finding and Claude's none, so Claude's stands.
    const report = cs.proposal?.ensembles[0];
    expect(report?.composer).toBe('no one (the Composer failed; see the notes)');
    expect(report?.notes).toContain('candidate A (drafter-claude)');
    expect(cs.proposal?.fileChanges.find((c) => c.path === `draft/${CHAPTER}`)?.after).toBeTruthy();
  });

  it('lists a drafter that was asked and failed among the problems the merge met', async () => {
    provider = new FakeProvider({
      ...responders,
      'drafter-gpt_candidate': () => {
        throw new Error('Request timed out.');
      },
    });
    fake.provider = provider;
    const { cs } = await merge();
    expect(cs.merge?.pause).toBeUndefined();
    expect(cs.proposal?.ensembles[0]?.failed).toEqual([expect.stringMatching(/^drafter-gpt: Request timed out\./)]);
    // A candidate with no key was never asked, so it is skipped without being a problem.
    expect(cs.merge?.errors).toEqual([expect.stringMatching(new RegExp(`^A drafter did not write ${CHAPTER}: drafter-gpt: Request timed out`))]);
  });

  it('takes the single-draft path when fewer than two candidates can run', async () => {
    fake.noKey = new Set(['gemini', 'openai', 'xai']);
    provider = new FakeProvider({ ...responders, drafter_draft: () => ({ files: [{ path: CHAPTER, content: '# Two\n\nOne draft.\n', intentIds: [] }] }) });
    fake.provider = provider;
    const { cs } = await merge();
    expect(cs.merge?.pause).toBeUndefined();
    expect(provider.names()).toContain('drafter_draft');
    expect(provider.names()).not.toContain('composer_compose');
    expect(cs.proposal?.ensembles).toEqual([]);
  });
});

describe('keep exactly as written', () => {
  it('stores what the author asks to keep, where they want it, and releases it when told', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    fake.provider = new FakeProvider({
      producer_chat: () => ({ reply: 'Kept.', keepExact: [{ text: '星は沈黙を守った。', where: 'last line of chapter 3' }] }),
    });
    const turn = await sendChat(store, 'このまま使って:「星は沈黙を守った。」');
    expect(turn.producer.text).toContain('Kept exactly as written: kept-');
    const files = await store.listFiles('assistant/keep-exact');
    expect(files).toHaveLength(1);
    const saved = await store.read(files[0] ?? '');
    expect(saved).toContain('星は沈黙を守った。');
    expect(saved).toContain('where: last line of chapter 3');
    const id = (files[0] ?? '').split('/').pop()?.replace('.md', '') ?? '';

    fake.provider = new FakeProvider({ producer_chat: () => ({ reply: 'Released.', releaseKept: [id] }) });
    await sendChat(store, 'you can change that line now');
    expect(await store.listFiles('assistant/keep-exact')).toEqual([`assistant/keep-exact/released/${id}.md`]);
  });
});
