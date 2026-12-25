import { describe, expect, it } from 'vitest';
import { MERGE_ACTIONS, MERGE_EVENTS, MERGE_STATES, type MergeState } from '@skai/shared';
import { MERGE_MOVES, MergeMoveError, actionsIn, move, settle } from '../changesets/mergeMoves';

/** Every state reachable from `from`, with intents waiting or not after each move. */
function reachable(from: MergeState): Set<MergeState> {
  const seen = new Set<MergeState>([from]);
  const queue: MergeState[] = [from];
  while (queue.length) {
    const at = queue.shift()!;
    for (const row of MERGE_MOVES.filter((m) => m.from === at)) {
      for (const waiting of [true, false]) {
        const next = settle(row.to, waiting);
        if (!seen.has(next)) {
          seen.add(next);
          queue.push(next);
        }
      }
    }
  }
  return seen;
}

/** Every offer a state can make. */
const ALL = { hasResult: true, wantsMore: true };

describe('merge moves (spec §10.4)', () => {
  it('reaches every state from Configuring, and gets back to no merge from each', () => {
    expect([...reachable('configuring')].sort()).toEqual([...MERGE_STATES].sort());
    for (const state of ['running', 'paused', 'approving'] as const) {
      expect(reachable(state).has('not_merging'), state).toBe(true);
    }
  });

  it('has one row for a state and trigger', () => {
    const keys = MERGE_MOVES.map((m) => `${m.from} ${m.on}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('uses every action and event in the contract, and nothing else', () => {
    const used = new Set(MERGE_MOVES.map((m) => m.on));
    expect([...used].sort()).toEqual([...MERGE_ACTIONS, ...MERGE_EVENTS].sort());
  });

  it('offers each action exactly where the table has its move', () => {
    for (const state of MERGE_STATES) {
      const offered = actionsIn(state, ALL).map((a) => a.id);
      const inTable = MERGE_MOVES.filter((m) => m.from === state && (MERGE_ACTIONS as readonly string[]).includes(m.on)).map((m) => m.on);
      expect([...offered].sort(), state).toEqual([...inTable].sort());
    }
  });

  it('keeps the author in control: a merge that exists can always be abandoned, and abandoning keeps the intents', () => {
    for (const state of ['running', 'paused', 'approving'] as const) {
      const abandon = actionsIn(state, ALL).find((a) => a.id === 'abandon');
      expect(abandon?.asksFirst, state).toBe(true);
      expect(move(state, 'abandon', true)).toBe('configuring');
    }
  });

  it('means resumable when it says paused, and pausable when it says running', () => {
    expect(move('paused', 'resume', true)).toBe('running');
    expect(actionsIn('running', ALL).map((a) => a.id)).toEqual(['pause', 'abandon']);
    expect(move('running', 'pause', true)).toBe('running');
    expect(move('running', 'paused', true)).toBe('paused');
  });

  it('offers accept and abandon at approval, in that order', () => {
    expect(actionsIn('approving', { hasResult: true, wantsMore: false }).map((a) => a.id)).toEqual(['accept', 'abandon']);
    // Only a Producer that wants another round can be given one.
    expect(actionsIn('approving', { hasResult: true, wantsMore: true }).map((a) => a.id)).toEqual(['accept', 'continue', 'abandon']);
  });

  it('offers a stopped merge its last finished round, only when there is one', () => {
    expect(actionsIn('paused', { hasResult: true, wantsMore: false }).map((a) => a.id)).toEqual(['resume', 'take_result', 'abandon']);
    expect(actionsIn('paused', { hasResult: false, wantsMore: false }).map((a) => a.id)).toEqual(['resume', 'abandon']);
    expect(move('paused', 'take_result', true)).toBe('approving');
  });

  it('says so before anything that calls a model', () => {
    for (const id of ['start', 'resume'] as const) {
      const action = MERGE_STATES.flatMap((s) => actionsIn(s, ALL)).find((a) => a.id === id);
      expect(action?.costs, id).toBe(true);
    }
  });

  it('settles to Configuring when intents wait and Not merging when none do', () => {
    expect(move('running', 'saved', true)).toBe('configuring');
    expect(move('running', 'saved', false)).toBe('not_merging');
  });

  it('refuses a move the table does not have', () => {
    expect(() => move('not_merging', 'start', false)).toThrow(MergeMoveError);
    expect(() => move('configuring', 'resume', true)).toThrow(MergeMoveError);
    expect(() => move('approving', 'pause', true)).toThrow(MergeMoveError);
  });
});
