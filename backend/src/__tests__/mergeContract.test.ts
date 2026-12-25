import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MERGE_ACTIONS, MERGE_EVENTS, MERGE_INPUTS, MERGE_STATES, PAUSE_OWNERS, PAUSE_REASONS, type ChangeSet } from '@skai/shared';
import { BudgetExceededError } from '../agents/runner';
import { LlmConnectionError, ProviderNotConfiguredError } from '../providers/llm/types';
import { actionsIn } from '../changesets/mergeMoves';
import { MergePauseSignal, pauseFor } from '../changesets/mergePause';
import { mergeRecord } from '../changesets/mergeRecord';
import { addIntents, DEFAULT_PARAMETERS, mergeStateOf, readPending } from '../changesets/service';
import { ALL_FIELDS, tempWorkspace } from './helpers';

/**
 * The contract between the merge engine and the page (spec §10.4): the engine emits only the
 * states, pause reasons, owners, actions and inputs that @skai/shared lists, so the page can rely
 * on them. A new one goes in the shared lists first, then the engine.
 */
const CHANGESETS = path.resolve(__dirname, '../changesets');

let cleanup = () => {};
afterEach(() => cleanup());

function changeSet(over: Partial<ChangeSet> = {}): ChangeSet {
  return { id: 'cs', createdAt: '', updatedAt: '', baseVersion: 0, intents: [], comments: [], rejected: [], notice: '', ...over };
}

const intent = (id: string) => ({ id, source: 'chat' as const, summary: id, detail: '', verbatim: [], authorRef: '', createdAt: '', dropped: false, webSources: [], imagesOnly: false, material: [] });
const merge = { id: 'm', startedAt: '', intentIds: ['a'], parameters: DEFAULT_PARAMETERS, guidance: [], round: 1, startSpentUsd: 0, seconds: 0, pauseRequested: false, seen: [], errors: [], ended: '', phase: 'merging' as const, traceIds: [], excluded: [], excludedRef: '', review: { changes: {}, decisions: {} } };

describe('the merge contract', () => {
  it('pauses only for reasons the shared list names', () => {
    const codes = readdirSync(CHANGESETS)
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) => [...readFileSync(path.join(CHANGESETS, f), 'utf8').matchAll(/code: '([a-z_]+)'/g)].map((m) => m[1] ?? ''));
    expect(codes.length).toBeGreaterThan(5);
    expect(codes.filter((c) => !(PAUSE_REASONS as readonly string[]).includes(c))).toEqual([]);
  });

  it('says who must act on every pause, from the shared lists', () => {
    const errors: unknown[] = [
      new BudgetExceededError('cap'),
      new ProviderNotConfiguredError('no key'),
      new LlmConnectionError('dropped'),
      Object.assign(new Error('Your credit balance is too low'), { status: 400 }),
      Object.assign(new Error('unauthorized'), { status: 401 }),
      Object.assign(new Error('overloaded'), { status: 529 }),
      new Error('something else'),
      new MergePauseSignal({ code: 'missing_fields', owner: 'author', text: 'The project needs its target length first.', detail: '' }),
    ];
    const pauses = errors.map((e) => pauseFor(e));
    // Anthropic's own account spend limit comes as a 400; it is the author's to fix outside the app (Project N, 2026-12-13).
    const overLimit = pauseFor(Object.assign(new Error('400 {"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}}'), { status: 400 }));
    expect(overLimit).toMatchObject({ code: 'service', owner: 'outside' });
    for (const p of pauses) {
      expect(PAUSE_REASONS).toContain(p.code);
      expect(PAUSE_OWNERS).toContain(p.owner);
      expect(p.text.length).toBeGreaterThan(10);
    }
    expect(pauses.map((p) => p.code)).toEqual(['budget', 'service', 'connection', 'service', 'service', 'service', 'failed', 'missing_fields']);
  });

  it('offers only actions and inputs the shared lists name, in every state', () => {
    for (const state of MERGE_STATES) {
      for (const a of actionsIn(state, { hasResult: true, wantsMore: true })) {
        expect(MERGE_ACTIONS).toContain(a.id);
        for (const input of a.inputs) expect(MERGE_INPUTS).toContain(input);
      }
    }
  });

  it('checks its own moves against the move table, not only the author\'s clicks', () => {
    // Each thing the engine reports is passed to `move` (or to `putAwayMerge`, which calls it) where it
    // happens, so the tests that drive a merge fail if the table and `mergeStateOf` ever disagree.
    const source = ['mergeControl.ts', 'service.ts'].map((f) => readFileSync(path.join(CHANGESETS, f), 'utf8')).join('\n');
    const unchecked = MERGE_EVENTS.filter((e) => !new RegExp(`(move|putAwayMerge)\\([^;]*'${e}'`).test(source));
    expect(unchecked).toEqual([]);
  });

  it('puts every change-set in exactly one of the five states', () => {
    const cases: [ChangeSet | null, string][] = [
      [null, 'not_merging'],
      [changeSet(), 'not_merging'],
      [changeSet({ intents: [intent('a')] }), 'configuring'],
      [changeSet({ intents: [intent('a')], merge: { ...merge, pause: { code: 'budget', owner: 'author', text: '', detail: '', at: '' } } }), 'paused'],
    ];
    for (const [cs, state] of cases) expect(mergeStateOf(cs, 'no-such-project')).toBe(state);
  });

  it('builds records the page can render with nothing but the record', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const empty = await mergeRecord(store, null);
    expect(empty).toMatchObject({ state: 'not_merging', actions: [], needsAuthor: false, reason: null, progress: null, summary: null });
    await addIntents(store, [{ source: 'chat', summary: 'Jane older', detail: '', verbatim: [], authorRef: 'author/chat/x.md' }]);
    const configuring = await mergeRecord(store, await readPending(store));
    expect(configuring.state).toBe('configuring');
    expect(configuring.parameters).toEqual(DEFAULT_PARAMETERS);
    expect(configuring.actions.map((a) => [a.id, a.inputs, a.costs])).toEqual([['start', ['intents', 'parameters', 'guidance'], true]]);
  });
});

describe('the pending change-set lock (review fault 1)', () => {
  it('loses no intent when many writers add at once', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    await Promise.all(Array.from({ length: 20 }, (_, i) => addIntents(store, [{ source: 'chat', summary: `Idea ${i}`, detail: '', verbatim: [], authorRef: 'author/chat/x.md' }])));
    expect((await readPending(store))?.intents).toHaveLength(20);
  });
});
