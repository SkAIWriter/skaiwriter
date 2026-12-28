import { z } from 'zod';
import { FIX_LEVELS, missingRequiredFields, SETTLED_BY, type ChangeSet, type FileChange, type Finding, type Intent, type MergeRun, type ProjectMeta } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { VERSION_DRAFT, versionDir } from '../projects/folders';
import { normalizePath } from '../storage/types';
import { FILE_WRITE_FIELDS } from './fileWrites';
import { ChangeSetError, coveredIntentIds, DRAFT_PREFIX, SAUCE_PREFIX } from './service';

/**
 * What a merge's agents are asked and must answer: the output schemas (strict mode, so no
 * optional fields) and the parts of their briefs, shared by the merge stages (merge.ts).
 */

/* ------------------------------------------------------------------ */
/* Agent output schemas (no optional fields: strict mode needs them all) */
/* ------------------------------------------------------------------ */

export const QuestionOut = z.object({ text: z.string(), intentIds: z.array(z.string()) });

export const SauceWriteOut = z.object({
  path: z.string().describe('Path relative to assistant/sauce/, e.g. characters/jane.md'),
  ...FILE_WRITE_FIELDS,
  intentIds: z.array(z.string()),
});

/** Sauce files changed at once after the plan, from a pool; they share the cached material. */
export const SAUCE_EDITS_AT_ONCE = 6;

/** How to write a sauce file's brief in the plan. */
export const SAUCE_BRIEF_RULE =
  "Each sauce file is then changed from your brief by a separate call with its own room to think. It sees the material (with every intent, the guidance and the authorizations), the whole plan and any chapters you name, but not your reasoning. So your brief carries your decisions, not the finished wording: what must change in this file, how you settled any conflict between intents or with other files, and what it must agree with in the other briefs. That call works out each fact, its tags and its wording. Name the chapters whose exact words a change must follow.";

/** The sauce plan's brief: the chapters are their own call, made once sauce is updated. */
export const CHAPTERS_LATER = 'Plan sauce only. The chapters are planned afterwards, in a separate call that sees the updated sauce and your plan.';

/** One sauce file the update changes, planned first and edited in its own short call. */
export const SauceChangeOut = z.object({
  path: z.string().describe('Path relative to assistant/sauce/, e.g. characters/jane.md'),
  change: z.enum(['edit', 'new', 'delete']),
  brief: z
    .string()
    .describe('Your decisions for this file: what must change in it and why, which intents it carries, how you settled any conflict, and what it must agree with in the other files. The call that changes the file works out each fact, its tags and its wording. For a new file, what it must hold.'),
  chapters: z.array(z.string()).describe('Draft files whose exact words this change must follow (names, numbers, quotes). Empty when the brief is enough.'),
  intentIds: z.array(z.string()),
});

/**
 * The sauce update's plan: the decisions, file by file; each file is then changed in its own
 * call, which works out the detail. One call that also wrote every file thought for 10+ minutes
 * and stalled on 2026-12-05. On 2026-12-13 a plan that also spelled out every fact's wording
 * and the chapter plan (Project N, 37 intents) ran out of its 128K output tokens, ~112K of them
 * thinking, before the chapter plan; so the plan carries decisions and the chapters are planned
 * in their own call (ChapterPlanOut), each call with its full room to think.
 */
export const SauceUpdateOut = z.object({
  sauceChanges: z.array(SauceChangeOut).describe('Every sauce file that must change, and no file that does not, with your decisions for each'),
  questions: z.array(QuestionOut),
  keptConflicts: z.array(z.string()).describe('Kept-exact items the intents would require changing. Leave them; the author decides. Empty if none.'),
  pictures: z
    .object({
      plan: z.boolean().describe('True when an intent or comment asks for pictures to be planned, added, moved or changed, or the target format calls for pictures and the draft after this change-set will have parts with none where they belong'),
      brief: z.string().describe('When plan is true: what the pictures should do, from the intents and the format (how many, how often, what matters most). Empty otherwise.'),
    })
    .describe('Pictures in the draft; the Producer plans them after the writing.'),
  notes: z.string(),
});

export const ChapterPlanItemOut = z.object({
  path: z.string().describe('Draft file, e.g. chapter-03.md'),
  change: z.enum(['new', 'rewrite', 'edit']).describe('new: a chapter that does not exist yet; rewrite: most of an existing chapter changes; edit: a targeted change'),
  brief: z.string().describe('What this chapter must do: purpose, beats, what it sets up or follows from. The writers write the prose.'),
  intentIds: z.array(z.string()),
});

/** The chapter plan, made in its own call once sauce is updated. */
export const ChapterPlanOut = z.object({
  chapterPlan: z.array(ChapterPlanItemOut).describe('Every draft file this change-set should create or change, and how much'),
  questions: z.array(QuestionOut),
  keptConflicts: z.array(z.string()).describe('Kept-exact items the intents would require changing. Leave them; the author decides. Empty if none.'),
  notes: z.string(),
});

/** After drafting: what the final draft introduced that sauce must now record. */
export const CatchupWriteOut = z.object({
  path: z.string().describe('Path relative to assistant/sauce/'),
  ...FILE_WRITE_FIELDS,
});

/** One sauce file's change, from its own call. */
export const SauceEditOut = z.object({ files: z.array(SauceWriteOut) });

export const SauceCatchupOut = z.object({
  files: z.array(CatchupWriteOut),
  notes: z.string(),
});

export const DraftWriteOut = z.object({
  path: z.string().describe('Path relative to the draft folder, e.g. chapter-03.md'),
  ...FILE_WRITE_FIELDS,
  intentIds: z.array(z.string()),
  rewritesVerbatim: z.array(z.string()).describe('Verbatim author text this change rewrites'),
});

export const DraftOut = z.object({
  files: z.array(DraftWriteOut),
  rebuttals: z
    .array(z.object({ index: z.number().int(), argument: z.string() }))
    .describe('Findings, by index, that you believe are not real problems, with your argument. Empty when you accept them all.'),
  keptConflicts: z.array(z.string()).describe('Kept-exact items the intents would require you to change; you left them unchanged. Empty if none.'),
  // Circle Pond v0009 (2026-12-07): the Drafter asked in its notes whether a line should change, and
  // left it, rightly; with nowhere else to put it the question never reached the author.
  questions: z
    .array(QuestionOut)
    .describe('Story or composition choices only the author can make, which you left as they were: one plain question each, with the options you see. Not for obvious faults (spelling, grammar, a wrong fact, an inconsistency with a clear fix): fix those. Empty when there are none.'),
  notes: z.string(),
});

/**
 * A squash merge's one editing call: the author's chat instructions as targeted edits. Rules
 * that run through the whole book go to the proofread, which reads every chapter, instead of
 * one reply rewriting them all; lasting ones are also recorded in sauce style.md. Anything that
 * changes the story waits for a full merge.
 */
export const SquashEditOut = z.object({
  files: z.array(DraftWriteOut).describe('Exact-passage edits for instructions about particular passages. Empty when every instruction is a book-wide rule or handed back.'),
  styleRules: z
    .array(z.string())
    .describe("Instructions that apply across the whole book (for example 'curly quotation marks throughout', 'chapter numbers in roman numerals'), one plain rule each: the proofread applies them to every chapter it reads. Empty if none."),
  styleWrites: z
    .array(SauceWriteOut)
    .describe("Changes to sauce style.md recording a lasting style rule the author gave, so later merges follow it too, tagged as the author's. Only style.md. Empty when no rule is lasting."),
  handBack: z
    .array(z.object({ intentId: z.string(), why: z.string() }))
    .describe('Intents that change the story or sauce (a fact, a name, an event, a character, the plot) rather than the wording. Not done here: they wait for a full merge. One plain sentence each on why.'),
  keptConflicts: z.array(z.string()).describe('Kept-exact items an instruction would require changing; you left them. Empty if none.'),
  questions: z.array(QuestionOut).describe('Choices only the author can make, with the options you see. Empty when there are none.'),
  notes: z.string(),
});

/** The style file a squash may change: the one sauce file about wording. */
export const STYLE_FILE = 'style.md';

/** Chapters proofread at once in a squash; they share the cached material. */
export const PROOFREADS_AT_ONCE = 6;

/** One chapter's proofread in a squash merge. */
export const ProofreadOut = z.object({
  files: z.array(DraftWriteOut).describe('Exact-passage edits fixing what is plainly wrong in this chapter. Empty when nothing is.'),
  suggestions: z
    .array(
      z.object({
        text: z.string().describe('What you noticed, in one or two plain sentences, quoting the passage'),
        suggestion: z.string().describe('What you would do about it, as an instruction that could be carried out as it stands. Empty when you have no view.'),
      }),
    )
    .describe(
      'What you noticed but did not change, because it goes beyond a correction; the author approves each one for a full merge. Only: a slip you could not tell from a choice; a contradiction inside the chapter; or a change this merge made (compare the committed text with the current one) that alters a fact, a name, a number, an event or what a character knows, which sauce should follow. Never an idea for improving the writing or the story. Usually empty.',
    ),
  notes: z.string().describe('What you corrected, in one plain sentence for the author. Empty when nothing.'),
});

/** The author reviews every merge; a long list of questions is a chore, so the run decides what it can. */
export const MAX_QUESTIONS = 5;

/** One open finding, and what became of it in the Producer's write-up. */
export const OpenFindingOut = z.object({
  finding: z.number().int().describe('Its number in the list of findings'),
  settledBy: z.enum(['none', ...SETTLED_BY]).describe('question, fix or decision when an entry there covers it, so the author is not asked twice; none when nothing does, and the author decides'),
  suggestion: z.string().describe('When none: what you suggest doing about it, as an instruction that could be carried out as it stands. Empty when you have no view.'),
});

/**
 * The open findings with what the Producer made of them. Only a claim it can back counts: one
 * "settled" by a list that is empty stays open, as does one it left out, so none is lost.
 */
export function withOpenFindings(findings: Finding[], out: Pick<z.infer<typeof SummaryOut>, 'openFindings' | 'questions' | 'proposedFixes' | 'decisions'>): Finding[] {
  const backed = { question: out.questions.length > 0, fix: out.proposedFixes.length > 0, decision: out.decisions.length > 0 };
  const byNumber = new Map(out.openFindings.map((o) => [o.finding, o]));
  return findings.map((f, i) => {
    const o = byNumber.get(i + 1);
    if (!o) return f;
    return o.settledBy !== 'none' && backed[o.settledBy] ? { ...f, settledBy: o.settledBy } : { ...f, ...(o.suggestion.trim() ? { suggestion: o.suggestion.trim() } : {}) };
  });
}

export const SummaryOut = z.object({
  summary: z.string().describe('What changed and why, for the author, in a few short paragraphs. Only what the files now do: anything still open goes in questions, proposedFixes or openFindings, which the author sees as decisions to make.'),
  decisions: z
    .array(z.string())
    .describe('Choices this run made itself, already reflected in the proposed files, because the author delegated them or already said enough to decide. One line each, stating the choice, so the author can reverse it at review.'),
  proposedFixes: z
    .array(z.string())
    .describe('Fixes you recommend that the proposed files do NOT yet contain, such as a checker finding with a clear fix that no writer applied. One line each, stating the change. The author can have them applied before accepting. Empty when the files already reflect everything.'),
  fixesLevel: z
    .enum(FIX_LEVELS)
    .describe('How much proposedFixes matter, judged by the worst of them: none (the list is empty); minor (wording or small consistency, fine to commit without); moderate (noticeable, but nothing is wrong without it); major (without it the draft is wrong, contradicts sauce or misses what the author asked).'),
  repeated: z
    .number()
    .int()
    .describe('How many of proposedFixes ask again for a fix this round was asked to make (listed under "Fixes this round was asked to make"): not made, or not made right. 0 when none repeat or the round was asked for none.'),
  questions: z
    .array(QuestionOut.extend({ suggestion: z.string().describe('What you would do, as an instruction that could be carried out as it stands. Empty when you have no view.') }))
    .describe(`Only decisions the author must make: not covered by standing authorizations or anything the author said, and costly to get wrong. At most ${MAX_QUESTIONS}, most important first.`),
  openFindings: z.array(OpenFindingOut).describe('One entry for every finding marked open in the list'),
  consult: z.string().describe('A question for your creative partner before you decide, or empty (as it usually is)'),
});


/* ------------------------------------------------------------------ */
/* Briefs                                                              */
/* ------------------------------------------------------------------ */

export function renderFields(meta: ProjectMeta): string {
  const lines = Object.entries(meta.fields).map(([k, v]) => `- ${k}: ${v}`);
  const missing = missingRequiredFields(meta).map((f) => `- ${f.label} (${f.key}): MISSING`);
  return `## Project fields\n\n${[...lines, ...missing].join('\n') || '(none yet)'}`;
}

export async function renderIntents(store: ProjectStore, intents: Intent[]): Promise<string> {
  const parts: string[] = [];
  for (const i of intents) {
    let block = `### Intent ${i.id} (${i.source})\n\nSummary: ${i.summary}\n\n${i.detail}`;
    if (i.anchor) block += `\n\nWhere: ${i.anchor.path} as of v${i.anchor.version}, in the passage that begins: "${i.anchor.excerpt}"`;
    if (i.verbatim.length) block += `\n\nVerbatim text from the author:\n${i.verbatim.map((v) => `> ${v}`).join('\n')}`;
    if (i.source === 'canvas' || i.source === 'upload') {
      const content = await store.readOptional(i.authorRef);
      block += `\n\nThe author's ${i.source === 'canvas' ? `edited version of ${i.path ?? 'a file'}` : 'uploaded text'}:\n\n\`\`\`\n${content ?? '(missing)'}\n\`\`\``;
    }
    // Long texts the author pasted in chat, which the intent works from: in full, as an upload's.
    for (const ref of i.material) {
      const content = await store.readOptional(ref);
      block += `\n\nA text the author pasted in chat (${ref}):\n\n\`\`\`\n${content ?? '(missing)'}\n\`\`\``;
    }
    parts.push(block);
  }
  return `## Intents in this change-set\n\n${parts.join('\n\n')}`;
}

/**
 * The files a rework starts from: the reviewed proposal's, when every intent it covered is still
 * active. If the author dropped one, its material must go, so the run starts fresh instead.
 */
export function reworkBase(cs: ChangeSet): FileChange[] {
  if (!cs.proposal) return [];
  const active = new Set(cs.intents.filter((i) => !i.dropped).map((i) => i.id));
  return [...coveredIntentIds(cs)].every((id) => active.has(id)) ? cs.proposal.fileChanges : [];
}

/**
 * A rework starts from the proposal the author reviewed, not from scratch: its files are in the
 * brief, and the run changes only what the comments ask. Without this, "fix one line" re-drafted
 * a new chapter from nothing, and the author could get a different story back.
 */
export function renderReview(cs: ChangeSet): string {
  if (!cs.comments.length && !cs.proposal) return '';
  const lines: string[] = ['## Earlier review'];
  if (cs.proposal) lines.push(`The previous proposal was summarized as:\n\n${cs.proposal.summary}`);
  // What the author said and what the Producer recommended are told apart: only the first is the author's word.
  const authors = cs.comments.filter((c) => c.from !== 'fixes');
  const fixes = cs.comments.filter((c) => c.from === 'fixes');
  if (authors.length) lines.push(`The author commented:\n${authors.map((c) => `- ${c.text}`).join('\n')}`);
  if (fixes.length) lines.push(`The Producer recommended these fixes to the previous proposal. They are the Producer's, not the author's words; where one conflicts with what the author said, the author wins.\n\n${fixes.map((c) => c.text).join('\n\n')}`);
  const files = cs.proposal?.fileChanges ?? [];
  if (files.length) {
    // Their text is in the material as the current sauce and draft, once (see `seeded` in runRound).
    lines.push(
      [
        "### The previous proposal's files",
        `The author has read the previous proposal. Its version of each file below is in the material, in place of v${cs.baseVersion}'s. Start from them: keep everything the comments do not ask to change, word for word. Plan each draft file listed here as an "edit", never "new" or "rewrite", unless a comment asks for a rewrite. Every file carries over into the new proposal as it is, so return only the files the comments change; never return one only to repeat it.`,
        files.map((c) => `- ${c.kind} file ${c.path.slice(c.kind === 'draft' ? DRAFT_PREFIX.length : SAUCE_PREFIX.length)}${c.before === null ? ' (new)' : c.after === '' ? ' (deleted)' : ''}`).join('\n'),
      ].join('\n\n'),
    );
  }
  const rejected = cs.rejected.filter((r) => !r.heldBack);
  if (rejected.length) {
    lines.push(
      [
        '### Changes the author rejected',
        'These were taken out of the proposal, so the files above do not include them. Never propose them again: redo each one to meet the reason given, or, where there is none, leave the file as it was.',
        ...rejected.map((r) => `#### ${r.change.kind} file ${r.change.path.slice(r.change.kind === 'draft' ? DRAFT_PREFIX.length : SAUCE_PREFIX.length)}\n\nReason: ${r.reason || '(none given)'}\n\nThe rejected text:\n\n\`\`\`\n${r.change.after}\n\`\`\``),
      ].join('\n\n'),
    );
  }
  lines.push('Rework the change-set to address these comments.');
  return lines.join('\n\n');
}

/** Prefixes an agent may copy from a brief in front of a draft or sauce path; the path is relative to its folder. */
export const FOLDER_PREFIX = { draft: /^(output\/v\d+\/)?(draft\/)+/, sauce: /^(assistant\/)?(sauce\/)+/ } as const;

export function cleanPath(p: string, folder: keyof typeof FOLDER_PREFIX): string {
  const n = normalizePath(p).replace(FOLDER_PREFIX[folder], '');
  if (!n || !/\.(md|txt)$/i.test(n)) throw new ChangeSetError(`Agent proposed an unusable file name: "${p}"`);
  return n;
}

/** The author's guidance for this merge, and what the Producer brought in from the chat while it was paused (spec §10.4). */
export function renderGuidance(merge: MergeRun | undefined): string {
  const notes = merge?.guidance ?? [];
  if (!notes.length) return '';
  return `## Guidance for this merge\n\nThe author's own words for this merge, and answers the Producer brought from the chat. They come before your own judgement.\n\n${notes.map((g) => `- ${g.from === 'author' ? 'The author' : 'From the chat, via the Producer'}: ${g.text}`).join('\n')}`;
}

/**
 * True when every intent the merge takes only places, moves or swaps pictures, on the current
 * version, and no comment asks for more. Such a merge calls no model: the author's edited
 * files are the proposal. An edit made on an older version goes the usual way, because
 * taking it as written would undo what changed since.
 */
export function picturesOnly(intents: Intent[], cs: ChangeSet, latest: number): boolean {
  const current = `${versionDir(latest)}/${VERSION_DRAFT}/`;
  return intents.length > 0 && !cs.comments.length && intents.every((i) => i.imagesOnly && (i.source !== 'canvas' || i.path?.startsWith(current)));
}
