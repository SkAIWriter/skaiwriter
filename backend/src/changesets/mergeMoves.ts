import type { MergeAction, MergeActionId, MergeEvent, MergeState } from '@skai/shared';

/** A move the table doesn't allow, e.g. resuming a merge that isn't paused. */
export class MergeMoveError extends Error {}

/**
 * Every move a merge can make between its five states (spec §10.4), as data. This table is the
 * only place a move is decided: the engine asks `move` before it changes state, and the actions
 * the page may offer in a state are read from the same rows (`actionsIn`), so the two can't
 * disagree. A new move goes in the spec first, then here.
 *
 * `idle` stands for "no merge exists": Configuring when intents wait, Not merging when none do
 * (`settle`). Intents arriving or leaving while no merge exists move between those two the
 * same way, so they need no rows.
 */
export type MergeTrigger = MergeActionId | MergeEvent;

/** What some moves depend on besides the state. */
export interface MergeFacts {
  /** It has finished a round, so there is a result to take. */
  hasResult: boolean;
  /** A limit stopped it while the Producer still wanted another round. */
  wantsMore: boolean;
}

interface Move {
  from: MergeState;
  on: MergeTrigger;
  to: MergeState | 'idle';
  /** Offered only when this is true of the merge. */
  needs?: keyof MergeFacts;
}

export const MERGE_MOVES: readonly Move[] = [
  // The author's actions.
  { from: 'configuring', on: 'start', to: 'running' },
  // A pause is a request: the merge stays Running until the stage in progress ends, then reports `paused`.
  { from: 'running', on: 'pause', to: 'running' },
  { from: 'running', on: 'abandon', to: 'idle' },
  { from: 'paused', on: 'resume', to: 'running' },
  { from: 'paused', on: 'take_result', to: 'approving', needs: 'hasResult' },
  { from: 'paused', on: 'abandon', to: 'idle' },
  // Accepting runs the last stage (making planned pictures, saving the version), which can pause like any other.
  { from: 'approving', on: 'accept', to: 'running' },
  { from: 'approving', on: 'continue', to: 'running', needs: 'wantsMore' },
  { from: 'approving', on: 'abandon', to: 'idle' },
  // What the engine reports.
  { from: 'running', on: 'paused', to: 'paused' },
  { from: 'running', on: 'finished', to: 'approving' },
  { from: 'running', on: 'saved', to: 'idle' },
  // The author changed what a merge locked: its work is put away and the intents wait again.
  { from: 'running', on: 'intents_changed', to: 'idle' },
  { from: 'paused', on: 'intents_changed', to: 'idle' },
  { from: 'approving', on: 'intents_changed', to: 'idle' },
];

/** What each action takes and warns about, defined once. */
const ACTIONS: Record<MergeActionId, Omit<MergeAction, 'id'>> = {
  start: { inputs: ['intents', 'parameters', 'guidance'], asksFirst: false, costs: true },
  pause: { inputs: [], asksFirst: false, costs: false },
  // A merge paused at its budget goes on only with a bigger one, so resuming can change the parameters.
  resume: { inputs: ['parameters'], asksFirst: false, costs: true },
  abandon: { inputs: [], asksFirst: true, costs: false },
  // The round in progress is lost, so it asks.
  take_result: { inputs: [], asksFirst: true, costs: false },
  // The merge's own rounds go on, with a bigger budget.
  continue: { inputs: ['parameters'], asksFirst: false, costs: true },
  // Accepting makes the planned pictures, which costs money.
  accept: { inputs: ['review'], asksFirst: false, costs: true },
};

/** The order actions are offered in, most useful first. */
const OFFER_ORDER: readonly MergeActionId[] = ['start', 'resume', 'accept', 'continue', 'take_result', 'pause', 'abandon'];

/** Not merging or Configuring, by whether intents wait. */
export function settle(to: MergeState | 'idle', intentsWaiting: boolean): MergeState {
  if (to !== 'idle') return to;
  return intentsWaiting ? 'configuring' : 'not_merging';
}

/** The state a merge is in after `on`, or a refusal when the table has no such move. */
export function move(from: MergeState, on: MergeTrigger, intentsWaiting: boolean): MergeState {
  const row = MERGE_MOVES.find((m) => m.from === from && m.on === on);
  if (!row) throw new MergeMoveError(`A merge that is ${from.replace('_', ' ')} can't ${on.replace('_', ' ')}.`);
  return settle(row.to, intentsWaiting);
}

/** What the author may do in a state, most useful first. */
export function actionsIn(state: MergeState, facts: MergeFacts): MergeAction[] {
  const offered = new Set(MERGE_MOVES.filter((m) => m.from === state && (!m.needs || facts[m.needs])).map((m) => m.on));
  return OFFER_ORDER.filter((id) => offered.has(id)).map((id) => ({ id, ...ACTIONS[id] }));
}
