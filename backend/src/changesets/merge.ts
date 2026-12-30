import { z } from 'zod';
import {
  EnsembleReportSchema,
  FileChangeSchema,
  FindingSchema,
  imagesIn,
  missingRequiredFields,
  PlannedImageSchema,
  QuestionSchema,
  WebSourceSchema,
  type ChangeSet,
  type EnsembleReport,
  type FileChange,
  type Finding,
  type Intent,
  type MergePause,
  type MergeRun,
  type Proposal,
} from '@skai/shared';
import { runAgent, stopsTheRun } from '../agents/runner';
import { MergePauseSignal, needsOutsideFix } from './mergePause';
import { createLogger } from '../logger';
import type { ProjectStore } from '../projects/projectStore';
import { MERGE_WORK, RUNS_DIR, SAUCE_DIR, VERSION_DRAFT, versionDir } from '../projects/folders';
import { readAuthorizations, readDraft, readSauce, renderFiles, sortPaths, type FileMap } from '../projects/content';
import { joinPath } from '../storage/types';
import { newTraceId } from '../trace/tracer';
import { lintSauce, uncitedRealFacts } from '../sauce/provenance';
import { loadAuthorCorpus } from '../sauce/authorVoice';
import { overlapPercent } from '../sauce/overlap';
import { activeCritics, reviewCycle, type CritiqueContext } from './critique';
import { authorSauceEdits } from './asIs';
import { draftEnsemble } from './ensemble';
import { mergeMaterial } from './material';
import { listKept, renderKept } from '../projects/keepExact';
import { factCheck, isVerdict } from './factCheck';
import { ChangeSetError, DRAFT_PREFIX, SAUCE_PREFIX } from './service';
import { currentJob } from '../projects/jobs';
import { proposalImages } from '../projects/pictures';
import { planPictures } from './picturePlan';
import { perImageUsd } from '../producer/images';
import { imageModels } from '../providers/image';
import { mapLimit } from '../concurrency';
import { chapterSummaries, renderDraftIndex } from './summaries';
import { isPreviousChapter, keepPreviousFacts, previousChapters, previousMaterial } from './previousBook';
import { applyWrites, renderFailures, WRITE_RULE, type EditFailure, type FileWrite } from './fileWrites';
import {
  CatchupWriteOut,
  cleanPath,
  DraftOut,
  DraftWriteOut,
  MAX_QUESTIONS,
  picturesOnly,
  renderFields,
  renderGuidance,
  renderIntents,
  renderReview,
  reworkBase,
  SAUCE_BRIEF_RULE,
  SAUCE_EDITS_AT_ONCE,
  PROOFREADS_AT_ONCE,
  ProofreadOut,
  SquashEditOut,
  STYLE_FILE,
  CHAPTERS_LATER,
  ChapterPlanOut,
  SauceCatchupOut,
  SauceEditOut,
  SauceUpdateOut,
  SauceWriteOut,
  SummaryOut,
  withOpenFindings,
} from './mergeBriefs';
import { isOpen } from './review';

const log = createLogger('MergeRun');

/**
 * One round of a merge (spec §10.4), as stages with saved results. Each stage starts from what
 * the stages before it saved (assistant/changesets/merge-work.json) and saves what it made, and
 * each model call inside one is saved as it finishes. So a merge that pauses, fails or is
 * stopped by a restart resumes where it was and never pays again for finished work. A stage
 * works on a copy of the round's state and commits it only when it finishes, so a stage cut
 * off halfway is simply run again from the saved calls.
 */
export const STAGES = [
  { id: 'plan', label: 'Continuity is planning the sauce changes' },
  { id: 'sauce', label: 'Continuity is changing the sauce' },
  { id: 'gate', label: 'Checking the project fields prose needs' },
  { id: 'draft', label: 'Writing the chapters' },
  { id: 'review', label: 'The checkers are reviewing the draft' },
  { id: 'catchup', label: 'Continuity is adding what the draft introduced to sauce' },
  { id: 'pictures', label: 'The Producer is planning the pictures' },
  { id: 'factcheck', label: 'Checking real-world claims against the web' },
  { id: 'summary', label: 'The Producer is writing up the run' },
] as const;
/**
 * A squash merge (`parameters.kind`): one pass of the author's edits and chat instructions, then a
 * proofread. No sauce plan, candidates, checkers, catch-up or fact-check, and no Producer: until
 * 2026-12-28 its write-up recommended changes for another round, which no squash stage made.
 */
export const SQUASH_STAGES = [
  { id: 'edit', label: 'Making your edits and instructions' },
  { id: 'proofread', label: 'The Proofreader is reading the chapters' },
  { id: 'summary', label: 'Writing up the changes' },
] as const;
export type StageId = (typeof STAGES)[number]['id'] | (typeof SQUASH_STAGES)[number]['id'];

/** What the round needs from whoever runs it: the merge, and a check between stages (pause requests, budget). */
export interface RoundControl {
  cs: ChangeSet & { merge: MergeRun };
  /** Called after each stage is saved; throws `MergePauseSignal` to stop there. `onlyWriteUpLeft`: every stage but the Producer's write-up is done. */
  between: (at: { onlyWriteUpLeft: boolean }) => Promise<void>;
}

/* ------------------------------------------------------------------ */
/* The round's saved state                                             */
/* ------------------------------------------------------------------ */

const FileMapSchema = z.record(z.string(), z.string());

/** What the stages build, committed at the end of each stage. */
const RoundStateSchema = z.object({
  sauceAfter: FileMapSchema,
  /** Sauce as the sauce stage left it: the shared material of every later call. */
  sauceForMaterial: FileMapSchema,
  sauceIntents: z.record(z.string(), z.array(z.string())),
  writers: z.record(z.string(), z.array(z.string())),
  draftAfter: FileMapSchema,
  draftMeta: z.record(z.string(), z.object({ intentIds: z.array(z.string()), rewritesVerbatim: z.array(z.string()) })),
  ensembles: z.array(EnsembleReportSchema),
  composedNow: z.array(z.string()),
  sauceFromDraft: z.array(z.string()),
  changedPaths: z.array(z.string()),
  findings: z.array(FindingSchema),
  editFindings: z.array(FindingSchema),
  provenanceFindings: z.array(FindingSchema),
  factFindings: z.array(FindingSchema),
  questions: z.array(QuestionSchema),
  keptConflicts: z.array(z.string()),
  planned: z.object({ changed: z.array(z.string()), planned: z.array(PlannedImageSchema), notes: z.string() }).nullable(),
  webSources: z.array(WebSourceSchema),
  /** Squash: rules the author gave for the whole book, applied by the proofread. */
  styleRules: z.array(z.string()).default([]),
  /** Squash: intents handed back for a full merge, and why. */
  deferred: z.array(z.object({ intentId: z.string(), why: z.string() })).default([]),
});
type RoundState = z.infer<typeof RoundStateSchema>;

const WorkSchema = z.object({
  mergeId: z.string(),
  round: z.number().int(),
  runPath: z.string(),
  traceId: z.string(),
  baseVersion: z.number().int(),
  /** The reviewed proposal's files this round starts from (a later round). */
  previous: z.array(FileChangeSchema),
  done: z.array(z.string()),
  /** Saved model calls by key, so a stage run again pays only for what didn't finish. */
  calls: z.record(z.string(), z.unknown()),
  state: RoundStateSchema,
});
type Work = z.infer<typeof WorkSchema>;

/** A saved `runAgent` result. */
const runOf = <T extends z.ZodType>(output: T) => z.object({ output, model: z.string() });

const SauceUpdateRun = runOf(SauceUpdateOut);
const ChapterPlanRun = runOf(ChapterPlanOut);
type SauceUpdate = z.infer<typeof SauceUpdateOut>;

/** One planned sauce file's own call: its writes, or why it failed. */
const SauceEditRun = z.union([z.object({ writes: z.array(SauceWriteOut), model: z.string() }), z.object({ failed: z.string() })]);
const DraftRun = runOf(DraftOut);
const SquashEditRun = runOf(SquashEditOut);
/** One chapter's proofread, or why it failed. */
const ProofreadRun = z.union([runOf(ProofreadOut), z.object({ failed: z.string() })]);
const EnsembleRun = z.object({ result: z.object({ content: z.string(), keptConflicts: z.array(z.string()), report: EnsembleReportSchema }).nullable() });
const SummaryRun = z.object({ output: SummaryOut, model: z.string(), consulted: z.object({ agent: z.string(), model: z.string(), question: z.string(), ideas: z.string() }).nullable() });

/** What the Producer makes of the plan's open questions, before any drafting (spec §10.4). */
const PlanCheckOut = z.object({
  pause: z.boolean().describe('True only when a question is a decision about continuity or a contradiction in the intents that no standing authorization, guidance or anything the author said settles, and getting it wrong would waste the drafting'),
  question: z.string().describe('When pause is true: the one question for the author, in plain words, with the options you see. Empty otherwise.'),
});
const PlanCheckRun = runOf(PlanCheckOut);

/* ------------------------------------------------------------------ */
/* Pictures only (spec §10.2)                                          */
/* ------------------------------------------------------------------ */

/** Findings for pictures the proposed draft shows without a picture to show, or that a writer dropped. */
async function pictureFindings(store: ProjectStore, intents: Intent[], before: FileMap, after: FileMap, missing: { id: string; caption: string }[]): Promise<Finding[]> {
  const kept = new Set(Object.values(after).flatMap((t) => imagesIn(t).map((i) => i.id)));
  const expected = new Map<string, string>();
  for (const text of Object.values(before)) for (const i of imagesIn(text)) expected.set(i.id, i.caption);
  for (const i of intents.filter((x) => x.source === 'canvas' && x.path?.includes(`/${VERSION_DRAFT}/`))) {
    for (const p of imagesIn((await store.readOptional(i.authorRef)) ?? '')) expected.set(p.id, p.caption);
  }
  // A picture the author removed in their own edit is meant to go.
  const removedByAuthor = new Set<string>();
  for (const i of intents.filter((x) => x.source === 'canvas' && x.path)) {
    const edited = new Set(imagesIn((await store.readOptional(i.authorRef)) ?? '').map((p) => p.id));
    const original = (await store.readOptional(i.path ?? '')) ?? '';
    for (const p of imagesIn(original)) if (!edited.has(p.id)) removedByAuthor.add(p.id);
  }
  const findings: Finding[] = [];
  for (const [id, caption] of expected) {
    if (kept.has(id) || removedByAuthor.has(id)) continue;
    findings.push({ agent: 'pictures', severity: 'issue', resolved: false, escalated: true, text: `The picture “${caption}” (images/${id}) is missing from the proposed draft. Put its line back where it belongs in the Edit view, or say in a comment where it should go. If it was meant to go, ignore this.` });
  }
  for (const m of missing) {
    findings.push({ agent: 'pictures', severity: 'issue', resolved: false, escalated: true, text: `The draft shows “${m.caption}” (images/${m.id}), but there is no picture for it yet. Make one from the picture button, or remove the line.` });
  }
  return findings;
}

/**
 * The author's canvas edits to the base version's draft, by file, in the order they were made:
 * the author's words are the new text of that file (spec §7.5). Edits made on an older version
 * are left to the writers, who see them in the intents, since applying them would undo later changes.
 */
async function authorDraftEdits(store: ProjectStore, intents: Intent[], baseVersion: number): Promise<Map<string, { text: string; intentIds: string[] }>> {
  const prefix = `${versionDir(baseVersion)}/${VERSION_DRAFT}/`;
  const edits = new Map<string, { text: string; intentIds: string[] }>();
  for (const i of intents.filter((x) => x.source === 'canvas' && x.path?.startsWith(prefix))) {
    const rel = (i.path ?? '').slice(prefix.length);
    const text = await store.readOptional(i.authorRef);
    if (text === null) throw new ChangeSetError(`The edit to ${rel} is missing from author/`);
    edits.set(rel, { text, intentIds: [...(edits.get(rel)?.intentIds ?? []), i.id] });
  }
  return edits;
}

/** The author's edited files are the proposal, exactly as they are, and no model is called: an as-is merge, or one of pictures only. */
async function asWritten(store: ProjectStore, intents: Intent[], runPath: string, picturesAlone: boolean): Promise<Proposal> {
  const baseVersion = await store.latestVersion();
  const draftBefore = (await readDraft(store, baseVersion)).files;
  const draftAfter: FileMap = { ...draftBefore };
  const touched = new Map<string, string[]>();
  for (const [rel, edit] of await authorDraftEdits(store, intents, baseVersion)) {
    draftAfter[rel] = edit.text;
    touched.set(rel, edit.intentIds);
  }
  const fileChanges: FileChange[] = sortPaths([...touched.keys()])
    .filter((rel) => (draftBefore[rel] ?? '') !== draftAfter[rel])
    .map((rel) => ({ path: `${DRAFT_PREFIX}${rel}`, kind: 'draft', before: draftBefore[rel] ?? null, after: draftAfter[rel] ?? '', intentIds: touched.get(rel) ?? [], rewritesVerbatim: [], writtenBy: picturesAlone ? [] : ['author'] }));
  if (!picturesAlone) {
    const sauce = await readSauce(store);
    for (const [rel, edit] of await authorSauceEdits(store, intents)) {
      if (sauce[rel] === edit.text) continue;
      fileChanges.push({ path: `${SAUCE_PREFIX}${rel}`, kind: 'sauce', before: sauce[rel] ?? null, after: edit.text, intentIds: edit.intentIds, rewritesVerbatim: [], writtenBy: ['author'] });
    }
  }
  const { images, missing } = await proposalImages(store, draftAfter, baseVersion);
  const findings = await pictureFindings(store, intents, draftBefore, draftAfter, missing);
  const authorTexts = picturesAlone ? [] : (await loadAuthorCorpus(store, intents)).texts;
  const changed = images.filter((i) => i.changed);
  log.info({ projectId: store.projectId, changes: fileChanges.length, pictures: changed.length }, 'Merge without a model call complete');
  return {
    createdAt: new Date().toISOString(),
    summary: `${picturesAlone ? 'Pictures only' : 'Your edits, saved as they are'}, so no model was called. ${changed.length ? `New or changed: ${changed.map((i) => `“${i.caption}” (picture ${i.attempt})`).join(', ')}.` : 'No picture is new or changed.'}${fileChanges.length ? ` Files: ${fileChanges.map((c) => c.path).join(', ')}.` : ''}`,
    fileChanges,
    findings,
    deferredIntentIds: [],
    questions: [],
    decisions: [],
    proposedFixes: [],
    fixesLevel: 'none',
    repeatedFixes: 0,
    ensembles: [],
    sauceFromDraft: [],
    runPath,
    earlierRuns: [],
    intentIds: intents.map((i) => i.id),
    webSources: [],
    benchmarkRefs: [],
    authorShare: picturesAlone ? [] : fileChanges.filter((c) => c.kind === 'draft' && c.after).map((c) => ({ path: c.path, percent: overlapPercent(c.after, authorTexts) })),
    images,
    plannedImages: [],
    plannedImagesUsd: 0,
    plannedImagesModel: '',
    consultations: [],
  };
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Composed chapters for the Producer's summary, under a heading, with a note when they need one. */
function renderEnsembles(title: string, ensembles: EnsembleReport[], note = ''): string {
  if (!ensembles.length) return '';
  const lines = ensembles.map(
    (e) =>
      `- ${e.path}: composed by ${e.composer} from ${e.candidates.map((c) => `${c.agent} (${c.findings} findings; used: ${c.used || 'not said'})`).join(', ')}${e.skipped.length ? `; skipped ${e.skipped.join('; ')}` : ''}. Composer's notes: ${e.notes}`,
  );
  return [`## ${title}`, note, lines.join('\n')].filter(Boolean).join('\n\n');
}

/**
 * The plan, with each sauce file once: a plan that named a file twice had both edits run at
 * once against the same text (review, 2026-12-05). Briefs of the same file are joined.
 */
export function planOnce(plan: SauceUpdate['sauceChanges']): SauceUpdate['sauceChanges'] {
  const byPath = new Map<string, SauceUpdate['sauceChanges'][number]>();
  for (const c of plan) {
    const prior = byPath.get(c.path);
    if (!prior) byPath.set(c.path, { ...c });
    else byPath.set(c.path, { ...prior, change: prior.change === 'delete' ? c.change : prior.change, brief: `${prior.brief}\n\n${c.brief}`, chapters: [...new Set([...prior.chapters, ...c.chapters])], intentIds: [...new Set([...prior.intentIds, ...c.intentIds])] });
  }
  return [...byPath.values()];
}

/**
 * Every planned item ends as a change or a finding (spec §10.4): a planned file that nothing
 * changed, and that no finding mentions, becomes a finding, so work is never dropped silently.
 */
export function accountForPlan(planned: { kind: 'sauce' | 'draft'; path: string; brief: string }[], fileChanges: FileChange[], findings: Finding[]): Finding[] {
  const changed = new Set(fileChanges.map((c) => c.path));
  return planned
    .filter((p) => !changed.has(`${p.kind === 'draft' ? DRAFT_PREFIX : SAUCE_PREFIX}${p.path}`) && !findings.some((f) => f.text.includes(p.path)))
    .map((p) => ({
      agent: p.kind === 'sauce' ? 'continuity' : 'drafter',
      severity: 'warning' as const,
      resolved: false,
      escalated: true,
      text: `The plan was to change ${p.kind} file ${p.path}, but nothing in this merge changed it. It was to: ${p.brief.slice(0, 300)}${p.brief.length > 300 ? '…' : ''}`,
    }));
}

/** Keep only the ids of intents this merge took. */
function keepIdsOf(ids: Set<string>) {
  return (list: string[]) => list.filter((id) => ids.has(id));
}

/* ------------------------------------------------------------------ */
/* The round                                                           */
/* ------------------------------------------------------------------ */

async function loadWork(store: ProjectStore, merge: MergeRun): Promise<Work | null> {
  const raw = await store.readOptional(MERGE_WORK);
  if (raw === null) return null;
  const parsed = WorkSchema.safeParse(JSON.parse(raw));
  if (!parsed.success) {
    log.warn({ projectId: store.projectId, issues: parsed.error.issues.slice(0, 3) }, 'Saved merge work is unreadable; the round starts again');
    return null;
  }
  return parsed.data.mergeId === merge.id && parsed.data.round === merge.round ? parsed.data : null;
}

/**
 * The author answered the Producer's question about the plan (spec §10.4): the saved plan and the
 * Producer's check are forgotten, so the resumed merge plans again with the answer in its
 * guidance. Until 2026-12-06 they were forgotten when the merge paused, so resuming without an
 * answer paid for the plan again and could ask the same question.
 */
export async function forgetPlan(store: ProjectStore): Promise<void> {
  const raw = await store.readOptional(MERGE_WORK);
  const parsed = raw === null ? null : WorkSchema.safeParse(JSON.parse(raw));
  if (!parsed?.success) return;
  delete parsed.data.calls.plan;
  delete parsed.data.calls['plan-check'];
  delete parsed.data.calls['chapter-plan'];
  await store.writeAssistant(MERGE_WORK, JSON.stringify(parsed.data));
}

/**
 * Run (or resume) the merge's current round and return its proposal. Throws `MergePauseSignal`
 * when a stage stops for the author or a fix outside the app; anything else that fails is
 * thrown as it is, and the round's finished stages stay saved.
 */
export async function runRound(store: ProjectStore, ctl: RoundControl): Promise<Proposal> {
  const { cs } = ctl;
  const merge = cs.merge;
  const locked = new Set(merge.intentIds);
  const intents = cs.intents.filter((i) => !i.dropped && locked.has(i.id));
  if (!intents.length) throw new ChangeSetError('The merge has no intents to work on');
  const job = currentJob();

  const existing = await loadWork(store, merge);
  const asIs = merge.parameters.kind === 'as-is';
  if (!existing && (asIs || picturesOnly(intents, cs, await store.latestVersion()))) {
    job?.step(asIs ? 'Saving your edits as they are' : 'Placing the pictures');
    return asWritten(store, intents, joinPath(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${cs.id.slice(0, 8)}`), !asIs);
  }

  const meta = await store.readMeta();
  const baseVersion = existing?.baseVersion ?? (await store.latestVersion());
  const previous = existing?.previous ?? reworkBase(cs);
  const sauceBefore = await readSauce(store);
  const draftBefore = (await readDraft(store, baseVersion)).files;
  const w: Work = existing ?? {
    mergeId: merge.id,
    round: merge.round,
    runPath: joinPath(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-${cs.id.slice(0, 8)}`),
    traceId: newTraceId(),
    baseVersion,
    previous,
    done: [],
    calls: {},
    state: seedState(previous, sauceBefore, draftBefore, previous.length ? cs.proposal : undefined),
  };
  const { runPath, traceId } = w;

  // Saves are queued, so parallel calls can't write the file out of order; a cancelled merge saves nothing more.
  let saving: Promise<void> = Promise.resolve();
  const save = () => {
    saving = saving.then(async () => {
      if (currentJob()?.signal.aborted) return;
      await store.writeAssistant(MERGE_WORK, JSON.stringify(w));
    });
    return saving;
  };
  /** A call saved by key: made once, and read back when the stage runs again. */
  const memo = async <S extends z.ZodType>(key: string, schema: S, run: () => Promise<z.infer<S>>): Promise<z.infer<S>> => {
    const saved = schema.safeParse(w.calls[key]);
    if (key in w.calls && saved.success) return saved.data;
    const out = await run();
    w.calls[key] = out;
    await save();
    return out;
  };
  if (!existing) await save();

  const intentIds = new Set(intents.map((i) => i.id));
  const keepIds = keepIdsOf(intentIds);
  const authorizations = await readAuthorizations(store);
  const corpus = await loadAuthorCorpus(store, intents);
  const authorCorpus = corpus.texts;
  const kept = await listKept(store);
  const header = [
    renderFields(meta),
    `## Standing authorizations\n\n${authorizations.trim() || '(none)'}`,
    renderGuidance(merge),
    renderKept(kept),
    await renderIntents(store, intents),
    renderReview(cs),
  ]
    .filter(Boolean)
    .join('\n\n');

  // In a later round the agents start from the proposal the author reviewed: its files replace the
  // committed ones in the material, once. They used to appear beside them, and again in every
  // writer's brief, so Project N's rework prompt was 250K tokens, a third of it repeated.
  const seeded = (kind: FileChange['kind'], before: FileMap): FileMap => {
    const out = { ...before };
    const prefix = kind === 'draft' ? DRAFT_PREFIX : SAUCE_PREFIX;
    for (const c of previous.filter((x) => x.kind === kind)) {
      const path = cleanPath(c.path.slice(prefix.length), kind);
      if (c.after === '') delete out[path];
      else out[path] = c.after;
    }
    return out;
  };
  const sauceStart = seeded('sauce', sauceBefore);
  const draftStart = seeded('draft', draftBefore);
  const draftLabel = previous.length ? `The draft as the author reviewed it in the previous proposal (v${baseVersion} with its changes)` : `The draft as committed (v${baseVersion})`;
  // The writers see sauce and an index of the draft (a summary of each chapter), and open the
  // chapters they need: the whole draft in every prompt grows with the book (Project N's was 130K
  // tokens of 176K) and blunts the model's attention. Checkers still read the whole draft.
  // Summaries are kept per exact text, so a resumed round reads them back for nothing.
  const squash = merge.parameters.kind === 'squash';
  if (!squash) job?.step('Continuity is summarizing the chapters it has not read before');
  // A squash has no writer that reads the draft by its index, so it pays for no summaries.
  const summaries = squash ? {} : await chapterSummaries(store, draftStart, { traceId, runPath }, { reuseEdited: previous.length > 0 });
  // A squash's calls share the intents and sauce's style file; each chapter goes in its brief. All of
  // sauce was 183K tokens on Project N (2026-12-14), two-thirds of a four-fix squash's cost, and wording
  // needs only the style.
  const squashMaterial = [header, renderFiles('Sauce: the style file (wording needs no other sauce)', STYLE_FILE in sauceStart ? { [STYLE_FILE]: sauceStart[STYLE_FILE] ?? '' } : {})].join('\n\n');
  // A sequel's agents also get the previous book: its ending, a summary of each chapter, and any chapter in full on request (spec §10.13).
  const earlierBook = squash ? '' : await previousMaterial(store, { traceId, runPath });
  const earlierChapters = squash ? {} : await previousChapters(store);
  const storyHeader = [header, earlierBook].filter(Boolean).join('\n\n');
  // Sauce files as the author edited them: a fact of the previous book they took out themselves stays out.
  const authorSauce: FileMap = {};
  for (const i of intents) if (i.source === 'canvas' && i.path?.startsWith(`${SAUCE_DIR}/`)) authorSauce[i.path.slice(SAUCE_DIR.length + 1)] = (await store.readOptional(i.authorRef)) ?? '';
  const leanMaterial = (sauce: FileMap, label: string) => [storyHeader, renderFiles('Sauce', sauce), renderDraftIndex(label, draftStart, summaries)].join('\n\n');
  const sauceContext = leanMaterial(sauceStart, draftLabel);
  const laterLabel = `${draftLabel}; files changed in this run are in your brief and replace these`;
  // Every step after the sauce update shares one material: sauce as that step left it, and the
  // draft the round started from. Files changed in this run go in each brief, so it never changes.
  const material = () => mergeMaterial(storyHeader, { ...w.state.sauceForMaterial }, draftStart, laterLabel);
  // In a later round the writers share Continuity's material, and the few sauce files the round
  // changed go in their briefs, as changed draft files do. In Project N's first merge (2026-12-06)
  // rounds 2 and 3 each wrote a second 180K-token cache for the writers ($0.90) that differed from
  // Continuity's by three to seven small sauce edits. A first round changes most of sauce, so
  // there the writers keep a material of their own.
  const sharedMaterial = previous.length > 0;
  const writerMaterial = () => (sharedMaterial ? sauceContext : leanMaterial({ ...w.state.sauceForMaterial }, laterLabel));
  /** For a brief: the sauce files this round has changed so far, when the writers' material has sauce as the round began. */
  const sauceChangedSoFar = (s: RoundState): string => {
    if (!sharedMaterial) return '';
    const changed = sortPaths(Object.keys(s.sauceAfter).filter((p) => s.sauceAfter[p] !== sauceStart[p]));
    const removed = sortPaths(Object.keys(sauceStart).filter((p) => !(p in s.sauceAfter)));
    return [
      changed.length ? renderFiles('Sauce files changed in this run (current versions; they replace the ones in the material)', Object.fromEntries(changed.map((p) => [p, s.sauceAfter[p] ?? '']))) : '',
      removed.length ? `Sauce files removed in this run (ignore them in the material): ${removed.join(', ')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  };

  /** The plan, from the plan stage's saved call. */
  const planRun = (): z.infer<typeof SauceUpdateRun> => {
    const saved = SauceUpdateRun.safeParse(w.calls.plan);
    if (!saved.success) throw new ChangeSetError('The plan stage has not run');
    return saved.data;
  };
  /** The sauce plan as the chapter planner sees it. */
  const renderSaucePlan = (plan: z.infer<typeof SauceUpdateRun>): string =>
    [
      `## The sauce plan\n\n${plan.output.sauceChanges.map((c) => `- ${cleanPath(c.path, 'sauce')} (${c.change}): ${c.brief}`).join('\n') || '(no sauce changes)'}`,
      `## Continuity's notes on the sauce plan\n\n${plan.output.notes || '(none)'}`,
    ].join('\n\n');
  /** The chapter plan, once the draft stage has made it. */
  const chapterPlanSaved = (): z.infer<typeof ChapterPlanOut> | null => {
    const saved = ChapterPlanRun.safeParse(w.calls['chapter-plan']);
    return saved.success ? saved.data.output : null;
  };

  /**
   * Apply a writer's file writes (fileWrites.ts). Edits that don't match go back to the same
   * agent once, with the files as they stand now; what still fails becomes a finding.
   */
  const writeFiles = async <W extends FileWrite>(s: RoundState, o: { files: FileMap; writes: W[]; kind: 'sauce' | 'draft'; agent: string; purpose: string; item: z.ZodType<W>; context: string }): Promise<Map<string, W[]>> => {
    const all = o.writes.map((x) => ({ ...x, path: cleanPath(x.path, o.kind) }));
    const writes = all.filter((x) => !isPreviousChapter(x.path));
    if (writes.length < all.length) {
      s.editFindings.push({ agent: o.agent, severity: 'warning', text: `The ${o.agent} agent tried to change the previous book, which is finished; that change was left out.`, resolved: false, escalated: true });
    }
    const before = { ...o.files };
    const { changed, failures } = await applyWrites(o.files, writes, async (failed: EditFailure[], current: FileMap) => {
      const run = await runAgent({
        store,
        agent: o.agent,
        purpose: `${o.purpose}-fix`,
        traceId,
        runPath,
        schema: z.object({ files: z.array(o.item) }),
        context: o.context,
        brief: [
          '# Task: correct edits that did not apply',
          'Your other changes are in. These edits did not apply, because each passage to find must be copied exactly from the file as it stands now and occur in it once:',
          renderFailures(failed),
          'Return corrected writes for these files only, for the failed edits only. Copy each passage exactly from the current text below.',
          WRITE_RULE,
          renderFiles('The files as they stand now', current),
        ].join('\n\n'),
      });
      return run.output.files.map((x) => ({ ...x, path: cleanPath(x.path, o.kind) }));
    });
    if (o.kind === 'sauce') s.editFindings.push(...keepPreviousFacts(before, o.files, authorSauce));
    for (const f of failures) {
      s.editFindings.push({
        agent: o.agent,
        severity: 'warning',
        text: `A change the ${o.agent} agent made to ${o.kind} file ${f.path} could not be applied (${f.reason}), so that part is not in the proposal. It was meant to replace: “${f.find.slice(0, 200)}${f.find.length > 200 ? '…' : ''}”`,
        resolved: false,
        escalated: true,
      });
    }
    return changed;
  };
  const wrote = (s: RoundState, path: string, writer: string) => {
    const list = s.writers[path] ?? [];
    if (list[list.length - 1] !== writer) list.push(writer);
    s.writers[path] = list;
  };

  /* ---------------- The stages ---------------- */

  const stages: Record<StageId, (s: RoundState) => Promise<void>> = {
    // 1. Structural changes resolve in sauce first (spec §7.2 rule 1).
    plan: async (s) => {
      const run = await memo('plan', SauceUpdateRun, async () => {
        const r = await runAgent({
          store,
          agent: 'continuity',
          purpose: 'sauce-update',
          traceId,
          runPath,
          schema: SauceUpdateOut,
          // A rework has its own task. Given the first-run task, Continuity applied every intent
          // again to the committed sauce and returned nearly every file: on Project N (2026-12-04) two
          // reworks were cut off at 64K output tokens, $2.50 each, with nothing to show.
          brief: (previous.length
            ? [
                "# Task: plan the rework of sauce for the author's review",
                "The intents are already applied: the sauce and draft in the material are the previous proposal's, which the author reviewed, and they are your starting point. Plan only what the author's comments and rejected changes ask: list the sauce files that must change for that, each with a brief. Every other file carries over as it is.",
                SAUCE_BRIEF_RULE,
                CHAPTERS_LATER,
              ]
            : [
                '# Task: plan the sauce update for this change-set',
                "Work out what each intent means for sauce, checking the intents against each other, since one may change what another can mean. List every sauce file that must change, and no file that does not, each with a brief. Where the author's words, the guidance or the standing authorizations leave a choice to you, make it and say so in notes. Raise a question only for a decision outside what the author stated or authorized.",
                SAUCE_BRIEF_RULE,
                CHAPTERS_LATER,
                'The current sauce (assistant/sauce/) and draft are in the project material above.',
              ]
          ).join('\n\n'),
          context: sauceContext,
          library: { ...draftStart, ...earlierChapters },
        });
        return { output: r.output, model: r.model };
      });
      s.questions.push(...run.output.questions.map((q) => ({ text: q.text, intentIds: keepIds(q.intentIds) })));
      for (const k of run.output.keptConflicts) s.keptConflicts.push(k);
      // The Producer's pause comes here, before any drafting: only for a decision nothing settles (spec §10.4).
      if (!run.output.questions.length && !run.output.keptConflicts.length) return;
      const check = await memo('plan-check', PlanCheckRun, async () => {
        const r = await runAgent({
          store,
          agent: 'producer',
          purpose: 'plan-check',
          traceId,
          runPath,
          schema: PlanCheckOut,
          brief: [
            '# Task: decide whether the merge must stop for the author before drafting',
            "Continuity planned this merge and raised the questions below. Drafting comes next and costs most of the merge, so stop now only for a decision about continuity, or a contradiction between the intents, that the author must make: one no standing authorization, guidance or anything the author said settles. Everything else you decide later, in the write-up, and the author can reverse it at review. When you stop, ask one plain question with the options you see; the author answers you in the chat.",
            `## Standing authorizations\n\n${authorizations.trim() || '(none)'}`,
            renderGuidance(merge) || '## Guidance for this merge\n\n(none)',
            await renderIntents(store, intents),
            `## Continuity's questions\n\n${run.output.questions.map((q) => `- ${q.text}`).join('\n') || '(none)'}`,
            run.output.keptConflicts.length ? `## Kept text in the way\n\n${run.output.keptConflicts.map((k) => `- ${k}`).join('\n')}` : '',
            `## Continuity's notes\n\n${run.output.notes || '(none)'}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        });
        return { output: r.output, model: r.model };
      });
      if (check.output.pause && check.output.question.trim()) {
        throw new MergePauseSignal(
          {
            code: 'producer_decision',
            owner: 'author',
            text: check.output.question.trim(),
            detail: `Continuity asked: ${run.output.questions.map((q) => q.text).join(' / ') || '(no question)'}${run.output.keptConflicts.length ? ` Kept text in the way: ${run.output.keptConflicts.join(' / ')}` : ''}`,
          },
        );
      }
    },

    // Each planned sauce file is changed in its own short call, a few at a time, all sharing the
    // cached material. A file whose call fails (after runAgent's retry) is reported, not fatal.
    sauce: async (s) => {
      const plan = planRun();
      const sauceChanges = planOnce(
        plan.output.sauceChanges.map((c) => ({ ...c, path: cleanPath(c.path, 'sauce'), intentIds: keepIds(c.intentIds), chapters: c.chapters.map((p) => cleanPath(p, 'draft')).filter((p) => p in draftStart) })),
      );
      const planText = sauceChanges.map((c) => `- ${c.path} (${c.change}): ${c.brief}`).join('\n');
      if (sauceChanges.length) job?.step(`Continuity is changing ${sauceChanges.length} sauce file${sauceChanges.length === 1 ? '' : 's'}`);
      const results = await mapLimit(sauceChanges, SAUCE_EDITS_AT_ONCE, (c) =>
        c.change === 'delete'
          ? Promise.resolve({ writes: [{ path: c.path, edits: [], content: '', remove: true, intentIds: c.intentIds }], model: plan.model })
          : memo(`sauce-edit:${c.path}`, SauceEditRun, async () => {
              try {
                const run = await runAgent({
                  store,
                  agent: 'continuity',
                  purpose: 'sauce-edit',
                  traceId,
                  runPath,
                  schema: SauceEditOut,
                  context: sauceContext,
                  brief: [
                    `# Task: ${c.change === 'new' ? 'write the new' : 'change the'} sauce file ${c.path}`,
                    "The sauce update is planned below. You make this one file's change; the other files are changed in separate calls, each to its own brief, so keep to yours and agree with theirs.",
                    `## The whole plan\n\n${planText}`,
                    `## Your file: ${c.path}\n\n${c.brief}`,
                    'The brief gives the decisions for this file. Work out the detail from the intents, the guidance and the authorizations in the material, and from the chapters named: each fact to add, correct or remove, with its tags and wording, keeping to the decisions in the whole plan.',
                    c.chapters.length ? renderFiles('Chapters this change follows', Object.fromEntries(c.chapters.map((p) => [p, draftStart[p] ?? '']))) : '',
                    c.change === 'new' ? 'Give the whole new file as content.' : `Its current text is in the material, under Sauce, as ${c.path}. Change only what your brief asks.`,
                    WRITE_RULE,
                  ]
                    .filter(Boolean)
                    .join('\n\n'),
                });
                return { writes: run.output.files.filter((f) => cleanPath(f.path, 'sauce') === c.path).map((f) => ({ ...f, path: c.path, intentIds: c.intentIds })), model: run.model };
              } catch (err) {
                // A failure only a fix outside the app ends pauses the merge here; resumed, this file is tried again.
                if (stopsTheRun(err) || needsOutsideFix(err)) throw err;
                return { failed: err instanceof Error ? err.message : String(err) };
              }
            }),
      );
      const plannedWrites: z.infer<typeof SauceWriteOut>[] = [];
      const sauceModel = new Map<string, string>();
      sauceChanges.forEach((c, i) => {
        const r = results[i];
        if (!r) return;
        if ('failed' in r) {
          s.editFindings.push({
            agent: 'continuity',
            severity: 'warning',
            text: `Continuity could not change sauce file ${c.path} (${r.failed}), so that change is not in the proposal. It was to: ${c.brief.slice(0, 400)}${c.brief.length > 400 ? '…' : ''}`,
            resolved: false,
            escalated: true,
          });
          return;
        }
        plannedWrites.push(...r.writes);
        sauceModel.set(c.path, r.model);
      });
      const sauceWrites = await writeFiles(s, { files: s.sauceAfter, writes: plannedWrites, kind: 'sauce', agent: 'continuity', purpose: 'sauce-edit', item: SauceWriteOut, context: sauceContext });
      for (const [path, writes] of sauceWrites) {
        wrote(s, `${SAUCE_PREFIX}${path}`, `continuity · ${sauceModel.get(path) ?? plan.model}`);
        s.sauceIntents[path] = [...new Set([...(s.sauceIntents[path] ?? []), ...writes.flatMap((x) => keepIds(x.intentIds))])];
      }
      s.sauceForMaterial = { ...s.sauceAfter };
    },

    // 2. The gate: no prose until the required fields are known (spec §3). The merge pauses for them.
    gate: async () => {
      const missing = missingRequiredFields(await store.readMeta());
      if (!missing.length) return;
      throw new MergePauseSignal({
        code: 'missing_fields',
        owner: 'author',
        text: `Before any prose can be written, the project needs: ${missing.map((f) => f.label).join(', ')}. Fill them in the project settings (or tell the Producer), then resume. The sauce work is saved.`,
        detail: `Missing fields: ${missing.map((f) => f.key).join(', ')}`,
      });
    },

    draft: async (s) => {
      const plan = planRun();
      // The author's own edits are the new text of those files before any writer runs. Writers used
      // to be trusted to copy them, and when Continuity left a file out of its plan the edit was lost.
      // A later round keeps the reviewed proposal's version of a file, which already started from the edit.
      const authorEdits = await applyAuthorEdits(s);
      // The chapters are planned in their own call, on the updated sauce, with the full room to think.
      job?.step('Continuity is planning the chapter changes');
      const chapters = await memo('chapter-plan', ChapterPlanRun, async () => {
        const r = await runAgent({
          store,
          agent: 'continuity',
          purpose: 'chapter-plan',
          traceId,
          runPath,
          schema: ChapterPlanOut,
          brief: [
            ...(previous.length
              ? [
                  "# Task: plan the draft rework for the author's review",
                  "Sauce has been reworked for the author's comments, from the plan below. Plan the draft for the same comments only: list each draft file they require changing, as a targeted edit unless a comment asks for a rewrite, with a brief of what it must do. Draft files you do not list carry over from the previous proposal unchanged.",
                ]
              : [
                  '# Task: plan the draft for this change-set',
                  "Sauce has been updated for this change-set from the plan below. Now plan the draft: list every draft file this change-set should create or change, whether it is new, a rewrite of most of the chapter, or a targeted edit. Where the author's words, the guidance or the standing authorizations leave a choice to you, make it and say so in notes. Raise a question only for a decision outside what the author stated or authorized.",
                ]),
            'Each chapter is then written from your brief by writers who see the material, the intents and sauce, but not your reasoning. So give each brief your decisions: its purpose, its beats, what it sets up or must follow from, and how it settles any conflict between intents. The writers write the prose.',
            "The author's edited versions of draft files are applied as written before any writer runs, so list an edited file only if something beyond the author's edit must change in it.",
            renderSaucePlan(plan),
            sauceChangedSoFar(s),
          ]
            .filter(Boolean)
            .join('\n\n'),
          context: writerMaterial(),
          library: { ...s.draftAfter, ...earlierChapters },
        });
        return { output: r.output, model: r.model };
      });
      s.questions.push(...chapters.output.questions.map((q) => ({ text: q.text, intentIds: keepIds(q.intentIds) })));
      for (const k of chapters.output.keptConflicts) s.keptConflicts.push(k);
      const chapterPlan = chapters.output.chapterPlan.map((c) => ({ ...c, path: cleanPath(c.path, 'draft'), intentIds: keepIds(c.intentIds) })).filter((c) => !isPreviousChapter(c.path));
      const bigChanges = chapterPlan.filter((c) => c.change !== 'edit');
      const edits = chapterPlan.filter((c) => c.change === 'edit');
      // With no chapter plan the Drafter decides what to change, unless the run is only about pictures.
      // Nor when every intent is an author edit, already applied above.
      const onlyAuthorEdits = intents.every((i) => [...authorEdits.values()].some((e) => e.intentIds.includes(i.id)));
      const drafterDecides = !chapterPlan.length && !plan.output.pictures.plan && !onlyAuthorEdits;
      const ctx = critiqueContext(s);

      const singleDraft = async (key: string, paths: string[]) => {
        const scope = chapterPlan.length ? `Write only these files: ${paths.join(', ')}. Other chapters are written separately; leave them alone.` : '';
        // The chapters to edit, as they stand, unless the brief already carries them.
        const toEdit = paths.filter((p) => p in s.draftAfter && !s.draftMeta[p]);
        const current = toEdit.length ? renderFiles('The chapters to change, as they stand', Object.fromEntries(toEdit.map((p) => [p, s.draftAfter[p] ?? '']))) : '';
        const brief = draftBrief(s, authorEdits, [scope, current].filter(Boolean).join('\n\n'));
        const library = { ...s.draftAfter, ...earlierChapters };
        const run = await memo(key, DraftRun, async () => {
          const r = await runAgent({ store, agent: 'drafter', purpose: 'draft', traceId, runPath, schema: DraftOut, brief, context: writerMaterial(), library });
          return { output: r.output, model: r.model };
        });
        await applyDraft(s, run.output, `drafter · ${run.model}`, 'drafter', 'draft');
      };

      job?.step(
        [bigChanges.length ? `Writing ${bigChanges.length === 1 ? 'the chapter' : `${bigChanges.length} chapters`} several ways and composing ${bigChanges.length === 1 ? 'it' : 'them'}` : '', drafterDecides || edits.length ? 'the Drafter is editing' : '']
          .filter(Boolean)
          .join('; ')
          .replace(/^./, (c) => c.toUpperCase()) || 'Writing the chapters',
      );
      // New and heavily rewritten chapters are written several ways and composed (ensemble.ts);
      // targeted edits, and any chapter the ensemble cannot run for, take the single Drafter.
      const [composed] = await Promise.all([
        Promise.all(bigChanges.map(async (c) => ({ plan: c, run: await memo(`compose:${c.path}`, EnsembleRun, async () => ({ result: await draftEnsemble({ ctx, plan: c }) })) }))),
        drafterDecides || edits.length ? singleDraft('draft', edits.map((c) => c.path)) : Promise.resolve(),
      ]);
      for (const { plan: c, run } of composed) {
        const result = run.result;
        if (!result) continue;
        s.draftAfter[c.path] = result.content;
        wrote(s, `${DRAFT_PREFIX}${c.path}`, `composer · ${result.report.composer}`);
        s.draftMeta[c.path] = { intentIds: c.intentIds, rewritesVerbatim: [] };
        for (const k of result.keptConflicts) s.keptConflicts.push(k);
        const composedPath = `${DRAFT_PREFIX}${c.path}`;
        s.ensembles = [...s.ensembles.filter((e) => e.path !== composedPath), { ...result.report, path: composedPath }];
        s.composedNow.push(composedPath);
      }
      const fallback = composed.filter((x) => !x.run.result).map((x) => x.plan.path);
      if (fallback.length) {
        job?.step(`The Drafter is writing ${fallback.join(', ')}`);
        await singleDraft('draft-fallback', fallback);
      }
      s.changedPaths = Object.keys(s.draftMeta);
    },

    review: async (s) => {
      if (!Object.keys(s.draftMeta).length) return;
      const ctx = critiqueContext(s);
      ctx.changedPaths = [...s.changedPaths];
      // The Composer owns composed chapters, so it makes the revisions when there are any.
      const reviser = s.ensembles.length ? 'composer' : 'drafter';
      const authorEdits = await authorDraftEdits(store, intents, baseVersion);
      s.findings = await reviewCycle({
        ctx,
        questions: s.questions,
        revise: async (round, issueBlock) => {
          job?.step(`The ${reviser === 'composer' ? 'Composer' : 'Drafter'} is revising (round ${round}), then the checkers recheck`);
          const run = await runAgent({
            store,
            agent: reviser,
            purpose: `revise-${round}`,
            traceId,
            runPath,
            schema: DraftOut,
            brief: draftBrief(s, authorEdits, issueBlock),
            context: writerMaterial(),
            library: { ...s.draftAfter, ...earlierChapters },
          });
          await applyDraft(s, run.output, `${reviser} · ${run.model}`, reviser, `revise-${round}`);
          return run.output.rebuttals;
        },
      });
      s.changedPaths = [...new Set([...s.changedPaths, ...Object.keys(s.draftMeta)])];
    },

    // 3. Sauce catches up with anything the final draft introduced: characters, events, places, threads.
    catchup: async (s) => {
      if (!Object.keys(s.draftMeta).length) return;
      const changedDraft = Object.fromEntries(s.changedPaths.filter((p) => p in s.draftAfter).map((p) => [p, s.draftAfter[p] ?? '']));
      // Catch-up only adds to sauce, so if it fails the proposal still stands and the author is told.
      try {
        const catchup = await runAgent({
          store,
          agent: 'continuity',
          purpose: 'sauce-catchup',
          traceId,
          runPath,
          schema: SauceCatchupOut,
          brief: [
            '# Task: bring sauce up to date with the final draft',
            'The writers may have introduced characters, events, places, objects or plot threads that sauce does not record yet. Add them where they belong (the timeline, character files, the map and so on), tagged as coming from the AI. Correct nothing the draft got wrong; the checkers handle that. Return only files that change, and none if sauce already covers the draft.',
            WRITE_RULE,
            'Sauce is in the project material above.',
            sauceChangedSoFar(s),
            renderFiles('Changed draft files (final versions)', changedDraft),
          ]
            .filter(Boolean)
            .join('\n\n'),
          context: writerMaterial(),
          library: { ...s.draftAfter, ...earlierChapters },
        });
        // Catching up only adds: a write that would delete a sauce file is ignored.
        const caught = await writeFiles(s, { files: s.sauceAfter, writes: catchup.output.files.filter((x) => !x.remove), kind: 'sauce', agent: 'continuity', purpose: 'sauce-catchup', item: CatchupWriteOut, context: writerMaterial() });
        for (const path of caught.keys()) {
          wrote(s, `${SAUCE_PREFIX}${path}`, `continuity · ${catchup.model}`);
          s.sauceIntents[path] ??= [];
          if (!s.sauceFromDraft.includes(path)) s.sauceFromDraft.push(path);
        }
      } catch (err) {
        if (stopsTheRun(err) || needsOutsideFix(err)) throw err;
        s.editFindings.push({
          agent: 'continuity',
          severity: 'warning',
          text: `Continuity could not add what the final draft introduced to sauce (${err instanceof Error ? err.message : String(err)}). The draft and the rest of sauce are in the proposal; sauce may be missing new characters, events or places from this run until the next merge.`,
          resolved: false,
          escalated: true,
        });
      }
    },

    // Pictures are planned on the final words, so no revision moves them (spec §10.2).
    pictures: async (s) => {
      const plan = planRun();
      // A later round keeps the pictures the reviewed proposal planned, unless the new plan changes them.
      const carriedPictures = previous.length ? (cs.proposal?.plannedImages ?? []) : [];
      if (!plan.output.pictures.plan && !carriedPictures.length) return;
      if (!imageModels().length) {
        s.questions.push({ text: 'Pictures need a Gemini or OpenAI key, set with the key icon (top right); none were planned.', intentIds: [] });
        return;
      }
      if (!plan.output.pictures.plan) {
        s.planned = { changed: [], planned: carriedPictures, notes: '' };
        return;
      }
      const planned = await planPictures({ store, traceId, runPath, material: material(), draft: s.draftAfter, carried: carriedPictures, brief: plan.output.pictures.brief, cleanPath: (p) => cleanPath(p, 'draft') });
      for (const path of planned.changed) {
        wrote(s, `${DRAFT_PREFIX}${path}`, 'producer · pictures');
        s.draftMeta[path] ??= { intentIds: [], rewritesVerbatim: [] };
      }
      s.planned = planned;
    },

    // Provenance is checked mechanically on every sauce file this run touched, including the
    // catch-up (spec §5.3); real-world claims are checked against the web, and supported AI facts get their citation.
    factcheck: async (s) => {
      const reviewed = previous.length ? cs.proposal : undefined;
      const touchedSauce = Object.fromEntries(Object.keys(s.sauceIntents).filter((p) => p in s.sauceAfter).map((p) => [p, s.sauceAfter[p] ?? '']));
      s.provenanceFindings = [
        ...lintSauce(touchedSauce).map((text) => ({ agent: 'provenance', severity: 'warning' as const, text, resolved: false, escalated: true })),
        ...uncitedRealFacts(touchedSauce, meta.fields.targetFormat ?? '').map((f) => ({ agent: 'provenance', ...f, resolved: false, escalated: true })),
      ];
      const checked = await factCheck({
        store,
        meta,
        traceId,
        runPath,
        sauce: s.sauceAfter,
        touchedSauce: Object.keys(touchedSauce),
        // A later round checks only what it changed; the reviewed proposal's verdicts stand (factCheck.ts).
        changedDraft: Object.fromEntries(
          Object.keys(s.draftMeta)
            .filter((p) => p in s.draftAfter && (!reviewed || s.draftAfter[p] !== draftStart[p]))
            .map((p) => [p, s.draftAfter[p] ?? '']),
        ),
        earlier: reviewed ? { findings: reviewed.findings.filter(isVerdict), sources: reviewed.webSources, sauce: sauceStart } : undefined,
      });
      for (const [path, content] of Object.entries(checked.sauceUpdates)) {
        s.sauceAfter[path] = content;
        wrote(s, `${SAUCE_PREFIX}${path}`, 'fact-checker (web citation)');
        s.sauceIntents[path] ??= [];
      }
      s.factFindings = checked.findings;
      s.webSources = checked.sources;
    },

    // Squash 1: the author's direct edits as written, then their instructions as targeted edits.
    edit: async (s) => {
      const authorEdits = await applyAuthorEdits(s);
      const byEdit = new Set([...authorEdits.values()].flatMap((e) => e.intentIds));
      const rest = intents.filter((i) => !byEdit.has(i.id) && !i.imagesOnly);
      if (!rest.length) return;
      job?.step('The Drafter is making your instructions');
      const run = await memo('squash-edit', SquashEditRun, async () => {
        const r = await runAgent({
          store,
          agent: 'drafter',
          purpose: 'squash-edit',
          traceId,
          runPath,
          schema: SquashEditOut,
          context: squashMaterial,
          library: { ...s.draftAfter },
          brief: [
            '# Task: make these instructions as wording changes only',
            `This is a squash merge: the author wants their wording changes made and the book proofread, without a full merge. The intents are in the material above. Make only these, which are not yet done: ${rest.map((i) => i.id).join(', ')}.`,
            "An instruction about particular passages: make it as exact-passage edits. An instruction that runs through the whole book (a punctuation or spelling convention, how chapter numbers are written): don't edit every chapter; give it as a style rule, which the proofread applies to each chapter. When the author means it to last, also record it in sauce style.md, tagged as the author's.",
            // Project N v0010 (2026-12-14): rules the same merge applied to every chapter were recorded as planned.
            merge.parameters.proofread === 'whole'
              ? 'The proofread applies your style rules to every chapter in this same merge, so the draft will follow them: record them in style.md as committed.'
              : 'The proofread reads only the chapters this merge changes, so the rest of the book will not follow your style rules yet: record them in style.md as planned.',
            'An intent that changes the story or sauce (a fact, a name, an event, a character, the plot) is not a wording change: hand it back with why. It waits for a full merge.',
            authorEdits.size ? `The author's own edits are already applied: ${sortPaths([...authorEdits.keys()]).join(', ')}. Leave them as they are.` : '',
            WRITE_RULE,
          ]
            .filter(Boolean)
            .join('\n\n'),
        });
        return { output: r.output, model: r.model };
      });
      await applyDraft(s, run.output, `drafter · ${run.model}`, 'drafter', 'squash-edit', squashMaterial);
      const styleWrites = run.output.styleWrites.map((x) => ({ ...x, path: cleanPath(x.path, 'sauce') }));
      for (const x of styleWrites.filter((x) => x.path !== STYLE_FILE)) {
        s.editFindings.push({ agent: 'drafter', severity: 'warning', resolved: false, escalated: true, text: `A squash changes no sauce file but ${STYLE_FILE}; the change to ${x.path} was left out. A full merge can make it.` });
      }
      const styled = await writeFiles(s, { files: s.sauceAfter, writes: styleWrites.filter((x) => x.path === STYLE_FILE && !x.remove), kind: 'sauce', agent: 'drafter', purpose: 'squash-edit', item: SauceWriteOut, context: squashMaterial });
      for (const [path, writes] of styled) {
        wrote(s, `${SAUCE_PREFIX}${path}`, `drafter · ${run.model}`);
        s.sauceIntents[path] = [...new Set([...(s.sauceIntents[path] ?? []), ...writes.flatMap((x) => keepIds(x.intentIds))])];
      }
      s.styleRules = run.output.styleRules;
      const known = new Set(rest.map((i) => i.id));
      s.deferred = run.output.handBack.filter((h) => known.has(h.intentId));
    },

    // Squash 2: one call per chapter, a few at a time. A chapter whose call fails is reported, not fatal.
    proofread: async (s) => {
      const scope = sortPaths(merge.parameters.proofread === 'touched' ? Object.keys(s.draftMeta).filter((p) => p in s.draftAfter) : Object.keys(s.draftAfter));
      if (!scope.length) return;
      job?.step(`The Proofreader is reading ${scope.length} chapter${scope.length === 1 ? '' : 's'}`);
      const chapters = scope.map((path) => ({ path, text: s.draftAfter[path] ?? '', before: draftStart[path] }));
      const results = await mapLimit(chapters, PROOFREADS_AT_ONCE, (c) =>
        memo(`proofread:${c.path}`, ProofreadRun, async () => {
          try {
            const r = await runAgent({
              store,
              agent: 'proofreader',
              purpose: 'proofread',
              traceId,
              runPath,
              schema: ProofreadOut,
              context: squashMaterial,
              brief: [
                `# Task: proofread ${c.path}`,
                'Fix what is plainly wrong in this chapter, as exact-passage edits: spelling, typos, punctuation, grammar, and anything against the book’s style (sauce style.md and the rules below). Leave choices as they are. Whatever goes beyond a correction, leave in the text and put under suggestions.',
                s.styleRules.length ? `## Style rules the author gave in this merge (apply them throughout this chapter)\n\n${s.styleRules.map((r) => `- ${r}`).join('\n')}` : '',
                renderFiles('The chapter as it stands', { [c.path]: c.text }),
                c.before !== undefined && c.before !== c.text
                  ? `${renderFiles(`The chapter as committed in v${baseVersion}, before this merge`, { [c.path]: c.before })}\n\nThis merge changed the chapter. Where a change alters the story rather than the wording, say so under suggestions: sauce should follow it.`
                  : '',
                WRITE_RULE,
              ]
                .filter(Boolean)
                .join('\n\n'),
            });
            return { output: r.output, model: r.model };
          } catch (err) {
            if (stopsTheRun(err) || needsOutsideFix(err)) throw err;
            return { failed: err instanceof Error ? err.message : String(err) };
          }
        }),
      );
      for (const [i, c] of chapters.entries()) {
        const r = results[i];
        if (!r) continue;
        if ('failed' in r) {
          s.editFindings.push({ agent: 'proofreader', severity: 'warning', resolved: false, escalated: true, text: `${c.path} was not proofread (${r.failed}).` });
          continue;
        }
        // Only this chapter: a proofread of one file never writes another.
        const own = { ...r.output, files: r.output.files.filter((f) => cleanPath(f.path, 'draft') === c.path), keptConflicts: [], questions: [] };
        await applyDraft(s, own, `proofreader · ${r.model}`, 'proofreader', 'proofread', squashMaterial);
        for (const { text, suggestion } of r.output.suggestions) {
          s.editFindings.push({ agent: 'proofreader', severity: 'warning', resolved: false, escalated: true, text: `${c.path}: ${text}`, ...(suggestion.trim() ? { suggestion: `${c.path}: ${suggestion.trim()}` } : {}) });
        }
      }
    },

    // 4. The Producer reviews the whole run and writes it up for the author.
    summary: async () => {},
  };

  /** The brief every Drafter and revision call starts from. */
  function draftBrief(s: RoundState, authorEdits: Map<string, unknown>, extra: string): string {
    // The writers' material has only the draft's index, so every file this proposal changes goes here.
    const paths = sortPaths(Object.keys(s.draftMeta).filter((p) => p in s.draftAfter));
    const changedSoFar = paths.length ? renderFiles('Draft files changed in this run (current versions)', Object.fromEntries(paths.map((p) => [p, s.draftAfter[p] ?? '']))) : '';
    return [
      '# Task: write the draft changes for this change-set',
      'Sauce has already been updated for these intents; it is the source of truth.',
      sauceChangedSoFar(s),
      WRITE_RULE,
      authorEdits.size ? `The author's own edits are already applied: ${sortPaths([...authorEdits.keys()]).join(', ')}. Those files are the author's words. Change them only where another intent or a checker requires it, and list each change to the author's words in rewritesVerbatim.` : '',
      changedSoFar,
      extra,
    ]
      .filter(Boolean)
      .join('\n\n');
  }

  /** The author's own edits to the current version's draft, as the new text of those files before any writer runs. */
  async function applyAuthorEdits(s: RoundState): Promise<Map<string, { text: string; intentIds: string[] }>> {
    const authorEdits = await authorDraftEdits(store, intents, baseVersion);
    for (const [path, edit] of authorEdits) {
      // A later round keeps the reviewed proposal's version, which already started from the edit.
      if (s.draftMeta[path]) continue;
      s.draftAfter[path] = edit.text;
      s.draftMeta[path] = { intentIds: keepIds(edit.intentIds), rewritesVerbatim: [] };
      wrote(s, `${DRAFT_PREFIX}${path}`, 'author');
    }
    return authorEdits;
  }

  async function applyDraft(
    s: RoundState,
    out: Pick<z.infer<typeof DraftOut>, 'files' | 'keptConflicts' | 'questions'>,
    writer: string,
    agent: string,
    purpose: string,
    context = writerMaterial(),
  ): Promise<void> {
    const changed = await writeFiles(s, { files: s.draftAfter, writes: out.files, kind: 'draft', agent, purpose, item: DraftWriteOut, context });
    for (const [path, writes] of changed) {
      wrote(s, `${DRAFT_PREFIX}${path}`, writer);
      const prior = s.draftMeta[path];
      s.draftMeta[path] = {
        intentIds: [...new Set([...(prior?.intentIds ?? []), ...writes.flatMap((x) => keepIds(x.intentIds))])],
        rewritesVerbatim: [...new Set([...(prior?.rewritesVerbatim ?? []), ...writes.flatMap((x) => x.rewritesVerbatim)])],
      };
    }
    for (const k of out.keptConflicts) s.keptConflicts.push(k);
    s.questions.push(...out.questions.map((q) => ({ text: q.text, intentIds: keepIds(q.intentIds) })));
  }

  /** The checkers' view of the draft; it is the same object the writers update. */
  function critiqueContext(s: RoundState): CritiqueContext {
    return { store, meta, traceId, runPath, sauce: s.sauceAfter, draft: s.draftAfter, changedPaths: [], authorCorpus, kept, material: material(), earlierChapters };
  }

  // Run every stage not yet done, in order; each commits its state and is saved before the next.
  const order: readonly { id: StageId; label: string }[] = squash ? SQUASH_STAGES : STAGES;
  for (const [index, stage] of order.entries()) {
    if (w.done.includes(stage.id)) continue;
    job?.step(stage.label);
    job?.progress(index + 1, order.length);
    const s = RoundStateSchema.parse(JSON.parse(JSON.stringify(w.state)));
    await stages[stage.id](s);
    w.state = s;
    w.done.push(stage.id);
    await save();
    if (stage.id !== 'summary') await ctl.between({ onlyWriteUpLeft: order[index + 1]?.id === 'summary' });
  }

  return writeUp(w.state);

  /** What a squash did, told from its own records: no model writes it up, so nothing is added to what the author asked for. */
  function squashAccount(s: RoundState): z.infer<typeof SummaryOut> {
    const n = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
    const edits = intents.filter((i) => i.source === 'canvas').length;
    const deferred = new Set(s.deferred.map((d) => d.intentId));
    const requests = intents.filter((i) => i.source !== 'canvas' && !deferred.has(i.id)).length;
    const read = Object.entries(w.calls).flatMap(([key, saved]) => {
      if (!key.startsWith('proofread:')) return [];
      const run = ProofreadRun.safeParse(saved);
      return run.success && 'output' in run.data ? [{ path: key.slice('proofread:'.length), notes: run.data.output.notes.trim(), corrected: run.data.output.files.length > 0 }] : [];
    });
    const corrected = read.filter((r) => r.corrected);
    const summary = [
      [
        'A squash is one pass.',
        ...(edits ? [`${n(edits, 'edit')} of yours went in as you typed ${edits === 1 ? 'it' : 'them'}.`] : []),
        ...(requests ? [`${n(requests, 'request')} went to the Drafter as wording changes.`] : []),
        `The Proofreader read ${n(read.length, 'chapter')} and corrected ${corrected.length}.`,
      ].join(' '),
      ...(s.styleRules.length ? [`Style rules applied:\n${s.styleRules.map((r) => `- ${r}`).join('\n')}`] : []),
      ...(s.deferred.length ? [`These change the story, so they wait for a full merge:\n${s.deferred.map((d) => `- ${intents.find((i) => i.id === d.intentId)?.summary ?? d.intentId}: ${d.why}`).join('\n')}`] : []),
      ...(corrected.some((r) => r.notes) ? [`What the Proofreader corrected:\n${sortPaths(corrected.map((r) => r.path)).map((p) => `- ${p}: ${corrected.find((r) => r.path === p)?.notes || 'see the changes'}`).join('\n')}`] : []),
    ].join('\n\n');
    return { summary, decisions: [], proposedFixes: [], fixesLevel: 'none', repeated: 0, questions: s.questions.map((q) => ({ ...q, suggestion: '' })), openFindings: [], consult: '' };
  }

  /** The proposal: every change, finding and question, written up by the Producer, or for a squash from its records. */
  async function writeUp(s: RoundState): Promise<Proposal> {
    const plan = squash ? null : planRun();
    const questions = [...s.questions];
    for (const k of s.keptConflicts) questions.push({ text: `Kept text in the way: ${k} It was left unchanged. Release it, or tell me how to adjust the plan.`, intentIds: [] });

    const fileChanges: FileChange[] = [];
    for (const path of sortPaths([...new Set([...Object.keys(sauceBefore), ...Object.keys(s.sauceAfter)])])) {
      const before = sauceBefore[path] ?? null;
      const after = s.sauceAfter[path] ?? '';
      if ((before ?? '') === after) continue;
      fileChanges.push({ path: `${SAUCE_PREFIX}${path}`, kind: 'sauce', before, after, intentIds: s.sauceIntents[path] ?? [], rewritesVerbatim: [], writtenBy: s.writers[`${SAUCE_PREFIX}${path}`] ?? [] });
    }
    for (const path of sortPaths([...new Set([...Object.keys(draftBefore), ...Object.keys(s.draftAfter)])])) {
      const before = draftBefore[path] ?? null;
      const after = s.draftAfter[path] ?? '';
      if ((before ?? '') === after) continue;
      const m = s.draftMeta[path];
      fileChanges.push({ path: `${DRAFT_PREFIX}${path}`, kind: 'draft', before, after, intentIds: m?.intentIds ?? [], rewritesVerbatim: m?.rewritesVerbatim ?? [], writtenBy: s.writers[`${DRAFT_PREFIX}${path}`] ?? [] });
    }

    let findings: Finding[] = [...s.provenanceFindings, ...s.findings, ...s.factFindings];
    // The author should never find their edit quietly changed.
    // A squash's review is all corrections, each shown; a warning per chapter on top would be one more thing to answer.
    for (const [path, edit] of await authorDraftEdits(store, intents, baseVersion)) {
      const after = s.draftAfter[path];
      if (squash || after === undefined || after === edit.text) continue;
      findings.push({ agent: 'producer', severity: 'warning', resolved: false, escalated: true, text: `Your edit to ${path} was changed in this run (by ${(s.writers[`${DRAFT_PREFIX}${path}`] ?? []).filter((x) => x !== 'author').join(', ') || 'a writer'}). Compare it with your text in the diff; comment to put your words back.` });
    }

    // Pictures: what the new version will show, and any a writer dropped.
    const pictures = await proposalImages(store, s.draftAfter, baseVersion);
    const shownNow = new Set(Object.values(s.draftAfter).flatMap((t) => imagesIn(t).map((i) => i.id)));
    const plannedImages = (s.planned?.planned ?? []).filter((p) => shownNow.has(p.id));
    const plannedIds = new Set(plannedImages.map((p) => p.id));
    findings = [...findings, ...(await pictureFindings(store, intents, draftBefore, s.draftAfter, pictures.missing.filter((m) => !plannedIds.has(m.id))))];
    const pictureModel = imageModels()[0];
    const plannedUsd = pictureModel ? (perImageUsd(pictureModel) ?? 0) * plannedImages.length : 0;
    findings = [...findings, ...s.editFindings];
    // Every planned item ends as a change or a finding: work is never dropped silently.
    const planned = [
      ...planOnce((plan?.output.sauceChanges ?? []).map((c) => ({ ...c, path: cleanPath(c.path, 'sauce') }))).map((c) => ({ kind: 'sauce' as const, path: c.path, brief: c.brief })),
      ...(chapterPlanSaved()?.chapterPlan ?? []).map((c) => ({ kind: 'draft' as const, path: cleanPath(c.path, 'draft'), brief: c.brief })),
    ];
    findings = [...findings, ...accountForPlan(planned, fileChanges, findings)];

    const asked = cs.comments.filter((c) => c.from === 'fixes').map((c) => c.text);
    const writeUpByProducer = async (): Promise<z.infer<typeof SummaryRun>> => {
      const r = await runAgent({
        store,
        agent: 'producer',
        purpose: 'merge-summary',
        traceId,
        runPath,
        schema: SummaryOut,
        partner: 'maverick',
        // The proposal's files, to check a fix against before recommending it.
        library: Object.fromEntries(fileChanges.filter((c) => c.after !== '').map((c) => [c.path, c.after])),
        brief: [
          '# Task: summarize this merge run for the author',
          [
            'Say what changed for each intent and what the checkers found.',
            "Then sort every open question below. When the standing authorizations, the guidance, or the author's own words in the intents already settle a question or hand it to you, decide it and list it under decisions. That includes the author telling you to work something out, write something, or not be tedious.",
            'A checker finding with a clear fix that the files already reflect is a decision. One the files do not yet reflect goes under proposedFixes, never under decisions: the author must be able to tell what accepting will commit.',
            "Recommend only what the proposal's files do not already do: read the file a fix concerns before you recommend it, and leave out anything it already says.",
            `Keep as questions only what truly needs the author, at most ${MAX_QUESTIONS}. Never ask again what the author passed over in chat; decide it.`,
            'Account for every finding marked open in openFindings. Put each thing the author must decide in one place only, even when several checkers raised it.',
            'Every choice is a proposal the author approves at review, so decide boldly.',
          ].join(' '),
          `## Standing authorizations\n\n${authorizations.trim() || '(none)'}`,
          renderGuidance(merge),
          await renderIntents(store, intents),
          `## File changes\n\n${fileChanges.map((c) => `- ${c.path} (intents: ${c.intentIds.join(', ') || 'none'})${c.rewritesVerbatim.length ? ' — rewrites verbatim author text' : ''}`).join('\n') || '(none)'}`,
          `## Agent notes\n\nContinuity: ${plan?.output.notes || '(none)'}${chapterPlanSaved()?.notes ? `\n\nContinuity, on the chapter plan: ${chapterPlanSaved()?.notes}` : ''}`,
          plannedImages.length ? `## Pictures planned\n\nMade when the author accepts, for about $${plannedUsd.toFixed(2)}:\n${plannedImages.map((p) => `- ${p.caption} (${p.path})`).join('\n')}${s.planned?.notes ? `\n\nPlanning notes: ${s.planned.notes}` : ''}` : '',
          renderEnsembles('Chapters written several ways and composed in this run', s.ensembles.filter((e) => s.composedNow.includes(e.path))),
          // 2026-12-05: a Project N chapter's notes from an early round said legal.md still needed a fix that a
          // later round made; carried unmarked, they had the Producer recommend it again in three rounds.
          renderEnsembles(
            'Chapters composed in an earlier round, carried over',
            s.ensembles.filter((e) => !s.composedNow.includes(e.path)),
            'Their notes describe the chapters and sauce as they were then; later rounds may already have done what they suggest. Check the files before acting on them.',
          ),
          s.sauceFromDraft.length ? `## Sauce updated to match the final draft\n\n${s.sauceFromDraft.join(', ')}` : '',
          `## Findings\n\n${findings.map((f, i) => `${i + 1}. [${f.agent}, ${f.severity}${f.resolved ? ', resolved' : ''}${isOpen(f) ? ', open' : ''}${f.escalated ? ', for the author' : ''}] ${f.text}${f.ruling ? ` (ruling: ${f.ruling})` : ''}`).join('\n') || '(none)'}`,
          `## Questions raised\n\n${questions.map((q) => `- ${q.text}`).join('\n') || '(none)'}`,
          // To tell a round that made what it was asked and found new things from one going in circles.
          asked.length ? `## Fixes this round was asked to make\n\nThe last round's recommendations. Check each against the files; count under repeated the ones you recommend again.\n\n${asked.join('\n\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      });
      return { output: r.output, model: r.model, consulted: r.consulted ?? null };
    };
    const summary = squash ? { output: squashAccount(s), consulted: null } : await memo('summary', SummaryRun, writeUpByProducer);

    const out = summary.output;
    log.info({ projectId: store.projectId, changes: fileChanges.length, findings: findings.length }, 'Merge round complete');
    return {
      createdAt: new Date().toISOString(),
      summary: out.summary,
      fileChanges,
      findings: withOpenFindings(findings, out),
      deferredIntentIds: s.deferred.map((d) => d.intentId),
      questions: out.questions.map((q) => ({ text: q.text, intentIds: keepIds(q.intentIds), ...(q.suggestion.trim() ? { suggestion: q.suggestion.trim() } : {}) })),
      decisions: out.decisions,
      proposedFixes: out.proposedFixes,
      fixesLevel: out.proposedFixes.length ? out.fixesLevel : 'none',
      repeatedFixes: asked.length ? Math.min(Math.max(out.repeated, 0), out.proposedFixes.length) : 0,
      ensembles: s.ensembles,
      sauceFromDraft: s.sauceFromDraft.map((p) => `${SAUCE_PREFIX}${p}`),
      runPath,
      earlierRuns: previous.length && cs.proposal ? [...cs.proposal.earlierRuns, cs.proposal.runPath] : [],
      traceId,
      intentIds: [...intentIds],
      webSources: s.webSources,
      // Voice compares the prose with these; nothing from them is copied into the draft.
      benchmarkRefs: (await activeCritics(store)).some((a) => a.name === 'voice') ? corpus.refs : [],
      images: pictures.images,
      plannedImages,
      plannedImagesUsd: plannedUsd,
      plannedImagesModel: plannedImages.length && pictureModel ? `${pictureModel.provider}/${pictureModel.model}` : '',
      consultations: summary.consulted ? [summary.consulted] : [],
      authorShare: fileChanges.filter((c) => c.kind === 'draft' && c.after).map((c) => ({ path: c.path, percent: overlapPercent(c.after, authorCorpus) })),
    };
  }
}

/**
 * A round's starting state: sauce and draft with the reviewed proposal's files carried over, and
 * its record of how carried chapters were composed (a chapter composed again replaces it).
 */
function seedState(previous: FileChange[], sauceBefore: FileMap, draftBefore: FileMap, reviewed?: Proposal): RoundState {
  const s: RoundState = {
    sauceAfter: { ...sauceBefore },
    sauceForMaterial: { ...sauceBefore },
    sauceIntents: {},
    writers: {},
    draftAfter: { ...draftBefore },
    draftMeta: {},
    ensembles: [...(reviewed?.ensembles ?? [])],
    composedNow: [],
    sauceFromDraft: (reviewed?.sauceFromDraft ?? []).map((p) => cleanPath(p.slice(SAUCE_PREFIX.length), 'sauce')),
    changedPaths: [],
    findings: [],
    editFindings: [],
    provenanceFindings: [],
    factFindings: [],
    questions: [],
    keptConflicts: [],
    planned: null,
    webSources: [],
    styleRules: [],
    deferred: [],
  };
  for (const c of previous) {
    const prefix = c.kind === 'draft' ? DRAFT_PREFIX : SAUCE_PREFIX;
    const path = cleanPath(c.path.slice(prefix.length), c.kind);
    s.writers[`${prefix}${path}`] = [...c.writtenBy];
    const files = c.kind === 'draft' ? s.draftAfter : s.sauceAfter;
    if (c.after === '') delete files[path];
    else files[path] = c.after;
    if (c.kind === 'draft') s.draftMeta[path] = { intentIds: c.intentIds, rewritesVerbatim: c.rewritesVerbatim };
    else s.sauceIntents[path] = c.intentIds;
  }
  s.sauceForMaterial = { ...s.sauceAfter };
  return s;
}
