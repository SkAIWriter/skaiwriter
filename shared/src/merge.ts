/**
 * The merge record (spec §10.4): the one description of a merge that passes between the
 * engine and the "Merge your changes" page. The engine writes it; the page shows it and sends
 * back an action. The page never works out the state or what is allowed, and the engine never
 * knows how anything is displayed.
 *
 * The five states are closed: they change only through the spec. Everything under them
 * (pause reasons, progress labels, report sections) is an open list, so the engine can add to
 * it without a page change. That is why those fields carry a plain sentence beside their code.
 */
import { z } from 'zod';
import type { EnsembleReport, FileChange, Intent } from './index.js';

/** Exactly one applies at a time. */
export const MERGE_STATES = ['not_merging', 'configuring', 'running', 'paused', 'approving'] as const;
export type MergeState = (typeof MERGE_STATES)[number];

/**
 * What the author can do to a merge. Cancel and abandon are one action: both discard the agents'
 * work and keep the intents. `take_result`: a merge stopped in a later round goes to approval with
 * the last round it finished. `continue`: a merge that a limit stopped while the Producer still
 * wanted another round gets one, with a bigger budget.
 */
export const MERGE_ACTIONS = ['start', 'pause', 'resume', 'take_result', 'continue', 'abandon', 'accept'] as const;
export type MergeActionId = (typeof MERGE_ACTIONS)[number];

/**
 * What the engine reports about a merge. `intents_changed`: the author changed, added to or
 * took from the intents a merge locked, so its work is put away and it starts again (spec §10.4).
 */
export const MERGE_EVENTS = ['paused', 'finished', 'saved', 'intents_changed'] as const;
export type MergeEvent = (typeof MERGE_EVENTS)[number];

/** What an action takes from the author, by name. The page shows a control for each it knows and sends the values back. */
export const MERGE_INPUTS = ['intents', 'parameters', 'guidance', 'review'] as const;
export type MergeInput = (typeof MERGE_INPUTS)[number];

export interface MergeAction {
  id: MergeActionId;
  inputs: MergeInput[];
  /** It loses the agents' work, so the page asks first. */
  asksFirst: boolean;
  /** It may call models, so the page shows the likely cost (`MergeEstimate`) and waits for a click. */
  costs: boolean;
}

/** Who has to act before a paused merge can go on. */
export const PAUSE_OWNERS = ['author', 'outside'] as const;
export type PauseOwner = (typeof PAUSE_OWNERS)[number];

/**
 * The pause reasons the engine starts with. The list is open: `MergePause.code` is a string,
 * and a code the page has no words for is shown with the engine's own sentence.
 */
export const PAUSE_REASONS = ['author_paused', 'service', 'connection', 'budget', 'missing_fields', 'producer_decision', 'failed'] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

export const MergePauseSchema = z.object({
  code: z.string(),
  owner: z.enum(PAUSE_OWNERS),
  /** Why, in plain words, written by the engine. */
  text: z.string(),
  /** The facts behind it (the error, the step, the provider), for one click away. */
  detail: z.string(),
  at: z.string(),
});
export type MergePause = z.infer<typeof MergePauseSchema>;

/** How serious the recommendations left must be, at most, for the merge to stop and wait for approval. */
export const STOP_LEVELS = ['none', 'minor', 'moderate'] as const;
export type StopLevel = (typeof STOP_LEVELS)[number];

/** Everything a merge needs to run, chosen in Configuring (spec §10.4). A merge is always automatic; one round is a single pass. */
/**
 * full: every stage, from sauce to fact-check, round after round. The only kind with rounds, and
 * the only one where the Producer recommends anything. squash: one pass that makes the author's
 * direct edits and wording requests and proofreads; it changes nothing else, and what the
 * Proofreader noticed beyond a correction is a suggestion the author approves for a full merge.
 * as-is: the author's direct edits saved as the next version exactly as they are. No agent runs,
 * so it costs nothing, and only the intents in the record's `asIsIntentIds` can go in.
 */
export const MERGE_KINDS = ['full', 'squash', 'as-is'] as const;
export type MergeKind = (typeof MERGE_KINDS)[number];
/** Only a full merge goes round after round; the rounds, when to stop and what to do at the end are its settings alone. */
export function hasRounds(kind: MergeKind): boolean {
  return kind === 'full';
}
/** What a squash proofreads: every chapter, or only the chapters the merge changes. */
export const PROOFREAD_SCOPES = ['whole', 'touched'] as const;
export type ProofreadScope = (typeof PROOFREAD_SCOPES)[number];

export const MergeParametersSchema = z.object({
  /** Merges from before 2026-12-14 were all full. */
  kind: z.enum(MERGE_KINDS).default('full'),
  proofread: z.enum(PROOFREAD_SCOPES).default('whole'),
  maxRounds: z.number().int().min(1).max(10),
  /** Stop when the Producer's recommendations left are no worse than this. */
  stopAt: z.enum(STOP_LEVELS),
  /** For the whole merge, every round. It is checked at the end of each stage: the merge pauses once it is reached, and starts no round that would likely pass it. */
  budgetUsd: z.number().positive(),
  /** Stop when a round's recommendations are no better than the round before. */
  stopWhenStuck: z.boolean(),
  /** At the end: wait for approval, or accept when nothing is open (no questions, nothing sent to the author). */
  atEnd: z.enum(['wait', 'accept']),
});
export type MergeParameters = z.infer<typeof MergeParametersSchema>;

/** A note of guidance for one merge: the author's, from Configuring, or what the Producer brought in from the chat. */
export const MergeGuidanceSchema = z.object({
  at: z.string(),
  text: z.string(),
  /** Where it is kept in author/. */
  authorRef: z.string(),
  from: z.enum(['author', 'producer']),
});
export type MergeGuidance = z.infer<typeof MergeGuidanceSchema>;

/* What the author decides while reviewing a finished merge (spec §10.4). */

/** On one change (a `MergeChange.units` id). `reason` is the author's, and may be empty. `learned`: answered by the patterns they taught, not one by one. */
export const MergeVerdictSchema = z.object({ accept: z.boolean(), reason: z.string(), learned: z.boolean().optional() });
export type MergeVerdict = z.infer<typeof MergeVerdictSchema>;

/** On one open decision: do what is suggested, leave it as it is, or do what the author says in `text`. */
export const DECISION_CHOICES = ['suggested', 'leave', 'tell'] as const;
export const MergeAnswerSchema = z.object({ choice: z.enum(DECISION_CHOICES), text: z.string() });
export type MergeAnswer = z.infer<typeof MergeAnswerSchema>;

/** One exact replacement a change makes, e.g. two spaces for one. Either side can be empty: text only added, or only removed. */
export const ReplacePatternSchema = z.object({ before: z.string(), after: z.string() });
export type ReplacePattern = z.infer<typeof ReplacePatternSchema>;
/** The replacements the author taught this review to accept and to reject. None is in both. */
export const LearnedPatternsSchema = z.object({ accept: z.array(ReplacePatternSchema), reject: z.array(ReplacePatternSchema) });
export type LearnedPatterns = z.infer<typeof LearnedPatternsSchema>;

/** The review so far, by id. It is saved as the author goes, so they can leave and come back. */
export const MergeReviewSchema = z.object({
  changes: z.record(z.string(), MergeVerdictSchema).default({}),
  decisions: z.record(z.string(), MergeAnswerSchema).default({}),
  learned: LearnedPatternsSchema.optional(),
});
export type MergeReview = z.infer<typeof MergeReviewSchema>;

/** More of the review; null takes an entry back. `mergeId` is the review's own id, so an old page can't answer a newer result. */
export const MergeReviewPatchSchema = z.object({
  mergeId: z.string(),
  changes: z.record(z.string(), MergeVerdictSchema.nullable()).optional(),
  decisions: z.record(z.string(), MergeAnswerSchema.nullable()).optional(),
  /** Learn the patterns of the changes answered here, and answer every open change made only of learned ones. */
  learn: z.boolean().optional(),
  /** Take back one learned pattern, and the answers that rested on it. */
  forget: ReplacePatternSchema.optional(),
});
export type MergeReviewPatch = z.infer<typeof MergeReviewPatchSchema>;

/** A change the author rejected: the whole file, or only the passages listed. */
export const MergeExclusionSchema = z.object({
  path: z.string(),
  reason: z.string(),
  passages: z.array(z.object({ n: z.number().int(), reason: z.string() })).default([]),
});
export type MergeExclusion = z.infer<typeof MergeExclusionSchema>;

/**
 * The one merge a project has, while it exists (kept on the pending change-set). Its stages'
 * saved results live beside it in assistant/merge/; this is what the record is built from.
 */
export const MergeRunSchema = z.object({
  id: z.string(),
  startedAt: z.string(),
  /** The intents it locked when it started. */
  intentIds: z.array(z.string()),
  parameters: MergeParametersSchema,
  guidance: z.array(MergeGuidanceSchema).default([]),
  /** The round running or last run, from 1. */
  round: z.number().int(),
  /** The project's spend when the merge started; its cost and budget count from here. */
  startSpentUsd: z.number(),
  /** Time spent running before the run in progress, if any. */
  seconds: z.number().default(0),
  /** Set while it is paused. */
  pause: MergePauseSchema.optional(),
  /** The author asked to pause; it stops when the stage in progress ends. */
  pauseRequested: z.boolean().default(false),
  /** Each round's recommendations, to tell whether it is improving. */
  seen: z.array(z.object({ level: z.enum(['none', 'minor', 'moderate', 'major']), fixes: z.number().int(), repeated: z.number().int().default(0) })).default([]),
  /** Problems it met and got past, in plain words. */
  errors: z.array(z.string()).default([]),
  /** Why the rounds ended, in plain words, once they have. */
  ended: z.string().default(''),
  /** `accepting`: the author accepted and the last stage (planned pictures, then saving the version) is running or paused. */
  phase: z.enum(['merging', 'accepting']).default('merging'),
  /** Each round's trace, so the report can price the merge call by call. */
  traceIds: z.array(z.string()).default([]),
  /** Changes the author unticked at accept. They leave the proposal only when the version is saved, so an accept that is abandoned leaves nothing behind. */
  excluded: z.array(MergeExclusionSchema).default([]),
  /** What the author has decided so far while reviewing the result. */
  review: MergeReviewSchema.default({ changes: {}, decisions: {} }),
  /** Where the author's exclusions are kept in author/. */
  excludedRef: z.string().default(''),
});
export type MergeRun = z.infer<typeof MergeRunSchema>;

export interface MergeProgress {
  /** What the merge is doing now, in plain words, written by the engine. */
  label: string;
  /** Where that is among the stages of this round, from 1. */
  stage: number;
  stages: number;
  round: number;
  rounds: number;
  spentUsd: number;
  /** The author asked to pause; the merge stops when the stage in progress ends. */
  pausing: boolean;
}

export interface MergeSummary {
  rounds: number;
  costUsd: number;
  seconds: number;
  /** Why the rounds ended, in plain words. */
  ended: string;
  /** Problems the merge met and got past, in plain words. */
  errors: string[];
  changes: { chapters: number; sauceFiles: number; pictures: number };
  /** Choices the Producer made under the author's delegations. */
  decisions: number;
  /** What making the planned pictures on accept should cost. */
  picturesUsd: number;
}

/** One section of the notes under the summary. `kind` is open; the page renders any kind as a title, a gist and its items. */
export interface ReportSection {
  kind: string;
  title: string;
  /** One line, so the author can decide whether to open the section. */
  gist: string;
  /** Something here waits on the author. */
  needsAuthor: boolean;
  items: { title: string; text: string; link?: string }[];
}

/** One proposed file change, for the author to read and tick at accept. Its text is fetched when opened. */
export interface MergeChange {
  /** Logical path, e.g. draft/chapter-03.md; the id sent back to exclude it. */
  path: string;
  kind: 'sauce' | 'draft';
  /** The file's name as the author knows it. */
  name: string;
  status: 'new' | 'changed' | 'removed';
  /** Short notes in plain words, e.g. "composed from 4 drafts". */
  notes: string[];
  /** The intents it serves, by summary. */
  serves: string[];
  /** What the author accepts or rejects in it, as ids in reading order: each passage of a changed chapter, or the whole file. */
  units: string[];
}

/** One thing the agents left open, from whichever agent raised it. What the author decides becomes an intent for the next merge. */
export interface MergeDecision {
  id: string;
  /** Who raised it, e.g. "Producer" or "continuity". */
  from: string;
  text: string;
  /** What doing as suggested means, in plain words; empty when nobody suggested anything. */
  suggestion: string;
}

/** The review of a finished merge: what is open, what the author has said, and what accepting will do. */
export interface MergeReviewState {
  mergeId: string;
  decisions: MergeDecision[];
  answers: MergeReview;
  /** What accepting now would save and hand on, in plain words, written by the engine. */
  outcome: string[];
}

export interface MergeRecord {
  state: MergeState;
  latestVersion: number;
  /** Intents not yet in a merge (all active ones when none exists), and those the merge locked. */
  waitingIntentIds: string[];
  includedIntentIds: string[];
  /** Waiting intents an as-is merge can save: the author's own edits. The rest need an agent, so they wait. */
  asIsIntentIds: string[];
  /** Every intent of the change-set, the ones set aside included. */
  intents: Intent[];
  /** The merge's parameters, or, when none exists, the ones to start from. */
  parameters: MergeParameters;
  /** The author's guidance for this merge and what the Producer brought in, in order. */
  guidance: { from: 'author' | 'producer'; text: string }[];
  /** Paused only. */
  reason: MergePause | null;
  /** Running only. */
  progress: MergeProgress | null;
  /** What the author may do now, most useful first. The page offers only these. */
  actions: MergeAction[];
  /** Approving only. */
  summary: MergeSummary | null;
  /** The Producer's account of the merge, in Markdown (Approving). */
  account: string;
  changes: MergeChange[];
  /** Approving only. */
  review: MergeReviewState | null;
  report: ReportSection[];
  /** A note about the last merge, e.g. that it was cancelled and its work put away. */
  notice: string;
  /** The merge needs the author: a pause the author owns, or approval. */
  needsAuthor: boolean;
}

/** What the page sends back: an action and the inputs it takes. */
export const MergeActionRequestSchema = z.object({
  action: z.enum(MERGE_ACTIONS),
  intentIds: z.array(z.string()).optional(),
  parameters: MergeParametersSchema.optional(),
  guidance: z.string().optional(),
});
export type MergeActionRequest = z.infer<typeof MergeActionRequestSchema>;

/** A run of a file's text: the same before and after, or a change numbered `n` in reading order. */
export type MergePassage = { kind: 'same'; text: string } | { kind: 'change'; n: number; before: string; after: string };

/** One proposed change, opened to read: its text before and after, passage by passage, and how it was composed if it was. */
export interface MergeChangeText {
  change: FileChange;
  passages: MergePassage[];
  /** Each unit's exact replacements, which the author can teach the review. Empty for a new or removed file. */
  patterns: Record<string, ReplacePattern[]>;
  ensemble: EnsembleReport | null;
}

/** What an action will likely cost, shown before the click. */
export interface MergeEstimate {
  /** Likely cost of what the action starts (one round of a merge; the planned pictures at accept). */
  likelyUsd: number;
  /** The most one round could cost (a new chapter several ways, every revision, no cache). */
  mostUsd: number;
  /** A budget for the whole merge at these parameters, for the author to accept or change. */
  suggestedBudgetUsd: number;
  /** Spend so far plus the most would pass the project's cap. */
  exceedsCap: boolean;
  calls: number;
}

/** A version's name as the author sees it: v0003. */
export function versionName(n: number): string {
  return `v${String(n).padStart(4, '0')}`;
}
