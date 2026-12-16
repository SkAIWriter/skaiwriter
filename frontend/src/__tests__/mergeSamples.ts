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
    { id: 'accept', inputs: ['excluded_changes'], asksFirst: false, costs: true },
    { id: 'merge_again', inputs: ['comments', 'recommendations', 'parameters', 'guidance'], asksFirst: false, costs: true },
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
    recommendations: 1,
    questions: 1,
    picturesUsd: 0,
  },
  account: 'Jane is now **62**; chapter 1 shows her memory of the war.',
  changes: [
    { path: 'draft/chapter-01.md', kind: 'draft', name: 'chapter-01.md', status: 'changed', notes: ['composed from 4 drafts'], serves: ['Make Jane ten years older'] },
    { path: 'sauce/characters/jane.md', kind: 'sauce', name: 'characters/jane.md', status: 'new', notes: [], serves: ['Make Jane ten years older'] },
  ],
  report: [
    { kind: 'questions', title: 'Questions for you', gist: 'The Producer needs your call on 1 thing.', needsAuthor: true, items: [{ title: 'Question 1', text: 'Which beach?' }] },
    { kind: 'recommendations', title: 'What the Producer still recommends', gist: '1 change not yet in the files, minor at worst.', needsAuthor: false, items: [{ title: 'Recommendation 1', text: 'Say it was the BBC.' }] },
    // A kind the page has never seen renders like any other.
    { kind: 'sensitivity_read', title: 'A sensitivity read', gist: 'Nothing to change.', needsAuthor: false, items: [{ title: 'Reader', text: 'All fine.', link: 'https://example.com/guide' }] },
  ],
};

/** Every sample, by name, for tests that run over all of them. */
export const ALL_SAMPLES: [string, MergeRecord][] = [
  ['not merging', NOT_MERGING],
  ['configuring', CONFIGURING],
  ['running', RUNNING],
  ...Object.entries(PAUSED).map(([code, r]): [string, MergeRecord] => [`paused: ${code}`, r]),
  ['approving', APPROVING],
];
