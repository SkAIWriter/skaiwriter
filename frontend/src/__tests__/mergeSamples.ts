import { PAUSE_REASONS, type Intent, type MergeAction, type MergeRecord, type MergeState, type PauseOwner } from '@skai/shared';

/**
 * Sample merge records, one per state and per pause reason (spec §10.4): they drive the page with
 * no server. Actions here mirror the backend's move table (mergeMoves.ts actionsIn), which the
 * backend's own tests check; the page offers whatever a record says, nothing more.
 */
const ACTIONS: Record<MergeState, MergeAction[]> = {
  not_merging: [],
  configuring: [{ id: 'start', inputs: ['intents', 'parameters', 'guidance'], asksFirst: false, costs: true }],
  running: [
    { id: 'pause', inputs: [], asksFirst: false, costs: false },
    { id: 'abandon', inputs: [], asksFirst: true, costs: false },
  ],
  paused: [
    { id: 'resume', inputs: ['parameters'], asksFirst: false, costs: true },
    { id: 'abandon', inputs: [], asksFirst: true, costs: false },
  ],
  approving: [
    { id: 'accept', inputs: ['review'], asksFirst: false, costs: true },
    { id: 'abandon', inputs: [], asksFirst: true, costs: false },
  ],
};

export const intent = (id: string, summary: string, dropped = false): Intent => ({
  id,
  source: 'chat',
  summary,
  detail: `${summary}, in more words.`,
  verbatim: [],
  authorRef: `author/chat/${id}.md`,
  createdAt: '2026-12-06T10:00:00.000Z',
  dropped,
  webSources: [],
  imagesOnly: false,
  material: [],
});

function base(state: MergeState): MergeRecord {
  return {
    state,
    latestVersion: 3,
    waitingIntentIds: [],
    asIsIntentIds: [],
    includedIntentIds: [],
    intents: [],
    parameters: { kind: 'full', proofread: 'whole', maxRounds: 3, stopAt: 'minor', budgetUsd: 25, stopWhenStuck: true, atEnd: 'wait' },
    guidance: [],
    reason: null,
    progress: null,
    actions: ACTIONS[state],
    summary: null,
    account: '',
    changes: [],
    review: null,
    report: [],
    notice: '',
    needsAuthor: false,
  };
}

const twoIntents = [intent('a1', 'Make Jane ten years older'), intent('b2', 'Roger speaks French')];

export const NOT_MERGING: MergeRecord = { ...base('not_merging'), notice: 'Saved as v0003.' };

export const CONFIGURING: MergeRecord = {
  ...base('configuring'),
  intents: [...twoIntents, intent('c3', 'An idea set aside', true)],
  waitingIntentIds: ['a1', 'b2'],
};

export const RUNNING: MergeRecord = {
  ...base('running'),
  intents: twoIntents,
  includedIntentIds: ['a1'],
  waitingIntentIds: ['b2'],
  progress: { label: 'Writing the chapter several ways and composing it', stage: 4, stages: 9, round: 1, rounds: 3, spentUsd: 1.234, pausing: false },
};

const REASON_TEXT: Record<string, { owner: PauseOwner; text: string }> = {
  author_paused: { owner: 'author', text: 'You paused the merge. Resume it to go on from here.' },
  service: { owner: 'outside', text: 'A model service says the account is out of funds. Top it up, then resume.' },
  connection: { owner: 'outside', text: 'The connection to a model service kept dropping, even after a retry.' },
  budget: { owner: 'author', text: 'The merge has spent $25.10 of its $25.00 budget.' },
  missing_fields: { owner: 'author', text: 'Before any prose can be written, the project needs: Target length.' },
  producer_decision: { owner: 'author', text: 'Should Jane be 62 or 72? The intents say both.' },
  failed: { owner: 'author', text: 'Something unexpected stopped the merge.' },
  // A reason the page has no words for: it falls back to the engine's sentence.
  quota_window: { owner: 'outside', text: 'The provider asks to wait until its hourly window resets.' },
};

export const PAUSED: Record<string, MergeRecord> = Object.fromEntries(
  [...PAUSE_REASONS, 'quota_window'].map((code) => {
    const r = REASON_TEXT[code] ?? { owner: 'author' as const, text: code };
    return [
      code,
      {
        ...base('paused'),
        intents: twoIntents,
        includedIntentIds: ['a1', 'b2'],
        reason: { code, owner: r.owner, text: r.text, detail: `The facts behind ${code}.`, at: '2026-12-06T10:05:00.000Z' },
        needsAuthor: r.owner === 'author',
      },
    ];
  }),
);

/** Stopped in a later round: the round before it finished, so its result can be taken. */
export const PAUSED_WITH_RESULT: MergeRecord = {
  ...(PAUSED.service as MergeRecord),
  actions: ACTIONS.paused.flatMap((a) => (a.id === 'abandon' ? [{ id: 'take_result' as const, inputs: [], asksFirst: true, costs: false }, a] : [a])),
};

export const APPROVING: MergeRecord = {
  ...base('approving'),
  intents: twoIntents,
  includedIntentIds: ['a1', 'b2'],
  needsAuthor: true,
  summary: {
    rounds: 2,
    costUsd: 4.12,
    seconds: 754,
    ended: 'Done after 2 rounds: the recommendations left are minor.',
    errors: ['Paused: The connection to a model service kept dropping, even after a retry.'],
    changes: { chapters: 1, sauceFiles: 2, pictures: 0 },
    decisions: 1,
    picturesUsd: 0,
  },
  account: 'Jane is now **62**; chapter 1 shows her memory of the war.',
  changes: [
    { path: 'draft/chapter-01.md', kind: 'draft', name: 'chapter-01.md', status: 'changed', notes: ['composed from 4 drafts'], serves: ['Make Jane ten years older'], units: ['draft/chapter-01.md#0', 'draft/chapter-01.md#1'] },
    { path: 'sauce/characters/jane.md', kind: 'sauce', name: 'characters/jane.md', status: 'new', notes: [], serves: ['Make Jane ten years older'], units: ['sauce/characters/jane.md'] },
  ],
  review: {
    mergeId: 'm1',
    decisions: [
      { id: 'question-0', from: 'Producer', text: 'Which beach?', suggestion: 'Use the public beach.' },
      { id: 'finding-2', from: 'audience', text: 'The war comes too soon.', suggestion: '' },
    ],
    answers: { changes: {}, decisions: {} },
    outcome: ['3 of 3 changes go into v0004, none of them looked at yet.'],
  },
  report: [
    { kind: 'decisions', title: 'Choices made for you', gist: '1 choice under what you delegated.', needsAuthor: false, items: [{ title: 'Choice 1', text: 'It is the BBC.' }] },
    // A kind the page has never seen renders like any other.
    { kind: 'sensitivity_read', title: 'A sensitivity read', gist: 'Nothing to change.', needsAuthor: false, items: [{ title: 'Reader', text: 'All fine.', link: 'https://example.com/guide' }] },
  ],
};

/** Stopped at its budget with the Producer wanting another round. */
export const WANTS_MORE: MergeRecord = {
  ...APPROVING,
  actions: ACTIONS.approving.flatMap((a): MergeAction[] => (a.id === 'accept' ? [a, { id: 'continue', inputs: ['parameters'], asksFirst: false, costs: true }] : [a])),
};

/** Every sample, by name, for tests that run over all of them. */
export const ALL_SAMPLES: [string, MergeRecord][] = [
  ['not merging', NOT_MERGING],
  ['configuring', CONFIGURING],
  ['running', RUNNING],
  ...Object.entries(PAUSED).map(([code, r]): [string, MergeRecord] => [`paused: ${code}`, r]),
  ['paused: with a finished round to take', PAUSED_WITH_RESULT],
  ['approving', APPROVING],
  ['approving: the Producer wants another round', WANTS_MORE],
];
