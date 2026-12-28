import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundJob, ChangeSet, MergeChangeText, MergeEstimate, MergeRecord, MergeReviewPatch } from '@skai/shared';
import { buildServer } from '../server';
import { LlmConnectionError, LlmTruncatedError } from '../providers/llm/types';
import { encodeProjectId } from '@skai/shared';
import { readPending } from '../changesets/service';
import { budgetReached } from '../changesets/mergeControl';
import { ProjectStore } from '../projects/projectStore';
import { withOpenFindings } from '../changesets/mergeBriefs';
import { EXCLUDED_NOTE } from '../changesets/review';
import { ALL_FIELDS, FakeProvider, ONE_ROUND, promptOf, tempWorkspace, waitForMerge, type Responder } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));

vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

const JANE = '- Jane is 62 and remembers the Vietnam war news. {story · author · committed · fact}';

const responders: Record<string, Responder> = {
  producer_chat: () => ({
    reply: 'Got it. Jane will be ten years older.',
    intents: [{ summary: 'Make Jane ten years older', detail: 'So she can remember Vietnam.', verbatim: [] }],
    fieldUpdates: [],
    newRequiredFields: [],
    authorizations: [],
    agentSettings: [],
    requestMerge: false,
    coaching: [],
    newAgents: [],
  }),
  'continuity_sauce-update': () => ({
    files: [{ path: 'characters/jane.md', content: `# Jane\n\n${JANE}\n`, intentIds: [] }],
    questions: [],
    notes: 'Aged Jane by ten years.',
  }),
  drafter_draft: () => ({
    files: [{ path: 'chapter-01.md', content: 'Jane remembered the war on the kitchen radio.\n', intentIds: [], rewritesVerbatim: [] }],
    rebuttals: [],
    notes: '',
  }),
  continuity_check: () => ({ findings: [], prior: [] }),
  audience_check: () => ({ findings: [], prior: [] }),
  'producer_merge-summary': () => ({ summary: 'Jane is now 62; chapter 1 shows her memory of the war.', decisions: [], questions: [] }),
};

let cleanup = () => {};
let provider: FakeProvider;

beforeEach(() => {
  provider = new FakeProvider(responders);
  fake.provider = provider;
});
afterEach(() => cleanup());

function use(r: Record<string, Responder>) {
  provider = new FakeProvider({ ...responders, ...r });
  fake.provider = provider;
}

const TWO_ROUNDS = { ...ONE_ROUND, maxRounds: 2 };

/** The first round recommends `fix`, so a second runs, answered by `next`; `provider` then holds that round's calls only. */
function secondRound(fix: string, next: Record<string, Responder> = {}) {
  use({
    'producer_merge-summary': () => {
      use(next);
      return { summary: 'Done.', decisions: [], questions: [], proposedFixes: [fix], fixesLevel: 'major' };
    },
  });
}

async function setup(fields: Record<string, string> = ALL_FIELDS) {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  // Created directly, not through the route, so no background format research runs during the test.
  const path = await t.workspace.createProject('', fields);
  const pid = encodeProjectId(path);
  const store = t.workspace.project(path);
  const chat = async (text: string) => (await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text } })).json<{ intents: { id: string }[] }>();
  const act = async (payload: object) => {
    const res = await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload });
    await waitForMerge(path);
    return res;
  };
  const record = async () => (await app.inject({ method: 'GET', url: `/api/projects/${pid}/merge` })).json<MergeRecord>();
  const changeSet = async () => (await app.inject({ method: 'GET', url: `/api/projects/${pid}/changeset` })).json<ChangeSet>();
  /** Decide things in the review of the finished merge. */
  const review = async (patch: Omit<MergeReviewPatch, 'mergeId'>, mergeId?: string) =>
    app.inject({ method: 'PUT', url: `/api/projects/${pid}/merge/review`, payload: { mergeId: mergeId ?? (await record()).review?.mergeId ?? 'none', ...patch } });
  const start = (parameters: object = ONE_ROUND, extra: object = {}) => act({ action: 'start', parameters, ...extra });
  return { app, pid, path, store, chat, act, record, changeSet, review, start };
}

describe('merge your changes (spec §10.4)', () => {
  it('turns a delegation in chat into a standing authorization that the merge decides under', async () => {
    const { store, chat, start, changeSet } = await setup();
    use({
      producer_chat: () => ({ ...(responders.producer_chat?.({} as never) as object), authorizations: ['You work out the legal issues.'] }),
      'producer_merge-summary': () => ({ summary: 'Done.', decisions: ['Jane is legally alive but unconscious, so she can hold a share.'], questions: [] }),
    });
    await chat('you work out the legal issues');
    expect(await store.read('assistant/authorizations.md')).toContain('- You work out the legal issues.');

    await start();
    expect((await changeSet()).proposal?.decisions).toEqual(['Jane is legally alive but unconscious, so she can hold a share.']);
    const briefOf = (name: string) => promptOf(provider.calls.find((c) => c.json?.name === name));
    expect(briefOf('continuity_sauce-update')).toContain('You work out the legal issues.');
    expect(briefOf('producer_merge-summary')).toContain('You work out the legal issues.');
  });

  it('gathers an intent, merges it, and saves a version with matching sauce when accepted', async () => {
    const { app, pid, store, chat, start, act, record, changeSet } = await setup();
    expect((await record()).state).toBe('not_merging');
    const said = await chat('Make Jane 10 years older so she remembers Vietnam');
    expect(said.intents).toHaveLength(1);
    expect((await store.listFiles('author/chat')).length).toBe(1);

    const configuring = await record();
    expect(configuring).toMatchObject({ state: 'configuring', waitingIntentIds: [said.intents[0]?.id], needsAuthor: false });
    expect(configuring.actions.map((a) => a.id)).toEqual(['start']);
    // The likely cost is below the most it could cost (a new chapter several ways, every revision round, no cache).
    const estimate = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/estimate`, payload: { action: 'start', parameters: { ...ONE_ROUND, maxRounds: 2 } } })).json<MergeEstimate>();
    expect(estimate.likelyUsd).toBeGreaterThan(0);
    expect(estimate.likelyUsd).toBeLessThan(estimate.mostUsd);
    expect(estimate.suggestedBudgetUsd).toBeGreaterThanOrEqual(Math.ceil(estimate.likelyUsd * 2));

    expect((await start()).statusCode).toBe(200);
    const approving = await record();
    expect(approving).toMatchObject({ state: 'approving', needsAuthor: true, includedIntentIds: [said.intents[0]?.id], waitingIntentIds: [] });
    expect(approving.actions.map((a) => a.id)).toEqual(['accept', 'abandon']);
    expect(approving.summary).toMatchObject({ rounds: 1, ended: 'Done after 1 round: no recommendations are left.', changes: { chapters: 1, sauceFiles: 1, pictures: 0 } });
    // The merge's own ten calls; the chat before it isn't part of it.
    expect(approving.summary?.costUsd).toBeCloseTo(10 * 0.014, 6);
    expect(approving.changes.map((c) => [c.path, c.status])).toEqual([
      ['draft/chapter-01.md', 'new'],
      ['sauce/characters/jane.md', 'new'],
    ]);
    expect(approving.account).toBe('Jane is now 62; chapter 1 shows her memory of the war.');
    // The notes are sections with a one-line gist; the cost section prices every call of the merge.
    const cost = approving.report.find((s) => s.kind === 'cost');
    expect(cost?.items).toHaveLength(10);
    expect(cost?.gist).toBe('10 calls, $0.14 in all, over 1 round.');
    expect(approving.report.every((s) => s.gist && s.items.length)).toBe(true);
    // A change's text is fetched when the author opens it.
    const text = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/merge/change?path=draft/chapter-01.md` })).json<MergeChangeText>();
    expect(text.change.after).toContain('kitchen radio');

    const cs = await changeSet();
    expect(cs.proposal?.fileChanges.map((c) => c.path)).toEqual(['sauce/characters/jane.md', 'draft/chapter-01.md']);
    // Sauce resolves before prose: the sauce plan, then each sauce file in its own call, then the
    // chapter plan on the updated sauce, in its own call, then the Drafter.
    expect(provider.names().slice(0, 5)).toEqual(['producer_chat', 'continuity_sauce-update', 'continuity_sauce-edit', 'continuity_chapter-plan', 'drafter_draft']);
    expect(new Set(provider.names().slice(5, 7))).toEqual(new Set(['continuity_check', 'audience_check']));
    const edit = promptOf(provider.calls.find((c) => c.json?.name === 'continuity_sauce-edit'));
    expect(edit).toContain('## Your file: characters/jane.md');
    expect(edit).toContain('## The whole plan');
    expect(edit).toContain('give edits, each an exact passage copied from the file as it stands now');
    expect(provider.names().at(-1)).toBe('producer_merge-summary');
    // With none of the author's own writing yet, Voice says so instead of guessing.
    expect(cs.proposal?.findings.some((f) => f.agent === 'voice' && f.severity === 'info')).toBe(true);
    // Nothing is written before acceptance.
    expect(await store.exists('assistant/sauce/characters/jane.md')).toBe(false);
    expect(await store.latestVersion()).toBe(0);
    // Every agent exchange is saved for the author to read, plus each shared material once.
    const saved = await store.listFiles(cs.proposal?.runPath ?? 'missing');
    expect(saved.filter((f) => !f.includes('/material-'))).toHaveLength(8);
    expect(saved.filter((f) => f.includes('/material-'))).toHaveLength(2);

    await act({ action: 'accept' });
    expect(await store.read('output/v0001/draft/chapter-01.md')).toContain('kitchen radio');
    expect(await store.read('output/v0001/sauce/characters/jane.md')).toContain(JANE);
    expect(await store.read('assistant/sauce/characters/jane.md')).toContain(JANE);
    expect((await store.listFiles('assistant/changesets/archive')).length).toBe(1);
    expect(await store.exists('assistant/changesets/merge-work.json')).toBe(false);
    // Said only once it is true (review fault 10).
    expect(await record()).toMatchObject({ state: 'not_merging', notice: 'Saved as v0001.' });
    expect(await store.latestVersion()).toBe(1);
  });

  it('merges only the intents the author ticks; the rest wait and carry into the next change-set', async () => {
    const { store, chat, start, act, record } = await setup();
    const first = (await chat('Make Jane older')).intents[0]?.id ?? '';
    const second = (await chat('Roger speaks French')).intents[0]?.id ?? '';
    await start(ONE_ROUND, { intentIds: [first] });
    expect(await record()).toMatchObject({ state: 'approving', includedIntentIds: [first], waitingIntentIds: [second] });
    expect(promptOf(provider.calls.find((c) => c.json?.name === 'continuity_sauce-update'))).not.toContain(`Intent ${second}`);
    await act({ action: 'accept' });
    expect(await record()).toMatchObject({ state: 'configuring', waitingIntentIds: [second] });
    expect((await readPending(store))?.baseVersion).toBe(1);
  });

  it("passes a writer's question to the Producer's write-up", async () => {
    const { chat, start } = await setup();
    use({
      drafter_draft: () => ({
        files: [{ path: 'chapter-01.md', content: 'Jane was older.\n', intentIds: [], rewritesVerbatim: [] }],
        rebuttals: [],
        keptConflicts: [],
        questions: [{ text: 'Should "every fish" read "every grown-up fish"?', intentIds: [] }],
        notes: '',
      }),
    });
    await chat('Make Jane older');
    await start();
    const summary = promptOf(provider.calls.find((c) => c.json?.name === 'producer_merge-summary'));
    expect(summary).toMatch(/## Questions raised\n\n- Should "every fish" read "every grown-up fish"\?/);
  });

  it('runs a later round on the last proposal, changing only what was recommended', async () => {
    const { chat, start, changeSet } = await setup();
    // The next round's agents return only what they change, and copy the prefixed path from the brief.
    secondRound('Make it the BBC radio.', {
      'continuity_sauce-update': () => ({ files: [], questions: [], notes: '', chapterPlan: [{ path: 'draft/chapter-01.md', change: 'edit', brief: 'BBC', intentIds: [] }] }),
      drafter_draft: () => ({ files: [{ path: 'draft/chapter-01.md', content: 'Jane remembered the war on the BBC.\n', intentIds: [], rewritesVerbatim: [] }], rebuttals: [], notes: '' }),
    });
    await chat('Make Jane older');
    await start(TWO_ROUNDS, { guidance: 'Keep it short.' });

    const rework = promptOf(provider.calls.find((c) => c.json?.name === 'continuity_sauce-update'));
    expect(rework).toContain('Make it the BBC radio.');
    expect(rework).toContain('## Guidance for this merge');
    expect(rework).toContain('Keep it short.');
    // The reviewed files are the starting point, so a small comment can't produce a different story.
    expect(rework).toContain("The previous proposal's files");
    expect(rework).toContain('Plan each draft file listed here as an "edit"');
    // Carried files come back by themselves; asking for them again overflowed a Project N rework (2026-12-04).
    expect(rework).toContain('list the sauce files that must change for that, each with a brief');
    // Continuity sees the draft as an index of summaries, and opens chapters by asking for them.
    expect(rework).not.toContain('Jane remembered the war on the kitchen radio.');
    expect(rework).toContain('### chapter-01.md');
    expect(promptOf(provider.calls.find((c) => c.json?.name === 'continuity_read-files'))).toContain('you can read any of them in full first, up to 12: chapter-01.md');
    expect(rework).toContain("# Task: plan the rework of sauce for the author's review");
    expect(rework).not.toContain('Work out what each intent means for sauce');

    // Files the round didn't touch carry over, and the copied prefix is cleaned.
    const cs = await changeSet();
    expect(cs.proposal?.fileChanges.map((c) => c.path)).toEqual(['sauce/characters/jane.md', 'draft/chapter-01.md']);
    expect(cs.proposal?.fileChanges.find((c) => c.kind === 'draft')?.after).toContain('BBC');
    expect(cs.proposal?.earlierRuns).toHaveLength(1);
    expect(cs.proposal?.earlierRuns[0]).not.toBe(cs.proposal?.runPath);
    expect(cs.merge?.round).toBe(2);
  });

  it("gives a later round's writers the material Continuity already cached, with the sauce the round changed in their brief", async () => {
    const { chat, start } = await setup();
    secondRound('Make it the BBC radio.', {
      'continuity_sauce-update': () => ({ files: [{ path: 'characters/jane.md', content: `# Jane\n\n${JANE}\n- Jane listens to the BBC. {story · author · committed · fact}\n`, intentIds: [] }], questions: [], notes: '' }),
    });
    const round1 = provider;
    await chat('Make Jane older');
    await start(TWO_ROUNDS);
    // Round 1 changes most of sauce, so its writers have a material of their own.
    const first = { plan: round1.calls.find((c) => c.json?.name === 'continuity_sauce-update'), draft: round1.calls.find((c) => c.json?.name === 'drafter_draft') };
    expect(first.draft?.system[1]).not.toBe(first.plan?.system[1]);
    const plan = provider.calls.find((c) => c.json?.name === 'continuity_sauce-update');
    const draft = provider.calls.find((c) => c.json?.name === 'drafter_draft');
    // Byte for byte the same segment, so the second call reads the cache the first wrote.
    expect(plan?.system.length).toBeGreaterThanOrEqual(3);
    expect(draft?.system[1]).toBe(plan?.system[1]);
    const brief = promptOf(draft);
    expect(brief).toContain('## Sauce files changed in this run (current versions; they replace the ones in the material)');
    expect(brief).toContain('Jane listens to the BBC.');
  });

  it('runs rounds with the recommendations until they are minor, then waits or accepts by itself', async () => {
    const { store, chat, start, record, changeSet } = await setup();
    const levels = ['major', 'minor'];
    let summaries = 0;
    use({ 'producer_merge-summary': () => ({ summary: 'Done.', decisions: [], questions: [], proposedFixes: ['Say it was the BBC.'], fixesLevel: levels[summaries++] ?? 'minor' }) });
    await chat('Make Jane older');
    await start({ maxRounds: 3, stopAt: 'minor', budgetUsd: 50, stopWhenStuck: false, atEnd: 'wait' });
    expect(summaries).toBe(2);
    expect((await record()).summary).toMatchObject({ rounds: 2, ended: 'Done after 2 rounds: the recommendations left are minor.' });
    expect((await changeSet()).comments.filter((c) => c.from === 'fixes')).toHaveLength(1);
    expect(await store.latestVersion()).toBe(0);
  });

  it('accepts by itself at the end when asked and nothing needs the author', async () => {
    const { store, chat, start, record } = await setup();
    await chat('Make Jane older');
    await start({ ...ONE_ROUND, atEnd: 'accept' });
    expect(await store.latestVersion()).toBe(1);
    expect((await record()).notice).toBe('Saved as v0001.');
  });

  it('stops for approval when it is not improving, at its round limit, and to stay in budget', async () => {
    const { chat, start, act, record } = await setup();
    // Round 2 made round 1's two fixes and found two new ones, as many and as serious: that is
    // progress (Circle Pond v0009 was stopped there). Round 3 recommends round 2's two again: stuck.
    const rounds = [
      { fixes: 2, level: 'moderate', repeated: 0 },
      { fixes: 2, level: 'moderate', repeated: 0 },
      { fixes: 3, level: 'moderate', repeated: 2 },
    ];
    let summaries = 0;
    const asked: boolean[] = [];
    use({
      'producer_merge-summary': (req) => {
        asked.push(promptOf(req).includes('## Fixes this round was asked to make'));
        const r = rounds[summaries++] ?? { fixes: 1, level: 'major', repeated: 0 };
        return { summary: `Round ${summaries}.`, decisions: [], questions: [], proposedFixes: Array.from({ length: r.fixes }, (_, i) => `Fix ${i + 1}.`), fixesLevel: r.level, repeated: r.repeated };
      },
    });
    await chat('Make Jane older');
    await start({ maxRounds: 5, stopAt: 'minor', budgetUsd: 50, stopWhenStuck: true, atEnd: 'wait' });
    expect((await record()).summary?.ended).toBe('Stopped after 3 rounds because it stopped improving: it was asked for 2 fixes, and all of them are recommended again.');
    expect(asked).toEqual([false, true, true]);

    await act({ action: 'abandon' });
    await start({ maxRounds: 2, stopAt: 'minor', budgetUsd: 50, stopWhenStuck: false, atEnd: 'wait' });
    expect((await record()).summary?.ended).toBe('Stopped after 2 rounds, the most you allowed: the recommendations left are still major.');

    await act({ action: 'abandon' });
    await start({ maxRounds: 5, stopAt: 'minor', budgetUsd: 0.2, stopWhenStuck: false, atEnd: 'wait' });
    expect((await record()).summary?.ended).toMatch(/^Stopped after 1 round to stay in budget/);
  });

  it('pauses at the end of the stage that reaches its budget, and resumes only with a bigger one', async () => {
    const { chat, start, act, record } = await setup();
    await chat('Make Jane older');
    await start({ ...ONE_ROUND, budgetUsd: 0.05 });
    const paused = await record();
    expect(paused).toMatchObject({ state: 'paused', needsAuthor: true, reason: { code: 'budget', owner: 'author' } });
    expect(paused.actions.map((a) => a.id)).toEqual(['resume', 'abandon']);
    expect(paused.actions.find((a) => a.id === 'resume')?.inputs).toEqual(['parameters']);
    // Resumed as it is, it would pay for one more stage and pause again, so it is refused.
    const calls = provider.names().length;
    const refused = await act({ action: 'resume' });
    expect(refused.statusCode).toBeGreaterThanOrEqual(400);
    expect(refused.body).toContain('Give it a budget above what it has spent');
    expect(provider.names()).toHaveLength(calls);
    expect((await record()).state).toBe('paused');
    await act({ action: 'resume', parameters: { ...ONE_ROUND, budgetUsd: 50 } });
    expect((await record()).state).toBe('approving');
  });

  it("never stops for the budget with only the Producer's write-up left to pay for", () => {
    // Project N's first merge (2026-12-06) paused at $47.37 of $47 with that one call to go.
    expect(budgetReached({ ...ONE_ROUND, budgetUsd: 47 }, 47.37, { onlyWriteUpLeft: false })).toBe(true);
    expect(budgetReached({ ...ONE_ROUND, budgetUsd: 47 }, 47.37, { onlyWriteUpLeft: true })).toBe(false);
    expect(budgetReached({ ...ONE_ROUND, budgetUsd: 47 }, 12, { onlyWriteUpLeft: false })).toBe(false);
  });

  it("asks each round for the last round's recommendations only, as the Producer's words and not the author's", async () => {
    const { chat, start } = await setup();
    let round = 0;
    use({
      'producer_merge-summary': () => {
        round += 1;
        return { summary: `Round ${round}.`, decisions: [], questions: [], proposedFixes: [`Fix from round ${round}.`], fixesLevel: 'major' };
      },
    });
    await chat('Make Jane older');
    await start({ maxRounds: 3, stopAt: 'minor', budgetUsd: 50, stopWhenStuck: false, atEnd: 'wait' });
    const plans = provider.calls.filter((c) => c.json?.name === 'continuity_sauce-update').map((c) => promptOf(c));
    expect(plans).toHaveLength(3);
    // Project N's first merge asked round 3 for round 1's 14 fixes again, under "The author commented".
    expect(plans[2]).toContain('Fix from round 2.');
    expect(plans[2]).not.toContain('Fix from round 1.');
    expect(plans[2]).toContain('The Producer recommended these fixes');
    expect(plans[2]).not.toContain('The author commented');
  });

  it('pauses when the service the sauce work needs is out of funds, and makes the change when resumed instead of recording it as failed', async () => {
    const { chat, start, act, record, changeSet } = await setup();
    let tries = 0;
    use({
      'continuity_sauce-edit': () => {
        tries += 1;
        if (tries === 1) throw Object.assign(new Error('Your credit balance is too low to access the API.'), { status: 400 });
        return { files: [{ path: 'characters/jane.md', edits: [], content: `# Jane\n\n${JANE}\n`, remove: false, intentIds: [] }] };
      },
    });
    await chat('Make Jane older');
    await start();
    expect(await record()).toMatchObject({ state: 'paused', needsAuthor: false, reason: { code: 'service', owner: 'outside' } });
    expect(provider.names()).not.toContain('drafter_draft');
    await act({ action: 'resume' });
    expect((await record()).state).toBe('approving');
    const cs = await changeSet();
    expect(cs.proposal?.fileChanges.map((c) => c.path)).toContain('sauce/characters/jane.md');
    expect(cs.proposal?.findings.filter((f) => f.text.includes('could not change'))).toEqual([]);
  });

  it('leaves nothing behind when an accept is abandoned: unticked changes go back into the intents only when the version is saved', async () => {
    const { store, chat, start, act, record, review } = await setup();
    await chat('Make Jane older');
    await start();
    const save = vi.spyOn(ProjectStore.prototype, 'writeVersion').mockRejectedValueOnce(new Error('The disk is full'));
    await review({ changes: { 'draft/chapter-01.md': { accept: false, reason: 'Too gloomy' } } });
    await act({ action: 'accept' });
    save.mockRestore();
    const paused = await record();
    expect(paused).toMatchObject({ state: 'paused', reason: { code: 'failed' } });
    expect(paused.intents.map((i) => i.summary)).toEqual(['Make Jane ten years older']);
    await act({ action: 'abandon' });
    const after = await record();
    expect(after.state).toBe('configuring');
    expect(after.intents.map((i) => i.summary)).toEqual(['Make Jane ten years older']);
    expect(await store.latestVersion()).toBe(0);
  });

  it('pauses at the end of the stage in progress when the author asks, and resumes without paying again', async () => {
    const { app, pid, path, chat, act, record } = await setup();
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    use({
      'continuity_sauce-update': async () => {
        await held;
        return responders['continuity_sauce-update']?.({} as never);
      },
    });
    await chat('Make Jane older');
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await new Promise((r) => setTimeout(r, 30));
    const running = await record();
    expect(running).toMatchObject({ state: 'running', progress: { label: 'Continuity is planning the sauce changes', stage: 1, stages: 9, round: 1, rounds: 1, pausing: false } });
    expect(running.actions.map((a) => a.id)).toEqual(['pause', 'abandon']);
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'pause' } });
    expect((await record()).progress?.pausing).toBe(true);
    release();
    await waitForMerge(path);
    expect(await record()).toMatchObject({ state: 'paused', reason: { code: 'author_paused', owner: 'author' } });
    expect(provider.names()).not.toContain('continuity_sauce-edit');

    const before = provider.names().length;
    await act({ action: 'resume' });
    expect((await record()).state).toBe('approving');
    // The plan was finished and saved, so resuming didn't ask for it again.
    expect(provider.names().slice(before)).not.toContain('continuity_sauce-update');
    expect(provider.names().slice(before)).toContain('continuity_sauce-edit');
  });

  it('stops for approval when a pause is asked for during the last stage, and the next run does not pause by itself', async () => {
    const { app, pid, path, chat, act, record } = await setup();
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    use({
      'producer_merge-summary': async () => {
        await held;
        return responders['producer_merge-summary']?.({} as never);
      },
    });
    await chat('Make Jane older');
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    for (let i = 0; i < 200 && !provider.names().includes('producer_merge-summary'); i++) await new Promise((r) => setTimeout(r, 10));
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'pause' } });
    release();
    await waitForMerge(path);
    expect((await record()).state).toBe('approving');
    // Seen in the real app (2026-12-06): the request outlived the round, and the next run paused at once.
    await act({ action: 'accept' });
    expect(await record()).toMatchObject({ state: 'not_merging', notice: 'Saved as v0001.' });
  });

  it('pauses when a service keeps failing, says who must act, and resumes from the stage that failed', async () => {
    const { chat, start, act, record } = await setup();
    let drops = 0;
    use({
      drafter_draft: () => {
        drops += 1;
        if (drops <= 2) throw new LlmConnectionError('The connection to claude-opus-5-5 dropped with no finished reply.');
        return responders.drafter_draft?.({} as never);
      },
    });
    await chat('Make Jane older');
    await start();
    expect(await record()).toMatchObject({ state: 'paused', needsAuthor: false, reason: { code: 'connection', owner: 'outside' } });
    const before = provider.names().length;
    await act({ action: 'resume' });
    const done = await record();
    expect(done.state).toBe('approving');
    expect(done.summary?.errors).toEqual([expect.stringMatching(/^Paused: The connection to a model service kept dropping/)]);
    expect(provider.names().slice(before)).not.toContain('continuity_sauce-update');
    expect(provider.names().slice(before)).not.toContain('continuity_sauce-edit');
  });

  it('pauses on an unexpected failure with the facts one click away', async () => {
    const { chat, start, record } = await setup();
    use({
      'continuity_sauce-update': (req) => {
        throw new LlmTruncatedError('hit max_tokens', { inputTokens: 10_000, outputTokens: req.maxTokens, cacheReadTokens: 0 });
      },
    });
    await chat('Make Jane older');
    await start();
    const paused = await record();
    expect(paused).toMatchObject({ state: 'paused', reason: { code: 'failed', owner: 'author' } });
    expect(paused.reason?.detail).toContain('cut off at 128,000 tokens');
  });

  it("pauses for the Producer's decision after the plan, before any drafting, and resumes when the author answers in the chat", async () => {
    const { path, chat, start, act, record } = await setup();
    let plans = 0;
    use({
      'continuity_sauce-update': () => {
        plans += 1;
        return { ...(responders['continuity_sauce-update']?.({} as never) as object), questions: plans === 1 ? [{ text: 'Is Jane 62 or 72?', intentIds: [] }] : [] };
      },
      'producer_plan-check': () => ({ pause: true, question: 'Should Jane be 62 or 72? The intents say both.' }),
      producer_chat: (req) =>
        promptOf(req).includes('62, please.')
          ? { reply: 'Thanks, 62 it is.', intents: [], mergeAnswer: { answer: 'Jane is 62.', resume: true } }
          : responders.producer_chat?.(req),
    });
    await chat('Make Jane older');
    await start();
    const paused = await record();
    expect(paused).toMatchObject({ state: 'paused', needsAuthor: true, reason: { code: 'producer_decision', owner: 'author', text: 'Should Jane be 62 or 72? The intents say both.' } });
    expect(provider.names()).not.toContain('drafter_draft');
    // Resumed without an answer, it asks again, and pays for neither the plan nor the question a second time.
    await act({ action: 'resume' });
    expect(await record()).toMatchObject({ state: 'paused', reason: { code: 'producer_decision' } });
    expect(plans).toBe(1);
    expect(provider.names().filter((n) => n === 'producer_plan-check')).toHaveLength(1);
    // The chat sees the question, and the author's answer resumes the merge.
    await chat('62, please.');
    expect(promptOf(provider.calls.findLast((c) => c.json?.name === 'producer_chat'))).toContain('Should Jane be 62 or 72?');
    await waitForMerge(path);
    expect((await record()).state).toBe('approving');
    expect((await record()).guidance).toEqual([{ from: 'producer', text: 'Jane is 62.' }]);
    // The plan is made again with the answer.
    expect(plans).toBe(2);
    expect(promptOf(provider.calls.findLast((c) => c.json?.name === 'continuity_sauce-update'))).toContain('Jane is 62.');
    expect(provider.names()).toContain('drafter_draft');
  });

  it('pauses for missing required fields after the sauce work, and drafts once they are filled', async () => {
    const { store, chat, start, act, record } = await setup({ workingTitle: 'Sparse' });
    await chat('Jane should be older');
    await start();
    expect(await record()).toMatchObject({ state: 'paused', reason: { code: 'missing_fields', owner: 'author' } });
    expect(provider.names()).not.toContain('drafter_draft');
    await store.writeMeta({ ...(await store.readMeta()), fields: ALL_FIELDS });
    const before = provider.names().length;
    await act({ action: 'resume' });
    expect((await record()).state).toBe('approving');
    expect(provider.names().slice(before)[0]).not.toBe('continuity_sauce-update');
    expect(provider.names()).toContain('drafter_draft');
  });

  it('accepts with changes unticked: they go back into the intents with a note, and held-back sauce is not lost', async () => {
    const { store, chat, start, act, record, review } = await setup();
    use({ 'continuity_sauce-catchup': () => ({ files: [{ path: 'places/kitchen.md', content: '# Kitchen\n\n- The kitchen has a radio. {story · ai · committed · fact}\n' }], notes: '' }) });
    await chat('Make Jane older');
    await start();
    await review({ changes: { 'draft/chapter-01.md': { accept: false, reason: 'Too gloomy' } } });
    await act({ action: 'accept' });
    expect(await store.read('output/v0001/sauce/characters/jane.md')).toContain(JANE);
    expect(await store.exists('output/v0001/draft/chapter-01.md')).toBe(false);
    expect(await store.exists('output/v0001/sauce/places/kitchen.md')).toBe(false);

    const next = await record();
    expect(next.state).toBe('configuring');
    const [redo, sauce] = next.intents;
    expect(redo?.summary).toBe('Redo the change to chapter-01.md, excluded from the last merge');
    expect(redo?.detail.startsWith(EXCLUDED_NOTE)).toBe(true);
    expect(redo?.detail).toContain('Too gloomy');
    expect(redo?.detail).toContain('Make Jane ten years older');
    // Review fault 8: the sauce added from the excluded chapter comes back as an intent, not lost.
    expect(sauce?.summary).toBe('Bring sauce up to date with the chapters you kept');
    expect(sauce?.detail).toContain('places/kitchen.md');
    expect(await store.read(redo?.authorRef ?? 'missing')).toContain('Too gloomy');
    const archived = await store.listFiles('assistant/changesets/archive');
    expect(await store.read(archived[0] ?? 'missing')).toContain('"reason": "Too gloomy"');
  });

  it('reviews a changed chapter passage by passage: rejected ones keep the old words and come back as an intent', async () => {
    const { app, pid, store, chat, start, act, record, review } = await setup();
    await chat('Make Jane older');
    await start();
    await act({ action: 'accept' });
    await store.writeAssistant('assistant/sauce/places/kitchen.md', '# Kitchen\n');
    const old = await store.read('output/v0001/draft/chapter-01.md');
    use({
      'continuity_sauce-update': () => ({ files: [], questions: [], notes: '', chapterPlan: [{ path: 'chapter-01.md', change: 'edit', brief: 'More', intentIds: [] }] }),
      drafter_draft: () => ({ files: [{ path: 'chapter-01.md', content: `Rain fell.\n\n${old}\nShe was sad.\n`, intentIds: [], rewritesVerbatim: [] }], rebuttals: [], notes: '' }),
      'continuity_sauce-catchup': () => ({ files: [{ path: 'places/kitchen.md', content: '# Kitchen\n\n- It rained. {story · ai · committed · fact}\n' }], notes: '' }),
    });
    await chat('Add weather');
    await start();
    const change = (await record()).changes.find((c) => c.path === 'draft/chapter-01.md');
    expect(change?.units).toEqual(['draft/chapter-01.md#0', 'draft/chapter-01.md#1']);
    const text = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/merge/change?path=draft/chapter-01.md` })).json<MergeChangeText>();
    expect(text.passages.map((p) => p.kind)).toEqual(['change', 'same', 'change']);

    expect((await review({ changes: { 'draft/chapter-01.md#1': { accept: false, reason: 'Say it, don\u2019t tell it' } } })).statusCode).toBe(200);
    // Saved on the merge, so the author can leave and come back.
    expect((await record()).review?.answers.changes).toEqual({ 'draft/chapter-01.md#1': { accept: false, reason: 'Say it, don\u2019t tell it' } });
    expect((await record()).review?.outcome.join(' ')).toContain('1 rejected change goes back into your intents');
    await act({ action: 'accept' });
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe(`Rain fell.\n\n${old}`);
    // Only a chapter the merge wrote takes sauce back with it; the intent asks for the correction instead.
    expect(await store.read('output/v0002/sauce/places/kitchen.md')).toContain('It rained.');
    const [redo] = (await record()).intents;
    expect(redo?.summary).toBe('Redo a passage in chapter-01.md, rejected from the last merge');
    expect(redo?.detail).toContain('> She was sad.');
    expect(redo?.detail).not.toContain('Rain fell.');
    expect(redo?.detail).toContain('Say it, don\u2019t tell it');
    expect(redo?.detail).toContain('correct sauce to match the draft');
  });

  it('lists everything left open as decisions, and turns what the author decides into intents for the next merge', async () => {
    const { store, chat, start, act, record, review } = await setup();
    use({
      audience_check: () => ({ findings: [{ severity: 'warning', text: 'The radio is never explained.' }, { severity: 'warning', text: 'The war comes too soon.' }], prior: [] }),
      'producer_merge-summary': () => ({
        summary: 'Done.',
        decisions: [],
        questions: [{ text: 'Which war?', intentIds: [], suggestion: 'Make it Vietnam.' }],
        proposedFixes: ['Say it was the BBC.'],
        fixesLevel: 'minor',
      }),
    });
    await chat('Make Jane older');
    await start();
    const open = (await record()).review?.decisions ?? [];
    // The write-up said nothing about the findings, so each is still there to decide.
    expect(open.map((d) => d.text)).toEqual(expect.arrayContaining(['Which war?', 'Say it was the BBC.', 'The radio is never explained.', 'The war comes too soon.']));
    const id = (text: string) => open.find((d) => d.text === text)?.id ?? 'missing';
    expect((await review({ decisions: { [id('The war comes too soon.')]: { choice: 'suggested', text: '' } } })).statusCode).toBe(409);
    expect((await review({ decisions: { [id('Which war?')]: { choice: 'tell', text: ' ' } } })).statusCode).toBe(409);
    expect((await review({ decisions: { nothing: { choice: 'leave', text: '' } } })).statusCode).toBe(409);
    expect((await review({ decisions: { [id('Which war?')]: { choice: 'leave', text: '' } } }, 'an-older-merge')).statusCode).toBe(409);
    await review({ decisions: { [id('Which war?')]: { choice: 'suggested', text: '' }, [id('The war comes too soon.')]: { choice: 'tell', text: 'Move it to chapter 3.' } } });
    await review({ decisions: { [id('Say it was the BBC.')]: { choice: 'leave', text: '' } } });
    await act({ action: 'accept' });

    const next = await record();
    expect(await store.latestVersion()).toBe(1);
    expect(next).toMatchObject({ state: 'configuring', review: null });
    expect(next.intents.map((i) => i.summary)).toEqual(['Make it Vietnam.', 'Move it to chapter 3.']);
    expect(next.intents[1]?.detail).toContain('The war comes too soon.');
    expect(await store.read(next.intents[1]?.authorRef ?? 'missing')).toContain('Move it to chapter 3.');
    // Once it is over there is nothing left to review.
    expect((await review({ decisions: {} }, 'x')).statusCode).toBe(409);
  });

  it('does not ask twice about a finding the write-up covers, and does not believe a claim it cannot back', () => {
    const finding = (text: string) => ({ agent: 'voice', severity: 'warning' as const, text, resolved: false, escalated: true });
    const out = {
      decisions: ['Kept your line.'],
      questions: [],
      proposedFixes: [],
      openFindings: [
        { finding: 1, settledBy: 'decision' as const, suggestion: '' },
        { finding: 2, settledBy: 'fix' as const, suggestion: 'Cut it.' },
      ],
    };
    const [covered, unbacked, unmentioned] = withOpenFindings([finding('a'), finding('b'), finding('c')], out);
    expect(covered?.settledBy).toBe('decision');
    expect(unbacked).toMatchObject({ suggestion: 'Cut it.' });
    expect(unbacked?.settledBy).toBeUndefined();
    expect(unmentioned?.settledBy).toBeUndefined();
  });

  it('continues a merge its budget stopped, only while the Producer wants another round', async () => {
    const { app, pid, store, chat, start, act, record, review } = await setup();
    const levels = ['major', 'minor'];
    let n = 0;
    use({ 'producer_merge-summary': () => ({ summary: 'Done.', decisions: [], questions: [], proposedFixes: ['Say it was the BBC.'], fixesLevel: levels[n++] ?? 'minor' }) });
    await chat('Make Jane older');
    // Enough for the round (never paused inside it), not for a second.
    const tight = { ...ONE_ROUND, maxRounds: 3, budgetUsd: 0.15, atEnd: 'accept' };
    await start(tight);
    const stopped = await record();
    expect(stopped).toMatchObject({ state: 'approving', summary: { rounds: 1 } });
    expect(stopped.summary?.ended).toContain('to stay in budget');
    expect(stopped.actions.map((a) => a.id)).toEqual(['accept', 'continue', 'abandon']);
    // The same budget would stop it again at once, so it is refused and nothing changes.
    expect((await act({ action: 'continue' })).statusCode).toBe(409);
    await review({ changes: { 'draft/chapter-01.md': { accept: true, reason: '' } } });

    const estimate = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/estimate`, payload: { action: 'continue' } })).json<MergeEstimate>();
    expect(estimate.suggestedBudgetUsd).toBeGreaterThan((stopped.summary?.costUsd ?? 0) + estimate.likelyUsd);
    expect((await act({ action: 'continue', parameters: { ...tight, budgetUsd: estimate.suggestedBudgetUsd } })).statusCode).toBe(200);
    const done = await record();
    // Round 2 left only minor recommendations: the Producer is done, so there is nothing to continue.
    // It waits for the author even though this merge was set to accept by itself.
    expect(done).toMatchObject({ state: 'approving', summary: { rounds: 2 } });
    expect(done.actions.map((a) => a.id)).toEqual(['accept', 'abandon']);
    expect((await act({ action: 'continue', parameters: { ...tight, budgetUsd: 50 } })).statusCode).toBe(409);
    expect((await readPending(store))?.comments.map((c) => c.text).join()).toContain('Say it was the BBC.');
    // The review was of the first round's result: it starts over, and an old page can't answer the new one.
    expect(done.review?.answers).toEqual({ changes: {}, decisions: {} });
    expect((await review({ changes: { 'draft/chapter-01.md': { accept: false, reason: '' } } }, stopped.review?.mergeId)).statusCode).toBe(409);
  });

  it('takes the last finished round of a merge that stopped in a later one', async () => {
    const { store, chat, start, act, record } = await setup();
    secondRound('Make it the BBC radio.', {
      'continuity_sauce-update': () => {
        throw Object.assign(new Error('Your credit balance is too low to access the API.'), { status: 400 });
      },
    });
    await chat('Make Jane older');
    await start(TWO_ROUNDS);
    const paused = await record();
    expect(paused).toMatchObject({ state: 'paused', reason: { code: 'service' } });
    expect(paused.actions.map((a) => a.id)).toEqual(['resume', 'take_result', 'abandon']);
    await act({ action: 'take_result' });
    expect((await readPending(store))?.comments).toEqual([]);
    expect(await record()).toMatchObject({ state: 'approving', summary: { rounds: 1, ended: 'Stopped in round 2; this is the result of round 1.' } });
    await act({ action: 'accept' });
    expect(await store.read('output/v0001/draft/chapter-01.md')).toContain('kitchen radio');
  });

  it('finishes a commit that stopped after the version was saved, instead of refusing it (review fault 2)', async () => {
    const { store, chat, start, act, record } = await setup();
    await chat('Make Jane older');
    await start();
    // The server stops between saving v0001 and archiving the change-set.
    const crash = vi.spyOn(ProjectStore.prototype, 'removeAssistant').mockRejectedValueOnce(new Error('The server stopped.'));
    await act({ action: 'accept' });
    crash.mockRestore();
    expect(await store.latestVersion()).toBe(1);
    expect(await record()).toMatchObject({ state: 'paused', reason: { code: 'failed' } });
    // Resuming finishes the commit: no second version, the change-set archived, the author told.
    await act({ action: 'resume' });
    expect(await store.latestVersion()).toBe(1);
    expect(await record()).toMatchObject({ state: 'not_merging', notice: 'Saved as v0001.' });
    expect(await store.read('output/v0001/draft/chapter-01.md')).toContain('kitchen radio');
  });

  it("applies writers' edits instead of whole files, retries an edit that does not match, and reports one that never does", async () => {
    const { chat, start, act, changeSet } = await setup();
    await chat('Make Jane older');
    await start();
    await act({ action: 'accept' });

    const fixes: string[] = [];
    use({
      'continuity_sauce-update': () => ({
        files: [{ path: 'characters/jane.md', edits: [{ find: 'Jane is 62', replace: 'Jane is 63' }], content: '', remove: false, intentIds: [] }],
        questions: [],
        notes: '',
        chapterPlan: [{ path: 'chapter-01.md', change: 'edit', brief: 'BBC', intentIds: [] }],
      }),
      drafter_draft: () => ({
        files: [{ path: 'chapter-01.md', edits: [{ find: 'kitchen radio', replace: 'BBC' }, { find: 'the wireless', replace: 'x' }, { find: 'remembered', replace: 'recalled' }], content: '', remove: false, intentIds: [], rewritesVerbatim: [] }],
        rebuttals: [],
        notes: '',
      }),
      // The second try fixes one edit; the other still does not match.
      'drafter_draft-fix': (req) => {
        fixes.push(promptOf(req));
        return { files: [{ path: 'chapter-01.md', edits: [{ find: 'Jane recalled', replace: 'Jane, at 63, recalled' }, { find: 'the wireless', replace: 'x' }], content: '', remove: false, intentIds: [], rewritesVerbatim: [] }] };
      },
    });
    await chat('One year older, and the BBC');
    await start();

    const cs = await changeSet();
    const after = (p: string) => cs.proposal?.fileChanges.find((c) => c.path === p)?.after;
    expect(after('sauce/characters/jane.md')).toContain('Jane is 63');
    expect(after('draft/chapter-01.md')).toBe('Jane, at 63, recalled the war on the BBC.\n');
    expect(fixes[0]).toContain('the passage is not in the file as it stands now');
    expect(fixes[0]).toContain('Jane recalled the war on the BBC.');
    expect(cs.proposal?.findings.some((f) => f.escalated && f.text.includes('could not be applied') && f.text.includes('the wireless'))).toBe(true);
  });

  it('plans the sauce update, changes each file in its own call, and reports a file whose call fails without losing the rest', async () => {
    const { chat, start, changeSet } = await setup();
    use({
      'continuity_sauce-update': () => ({
        sauceChanges: [
          { path: 'characters/jane.md', change: 'new', brief: 'Jane is 62.', chapters: [], intentIds: [] },
          { path: 'timeline.md', change: 'new', brief: 'Jane was born in 1964.', chapters: [], intentIds: [] },
        ],
        questions: [],
        chapterPlan: [],
        notes: '',
      }),
      'continuity_sauce-edit': (req) => {
        const prompt = req.messages.at(-1)?.content ?? '';
        if (prompt.includes('## Your file: timeline.md')) throw new Error('The connection to claude-opus-5-5 dropped with no finished reply.');
        expect(prompt).toContain('- timeline.md (new): Jane was born in 1964.');
        return { files: [{ path: 'characters/jane.md', edits: [], content: `# Jane\n\n${JANE}\n`, remove: false, intentIds: [] }] };
      },
    });
    await chat('Make Jane older');
    await start();
    const cs = await changeSet();
    expect(cs.proposal?.fileChanges.map((c) => c.path)).toContain('sauce/characters/jane.md');
    expect(cs.proposal?.fileChanges.map((c) => c.path)).not.toContain('sauce/timeline.md');
    const missing = cs.proposal?.findings.filter((f) => f.text.includes('timeline.md'));
    expect(missing).toHaveLength(1);
    expect(missing?.[0]?.text).toMatch(/^Continuity could not change sauce file timeline\.md \(/);
    expect(missing?.[0]?.text).toContain('It was to: Jane was born in 1964.');
  });

  // Project N, 2026-12-13: one call that planned sauce in full detail and the chapters too (37 intents)
  // thought ~112K of its 128K output tokens and was cut off before the chapter plan. Now the plan
  // carries decisions, each sauce-edit call works out the detail, and the chapters are planned in
  // their own call on the updated sauce: each call keeps its full room to think.
  it('plans sauce decisions, leaves the detail to each file, and plans the chapters in their own call on the updated sauce', async () => {
    const { chat, start, changeSet } = await setup();
    use({
      'continuity_sauce-update': () => ({
        sauceChanges: [{ path: 'characters/jane.md', change: 'new', brief: 'Jane is 62: the later intent wins over "Jane is 50".', chapters: [], intentIds: [] }],
        questions: [],
        notes: 'Chose 62.',
      }),
      'continuity_sauce-edit': () => ({ files: [{ path: 'characters/jane.md', edits: [], content: `# Jane\n\n${JANE}\n- Jane is 62. {story · author · committed · fact}\n`, remove: false, intentIds: [] }] }),
      'continuity_chapter-plan': () => ({ chapterPlan: [{ path: 'chapter-01.md', change: 'edit', brief: 'Show her age.', intentIds: [] }], questions: [], keptConflicts: [], notes: '' }),
    });
    await chat('Make Jane older');
    await start();
    const names = provider.names();
    expect(names.indexOf('continuity_chapter-plan')).toBeGreaterThan(names.indexOf('continuity_sauce-edit'));
    expect(names.indexOf('continuity_chapter-plan')).toBeLessThan(names.indexOf('drafter_draft'));
    const plan = provider.calls.find((c) => c.json?.name === 'continuity_sauce-update');
    expect(promptOf(plan)).toContain('Plan sauce only.');
    expect(Object.keys((plan?.json?.schema as { properties: object }).properties)).not.toContain('chapterPlan');
    expect(promptOf(provider.calls.find((c) => c.json?.name === 'continuity_sauce-edit'))).toContain('Work out the detail from the intents');
    // The chapter planner sees the decisions, and sauce as the edits left it.
    const chapters = promptOf(provider.calls.find((c) => c.json?.name === 'continuity_chapter-plan'));
    expect(chapters).toContain('- characters/jane.md (new): Jane is 62: the later intent wins over "Jane is 50".');
    expect(chapters).toContain('Chose 62.');
    expect(chapters).toContain('- Jane is 62. {story · author · committed · fact}');
    expect((await changeSet()).proposal?.fileChanges.map((c) => c.path)).toEqual(['sauce/characters/jane.md', 'draft/chapter-01.md']);
  });

  it('turns planned work that nothing did into a finding, and plans each sauce file once', async () => {
    const { chat, start, changeSet } = await setup();
    use({
      'continuity_sauce-update': () => ({
        sauceChanges: [
          { path: 'characters/jane.md', change: 'new', brief: 'Jane is 62.', chapters: [], intentIds: [] },
          { path: 'characters/jane.md', change: 'edit', brief: 'She hates radios.', chapters: [], intentIds: [] },
          { path: 'places/home.md', change: 'new', brief: 'The house on Elm Street.', chapters: [], intentIds: [] },
        ],
        questions: [],
        chapterPlan: [{ path: 'chapter-01.md', change: 'edit', brief: 'Show her age.', intentIds: [] }],
        notes: '',
      }),
      // One file's call returns nothing for it, and the Drafter changes nothing.
      'continuity_sauce-edit': (req) => {
        const prompt = req.messages.at(-1)?.content ?? '';
        if (prompt.includes('## Your file: places/home.md')) return { files: [] };
        expect(prompt).toContain('Jane is 62.\n\nShe hates radios.');
        return { files: [{ path: 'characters/jane.md', edits: [], content: `# Jane\n\n${JANE}\n`, remove: false, intentIds: [] }] };
      },
      drafter_draft: () => ({ files: [], rebuttals: [], notes: '' }),
    });
    await chat('Make Jane older');
    await start();
    expect(provider.names().filter((n) => n === 'continuity_sauce-edit')).toHaveLength(2);
    const unaccounted = (await changeSet()).proposal?.findings.filter((f) => f.text.startsWith('The plan was to change')).map((f) => f.text);
    expect(unaccounted).toEqual([
      'The plan was to change sauce file places/home.md, but nothing in this merge changed it. It was to: The house on Elm Street.',
      'The plan was to change draft file chapter-01.md, but nothing in this merge changed it. It was to: Show her age.',
    ]);
  });

  it('turns a canvas edit of the draft into an intent and leaves the version untouched', async () => {
    const { app, pid, store } = await setup();
    await store.writeVersion(1, { 'draft/chapter-01.md': 'Old text.\n' });
    const save = await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: 'New text.\n' } });
    expect(save.json().kind).toBe('intent');
    expect(await store.read('output/v0001/draft/chapter-01.md')).toBe('Old text.\n');
    const file = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/file?path=output/v0001/draft/chapter-01.md` })).json();
    expect(file.pendingEdit).toBe('New text.\n');
  });

  it("commits the author's canvas edit even when no chapter is planned and no writer runs", async () => {
    const { app, pid, store, start, act, changeSet } = await setup();
    // Continuity plans no chapters, and there is no Drafter: the edit must still land (it was lost on 2026-12-04).
    const noDrafter = Object.fromEntries(Object.entries(responders).filter(([k]) => k !== 'drafter_draft'));
    provider = new FakeProvider({ ...noDrafter, 'continuity_sauce-update': () => ({ files: [], chapterPlan: [], questions: [], notes: '' }) });
    fake.provider = provider;
    await store.writeVersion(1, { 'draft/chapter-01.md': 'Old text.\n', 'draft/chapter-02.md': 'Other.\n' });
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: 'New text.\n' } });
    await start();
    const cs = await changeSet();
    expect(cs.proposal?.fileChanges.map((c) => [c.path, c.after, c.writtenBy])).toEqual([['draft/chapter-01.md', 'New text.\n', ['author']]]);
    expect(provider.calls.some((c) => promptOf(c).includes("The author's edited versions of draft files are applied as written"))).toBe(true);
    await act({ action: 'accept' });
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe('New text.\n');
    expect(await store.read('output/v0002/draft/chapter-02.md')).toBe('Other.\n');
  });

  // The author's request (2026-12-14): a lone dash fixed by hand and "make the quotes consistent" in
  // chat shouldn't need sauce, candidates and every checker. A squash makes the wording changes,
  // proofreads, and hands back anything that changes the story.
  it('squashes: makes the edits and instructions, proofreads each chapter, and hands story changes back for a full merge', async () => {
    const { app, pid, store, chat, act, changeSet } = await setup();
    await store.writeVersion(1, { 'draft/chapter-01.md': 'Jane said "hi".\n\n—\n\nThe end.\n', 'draft/chapter-02.md': 'Roger said "bye" and left teh room.\n' });
    await store.writeAssistant('assistant/sauce/characters/jane.md', `# Jane\n\n${JANE}\n`);
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: 'Jane said "hi".\n\n⁂\n\nThe end.\n' } });
    let said = 0;
    use({
      producer_chat: () => ({
        ...(responders.producer_chat?.({} as never) as object),
        intents: [said++ === 0 ? { summary: 'Use curly quotes everywhere', detail: 'Make the quotation marks consistent: curly.', verbatim: [] } : { summary: 'Make Jane 72', detail: 'Jane is 72, not 62.', verbatim: [] }],
      }),
    });
    const quotes = (await chat('use curly quotes everywhere')).intents[0]?.id ?? '';
    const older = (await chat('make Jane 72')).intents[0]?.id ?? '';
    use({
      'drafter_squash-edit': () => ({
        files: [],
        styleRules: ['Curly quotation marks throughout.'],
        styleWrites: [{ path: 'style.md', edits: [], content: '# Style\n\n- Curly quotation marks throughout. {story · author · committed · fact}\n', remove: false, intentIds: [quotes] }],
        handBack: [{ intentId: older, why: "Jane's age is a story fact; sauce must change with it." }],
        notes: '',
      }),
      proofreader_proofread: (req) => {
        const brief = req.messages.at(-1)?.content ?? '';
        expect(brief).toContain('- Curly quotation marks throughout.');
        // Wording needs only sauce's style file, not the rest of sauce.
        expect(promptOf(req)).not.toContain('remembers the Vietnam war news');
        if (brief.includes('# Task: proofread chapter-01.md')) {
          // The author's edit changed this chapter, so the proofreader compares it with the committed text.
          expect(brief).toContain('as committed in v1, before this merge');
          return { files: [{ path: 'chapter-01.md', edits: [{ find: 'Jane said "hi".', replace: 'Jane said “hi”.' }], content: '', remove: false, intentIds: [quotes], rewritesVerbatim: [] }], suggestions: [], notes: 'Fixed the quotes.' };
        }
        return { files: [{ path: 'chapter-02.md', edits: [{ find: 'Roger said "bye" and left teh room.', replace: 'Roger said “bye” and left the room.' }], content: '', remove: false, intentIds: [quotes], rewritesVerbatim: [] }], suggestions: [], notes: 'Fixed the quotes.' };
      },
    });
    const estimate = async (parameters: object) => (await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/estimate`, payload: { action: 'start', parameters } })).json<{ likelyUsd: number; mostUsd: number }>();
    const squashCost = await estimate({ ...ONE_ROUND, kind: 'squash', proofread: 'whole' });
    expect(squashCost.mostUsd).toBeGreaterThan(0);
    expect(squashCost.mostUsd).toBeLessThan((await estimate(ONE_ROUND)).mostUsd);
    await act({ action: 'start', parameters: { ...ONE_ROUND, kind: 'squash', proofread: 'whole' } });

    // The whole book is proofread in this merge, so the rules it records are committed.
    expect(promptOf(provider.calls.find((c) => c.json?.name === 'drafter_squash-edit'))).toContain('record them in style.md as committed');
    // Nothing of the full merge runs: no sauce plan, summaries, candidates, checkers or Producer.
    // (The editor first chooses chapters to read, as every writer does.)
    expect(new Set(provider.names().filter((n) => n !== 'producer_chat' && !n.endsWith('_read-files')))).toEqual(new Set(['drafter_squash-edit', 'proofreader_proofread']));
    expect(provider.names().filter((n) => n === 'proofreader_proofread')).toHaveLength(2);
    const cs = await changeSet();
    expect(cs.proposal?.fileChanges.map((c) => [c.path, c.after])).toEqual([
      ['sauce/style.md', '# Style\n\n- Curly quotation marks throughout. {story · author · committed · fact}\n'],
      ['draft/chapter-01.md', 'Jane said “hi”.\n\n⁂\n\nThe end.\n'],
      ['draft/chapter-02.md', 'Roger said “bye” and left the room.\n'],
    ]);
    expect(cs.proposal?.deferredIntentIds).toEqual([older]);
    expect(cs.proposal?.summary).toContain("wait for a full merge:\n- Make Jane 72: Jane's age is a story fact");
    expect(cs.proposal?.summary).toContain('- chapter-01.md: Fixed the quotes.');

    // Accepting is unchanged; the story change waits for the next merge.
    await act({ action: 'accept' });
    expect(await store.read('output/v0002/draft/chapter-02.md')).toBe('Roger said “bye” and left the room.\n');
    expect(await store.read('assistant/sauce/style.md')).toContain('Curly quotation marks throughout.');
    expect((await changeSet()).intents.map((i) => i.id)).toEqual([older]);
  });

  // Project N, 2026-12-28: a squash of direct edits alone went a second round for fixes the Producer
  // recommended, which no squash stage made, and then asked for a third.
  it('squashes in one pass: corrections to accept or reject, and suggestions that wait for a full merge', async () => {
    const { app, pid, store, act, record, changeSet } = await setup();
    await store.writeVersion(1, { 'draft/chapter-01.md': 'Jane said hi.\n\nThe end.\n', 'draft/chapter-02.md': 'Roger left teh room.\n\nHe ran.\n' });
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: 'Jane said hello.\n\nThe end.\n' } });
    const fix = (path: string, find: string, replace: string) => ({ path, edits: [{ find, replace }], content: '', remove: false, intentIds: [], rewritesVerbatim: [] });
    use({
      proofreader_proofread: (req) =>
        (req.messages.at(-1)?.content ?? '').includes('# Task: proofread chapter-02.md')
          ? {
              files: [fix('chapter-02.md', 'left teh room', 'left the room'), fix('chapter-02.md', 'He ran.', 'He ran!')],
              suggestions: [
                { text: 'Roger leaves by the window here and the door in chapter 1.', suggestion: 'Use the door in both.' },
                { text: 'Roger is 40 here.', suggestion: 'Make him 41.' },
              ],
              notes: '',
            }
          : { files: [], suggestions: [], notes: '' },
    });
    // Rounds and accepting by itself belong to a full merge; a squash ignores them.
    await act({ action: 'start', parameters: { ...ONE_ROUND, kind: 'squash', proofread: 'whole', maxRounds: 3, stopAt: 'none', atEnd: 'accept' } });
    const done = await record();
    expect(done).toMatchObject({ state: 'approving', summary: { rounds: 1 } });
    expect(done.actions.map((a) => a.id).sort()).toEqual(['abandon', 'accept']);
    expect(provider.names()).not.toContain('producer_merge-summary');
    expect(done.review?.decisions.map((d) => [d.from, d.text, d.suggestion])).toEqual([
      ['proofreader', 'chapter-02.md: Roger leaves by the window here and the door in chapter 1.', 'chapter-02.md: Use the door in both.'],
      ['proofreader', 'chapter-02.md: Roger is 40 here.', 'chapter-02.md: Make him 41.'],
    ]);

    // One correction turned down, one suggestion approved.
    const units = done.changes.find((c) => c.path === 'draft/chapter-02.md')?.units ?? [];
    expect(units).toHaveLength(2);
    const review = await app.inject({
      method: 'PUT',
      url: `/api/projects/${pid}/merge/review`,
      payload: { mergeId: done.review?.mergeId, changes: { [units[1] ?? '']: { accept: false, reason: '' } }, decisions: { [done.review?.decisions[0]?.id ?? '']: { choice: 'suggested', text: '' } } },
    });
    expect(review.statusCode).toBe(200);
    const outcome = (await record()).review?.outcome.join(' ');
    expect(outcome).toContain('1 rejected change keeps the text of v0001.');
    expect(outcome).toContain("1 suggestion waits as an intent for a full merge. 1 suggestion you didn't answer is dropped.");
    await act({ action: 'accept' });
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe('Jane said hello.\n\nThe end.\n');
    expect(await store.read('output/v0002/draft/chapter-02.md')).toBe('Roger left the room.\n\nHe ran.\n');
    // Rejecting a correction asks for nothing; only the approved suggestion waits.
    expect((await changeSet()).intents.map((i) => i.summary)).toEqual(['chapter-02.md: Use the door in both.']);
  });

  it('answers the rest of the review by the patterns the author teaches it, and saves what they come to', async () => {
    const { app, pid, store, act, record, review } = await setup();
    await store.writeVersion(1, { 'draft/chapter-01.md': 'One.  Two.\n\nRed.\n', 'draft/chapter-02.md': 'Three.  Four.\n\nFive.  Red.\n' });
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: 'One. Two.\n\nRed.\n' } });
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-02.md', content: 'Three. Four.\n\nFive. Blue.\n' } });
    use({ proofreader_proofread: () => ({ files: [], suggestions: [], notes: '' }) });
    await act({ action: 'start', parameters: { ...ONE_ROUND, kind: 'squash' } });
    const [first, same, mixed] = (await record()).changes.flatMap((c) => c.units) as [string, string, string];
    const res = await review({ changes: { [first]: { accept: false, reason: '' } }, learn: true });
    const { answers, outcome } = res.json<MergeRecord>().review ?? {};
    expect(answers?.changes).toEqual({ [first]: { accept: false, reason: '' }, [same]: { accept: false, reason: '', learned: true } });
    expect(outcome?.join(' ')).toContain('1 change was answered by the patterns you taught.');
    await review({ changes: { [mixed]: { accept: true, reason: '' } } });
    await act({ action: 'accept' });
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe('One.  Two.\n\nRed.\n');
    expect(await store.read('output/v0002/draft/chapter-02.md')).toBe('Three.  Four.\n\nFive. Blue.\n');
  });

  it('saves the author’s edits as they are, with no agent, and leaves what needs one waiting', async () => {
    const { app, pid, store, chat, act, record, changeSet } = await setup();
    await store.writeVersion(1, { 'draft/chapter-01.md': 'Jane said hi.\n', 'draft/chapter-02.md': 'Roger left teh room.\n' });
    await store.writeAssistant('assistant/sauce/characters/jane.md', '# Jane\n\nJane is 62.\n');
    const edit = async (path: string, content: string) => (await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path, content } })).json<{ intentId: string }>().intentId;
    // A typo and odd spacing stay: nothing reads or tidies the author's words.
    const words = 'Jane  said hello,, and left teh pond.\n';
    const asked = (await chat('make Jane 72')).intents[0]?.id ?? '';
    const mine = [await edit('output/v0001/draft/chapter-01.md', words)];
    const AS_IS = { ...ONE_ROUND, kind: 'as-is', atEnd: 'wait' };
    expect((await record()).asIsIntentIds).toEqual(mine);
    // What needs an agent is refused, not dropped.
    const refused = await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', intentIds: [asked, ...mine], parameters: AS_IS } });
    expect(refused.statusCode).toBe(409);
    expect(refused.body).toContain('Only your own edits');

    // Free, so a project over its cap can still do it.
    const meta = await store.readMeta();
    await store.writeMeta({ ...meta, budget: { alertUsd: 0, capUsd: 0 } });
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/estimate`, payload: { action: 'start', intentIds: mine, parameters: AS_IS } })).json()).toMatchObject({ likelyUsd: 0, mostUsd: 0, calls: 0, exceedsCap: false });
    const before = provider.calls.length;
    await act({ action: 'start', intentIds: mine, parameters: AS_IS });
    expect(provider.calls).toHaveLength(before);

    // Saved at once, though the parameters say to wait: there is nothing to review.
    expect(await store.latestVersion()).toBe(2);
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe(words);
    expect(await store.read('output/v0002/draft/chapter-02.md')).toBe('Roger left teh room.\n');
    expect(await store.read('assistant/sauce/characters/jane.md')).toBe('# Jane\n\nJane is 62.\n');
    expect((await changeSet()).intents.map((i) => i.id)).toEqual([asked]);
    expect(await record()).toMatchObject({ state: 'configuring', notice: expect.stringMatching(/^Saved as v0002/) });

    // The author's own edit of sauce goes in too; an edit of the version before does not, since it would undo later changes.
    const sauce = await edit('assistant/sauce/characters/jane.md', '# Jane\n\nJane is 72.\n');
    await edit('output/v0001/draft/chapter-02.md', 'Old.\n');
    expect((await record()).asIsIntentIds).toEqual([sauce]);
    await act({ action: 'start', intentIds: [sauce], parameters: AS_IS });
    expect(await store.read('assistant/sauce/characters/jane.md')).toBe('# Jane\n\nJane is 72.\n');
    expect(await store.read('output/v0003/draft/chapter-01.md')).toBe(words);
    expect(provider.calls).toHaveLength(before);
  });

  it('restarts the merge when the author changes or takes out an intent it locked, keeping every intent', async () => {
    const { app, pid, store, chat, start, record } = await setup();
    const id = (await chat('Jane older')).intents[0]?.id ?? '';
    await chat('Roger speaks French');
    await start();
    expect((await record()).state).toBe('approving');
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/changeset/intents/${id}`, payload: { dropped: true } });
    const back = await record();
    expect(back).toMatchObject({ state: 'configuring', includedIntentIds: [] });
    expect(back.notice).toMatch(/^You took out “Make Jane ten years older”, which the merge was working on/);
    expect(back.intents.map((i) => i.dropped)).toEqual([true, false]);
    const [copy] = await store.listFiles('assistant/changesets/archive');
    expect(JSON.parse(await store.read(copy ?? '')).proposal).toBeDefined();
    // A move the table doesn't have is refused.
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'accept' } })).statusCode).toBe(409);
  });

  it('stops every model call once the spend cap is reached', async () => {
    const { app, pid, store } = await setup();
    const meta = await store.readMeta();
    await store.writeMeta({ ...meta, budget: { alertUsd: 0, capUsd: 0 } });
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'hello' } })).statusCode).toBe(402);
    expect(provider.calls).toHaveLength(0);
  });

  it('abandons a finished merge: its work is archived, the intents wait again', async () => {
    const { store, chat, start, act, record } = await setup();
    await chat('Make Jane older');
    await start();
    await act({ action: 'abandon' });
    const back = await record();
    expect(back).toMatchObject({ state: 'configuring', summary: null, changes: [] });
    expect(back.notice).toMatch(/^You abandoned the merge/);
    expect(back.intents.filter((i) => !i.dropped)).toHaveLength(1);
    expect((await readPending(store))?.comments).toEqual([]);
    const [copy] = await store.listFiles('assistant/changesets/archive');
    expect(JSON.parse(await store.read(copy ?? '')).proposal).toBeDefined();
  });

  it('keeps the proposal when the sauce catch-up fails, and tells the author', async () => {
    const { chat, start, changeSet } = await setup();
    use({ 'continuity_sauce-catchup': () => Promise.reject(new Error('continuity returned invalid output 3 times')) });
    await chat('Make Jane older');
    await start();
    expect(provider.names()).toContain('continuity_sauce-catchup');
    const cs = await changeSet();
    expect(cs.proposal?.findings.find((f) => f.text.startsWith('Continuity could not add what the final draft introduced'))?.escalated).toBe(true);
  });

  it('closes the change-set without a new version when the proposal changes nothing, and says so', async () => {
    const { store, chat, start, act, record } = await setup();
    use({ 'continuity_sauce-update': () => ({ files: [], questions: [], notes: '' }), drafter_draft: () => ({ files: [], rebuttals: [], notes: '' }) });
    await chat('Is Jane old enough?');
    await start();
    await act({ action: 'accept' });
    expect(await store.latestVersion()).toBe(0);
    expect(await record()).toMatchObject({ state: 'not_merging', notice: 'Nothing changed, so no new version was saved.' });
  });

  it('shows a running merge as a job, lets the author keep chatting, and keeps what they add for the next merge', async () => {
    const { app, pid, path, store, chat, act, record } = await setup();
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    use({
      'continuity_sauce-update': async () => {
        await held;
        return responders['continuity_sauce-update']?.({} as never);
      },
    });
    await chat('Make Jane older');
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await new Promise((r) => setTimeout(r, 20));
    const [job] = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/jobs` })).json<BackgroundJob[]>();
    expect(job).toMatchObject({ kind: 'merge', status: 'running' });
    expect(job?.step).toMatch(/Continuity is planning the sauce/);
    expect(job?.active.map((a) => `${a.agent}:${a.purpose}`)).toEqual(['continuity:sauce-update']);

    // Chat still works while the merge runs; the new intent waits for the next merge.
    const lateId = (await chat('Roger speaks French')).intents[0]?.id ?? '';
    expect((await record()).waitingIntentIds).toEqual([lateId]);
    release();
    await waitForMerge(path);
    const cs = await readPending(store);
    expect(cs?.proposal?.intentIds).not.toContain(lateId);

    await act({ action: 'accept' });
    expect((await readPending(store))?.intents.map((i) => i.id)).toEqual([lateId]);
    expect((await record()).notice).toBe('Saved as v0001. Your intents for the next merge are waiting.');
  });

  it('cancels a running merge from the Tasks menu the same as abandoning it: nothing is proposed and the intents stay', async () => {
    const { app, pid, path, chat, record } = await setup();
    use({ 'continuity_sauce-update': () => new Promise(() => {}) });
    await chat('Make Jane older');
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await new Promise((r) => setTimeout(r, 20));
    const [job] = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/jobs` })).json<BackgroundJob[]>();
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/jobs/${job?.id}/cancel` })).json().cancelling).toBe(true);
    await waitForMerge(path);
    await new Promise((r) => setTimeout(r, 20));
    const back = await record();
    expect(back).toMatchObject({ state: 'configuring', includedIntentIds: [] });
    expect(back.notice).toMatch(/^You cancelled the merge/);
    expect(provider.names()).not.toContain('drafter_draft');
  });

  it('encodes project ids with slashes', () => {
    expect(encodeProjectId('Fiction/Beach')).not.toContain('/');
  });
});
