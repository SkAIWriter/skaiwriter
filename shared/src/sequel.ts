import { z } from 'zod';

/*
 * Starting a sequel (spec §10.13): what the dialog shows, and the setup page of the new project,
 * where every old sauce fact is judged against the previous book before it is let in.
 */

/** What a fact turned out to be when it was judged against the previous book. */
export const FACT_GROUPS = ['book', 'background', 'guidance', 'plan', 'cut', 'contradicted', 'unclear'] as const;
export type FactGroup = (typeof FACT_GROUPS)[number];

/** What a sequel would take from this project, shown before the author starts one. */
export interface SequelPlan {
  suggestedName: string;
  version: number;
  /** The files that become the previous book, in order. */
  book: string[];
  /** Files excluded from publication: they come along as notes. */
  notes: string[];
  /** Files whose edits waiting to merge are included. */
  edited: string[];
  /** Requests waiting for a merge that are not text yet, so they are not part of the book. */
  requests: string[];
  /** A merge is open; what it proposes is not part of the book until it is accepted. */
  mergeOpen: boolean;
  permissions: string[];
}

export const StartSequelSchema = z.object({
  name: z.string().trim().min(1).max(120),
  permissions: z.array(z.string()).default([]),
  /** Typing kept only in the browser that the author chose to include. */
  unsaved: z.array(z.object({ path: z.string().min(1), content: z.string() })).default([]),
});
export type StartSequel = z.infer<typeof StartSequelSchema>;

export interface SequelFact {
  id: string;
  file: string;
  section: string;
  text: string;
  /** What old sauce said, when the wording changed; empty otherwise. */
  was: string;
  group: FactGroup;
  included: boolean;
  /** False when the book contradicts it: it can't be let in. */
  canInclude: boolean;
  chapter: string;
  quote: string;
  why: string;
}

export interface SequelQuestion {
  id: string;
  text: string;
  options: string[];
  /** The passages or the old fact the question is about. */
  about: string[];
  /** How it was settled, in words; null while it waits for the author. */
  answer: string | null;
  /** Settled by an instruction rather than by the author's own answer. */
  byRule: boolean;
}

/** What an instruction does, counted for the author before they apply it. */
export interface RuleEffect {
  leavesOut: number;
  bringsIn: number;
  rewords: number;
  adds: number;
  answers: number;
  /** Questions still open once it is applied. */
  stillOpen: number;
}

export interface SequelRule {
  id: string;
  text: string;
  /** What the agent took it to mean; empty until it is worked out. */
  understood: string;
  effect: RuleEffect | null;
}

export interface SequelView {
  /** The previous book's title. */
  of: string;
  stage: 'ready' | 'review' | 'ending';
  running: { jobId: string; step: string; done: number | null; total: number | null } | null;
  /** Why the last piece of work stopped, if it did. */
  problem: string | null;
  factsToCheck: number;
  rules: SequelRule[];
  /** An instruction worked out and waiting for the author to apply or discard. */
  proposal: (SequelRule & { examples: { leavesOut: string[]; bringsIn: string[]; rewords: string[]; adds: string[] } }) | null;
  questions: SequelQuestion[];
  counts: Record<FactGroup, { total: number; included: number }>;
  ending: string;
  /** Likely cost of the next piece of work. */
  estimate: { checkUsd: number; ruleUsd: number; endingUsd: number; exceedsCap: boolean };
}

export interface SequelFacts {
  total: number;
  facts: SequelFact[];
}

export const SequelActionSchema = z.discriminatedUnion('action', [
  /** Before the check: an instruction kept for it. During the review: work out what it does (costs a little). */
  z.object({ action: z.literal('instruct'), text: z.string().trim().min(1).max(4000) }),
  z.object({ action: z.literal('undo_rule'), id: z.string() }),
  z.object({ action: z.literal('apply_rule') }),
  z.object({ action: z.literal('discard_rule') }),
  z.object({ action: z.literal('check') }),
  /** `option` is the choice's place in the list; null means `words` is the answer. */
  z.object({ action: z.literal('answer'), id: z.string(), option: z.number().int().nonnegative().nullable(), words: z.string().max(4000).default('') }),
  z.object({ action: z.literal('reopen'), id: z.string() }),
  z.object({ action: z.literal('leave_rest_out') }),
  z.object({ action: z.literal('switch_fact'), id: z.string(), included: z.boolean() }),
  z.object({ action: z.literal('write_ending') }),
  z.object({ action: z.literal('back_to_review') }),
  z.object({ action: z.literal('finish'), ending: z.string().trim().min(1) }),
]);
export type SequelAction = z.infer<typeof SequelActionSchema>;
