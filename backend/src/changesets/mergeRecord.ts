import { hasRounds, MergeParametersSchema, type ChangeSet, type MergeChange, type MergeChangeText, type MergeParameters, type MergeRecord, type MergeSummary } from '@skai/shared';
import { MERGE_PARAMETERS } from '../projects/folders';
import { runningJob } from '../projects/jobs';
import type { ProjectStore } from '../projects/projectStore';
import { costSummary } from '../trace/tracer';
import { asIsIntents } from './asIs';
import { mergeReport } from './mergeReport';
import { actionsIn } from './mergeMoves';
import { passagesOf, unitsOf } from './passages';
import { patternsIn } from './patterns';
import { ChangeSetError, DEFAULT_PARAMETERS, mergeFacts, mergeStateOf, readPending, reviewIdOf, waitingIntents } from './service';
import { decisionsOf, nameOf, reviewOutcome } from './review';

/** The parameters the last merge started with, offered for the next. */
export async function savedParameters(store: ProjectStore): Promise<MergeParameters> {
  const raw = await store.readOptional(MERGE_PARAMETERS);
  const parsed = raw === null ? null : MergeParametersSchema.safeParse(JSON.parse(raw));
  return parsed?.success ? parsed.data : DEFAULT_PARAMETERS;
}

/** The record the page renders (shared/src/merge.ts): the state, what the author can do, and what to read. */
export async function mergeRecord(store: ProjectStore, cs: ChangeSet | null): Promise<MergeRecord> {
  const state = mergeStateOf(cs, store.projectId);
  const merge = cs?.merge;
  const proposal = cs?.proposal;
  const latestVersion = await store.latestVersion();
  const job = runningJob(store.projectId, 'merge');
  const spent = merge ? (await costSummary(store, await store.readMeta())).totalUsd - merge.startSpentUsd : 0;
  const reason = state === 'paused' ? (merge?.pause ?? null) : null;
  const approving = state === 'approving' && !!proposal && !!merge;

  const summary: MergeSummary | null =
    approving && proposal && merge
      ? {
          rounds: merge.round,
          costUsd: spent,
          seconds: Math.round(merge.seconds),
          ended: merge.ended,
          errors: merge.errors,
          changes: {
            chapters: proposal.fileChanges.filter((c) => c.kind === 'draft').length,
            sauceFiles: proposal.fileChanges.filter((c) => c.kind === 'sauce').length,
            pictures: proposal.images.filter((i) => i.changed).length + proposal.plannedImages.length,
          },
          decisions: proposal.decisions.length,
          picturesUsd: proposal.plannedImagesUsd,
        }
      : null;

  const intentSummary = new Map((cs?.intents ?? []).map((i) => [i.id, i.summary]));
  const changes: MergeChange[] = approving && proposal
    ? [...proposal.fileChanges]
        .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'draft' ? -1 : 1))
        .map((c) => {
          const ensemble = proposal.ensembles.find((e) => e.path === c.path);
          const share = proposal.authorShare.find((a) => a.path === c.path)?.percent ?? 0;
          return {
            path: c.path,
            kind: c.kind,
            name: nameOf(c),
            status: c.before === null ? 'new' : c.after === '' ? 'removed' : 'changed',
            notes: [
              ...(ensemble ? [`composed from ${ensemble.candidates.length} drafts`] : []),
              ...(proposal.sauceFromDraft.includes(c.path) ? ['added from the draft'] : []),
              ...(c.rewritesVerbatim.length ? ['rewrites your exact words'] : []),
              ...(share > 0 ? [`${share}% your wording`] : []),
            ],
            serves: c.intentIds.map((id) => intentSummary.get(id) ?? id),
            units: unitsOf(c),
          };
        })
    : [];

  const waiting = cs ? waitingIntents(cs) : [];
  return {
    state,
    latestVersion,
    waitingIntentIds: waiting.map((i) => i.id),
    asIsIntentIds: (await asIsIntents(store, waiting)).map((i) => i.id),
    includedIntentIds: merge?.intentIds ?? [],
    intents: cs?.intents ?? [],
    parameters: merge?.parameters ?? (await savedParameters(store)),
    guidance: (merge?.guidance ?? []).map((g) => ({ from: g.from, text: g.text })),
    reason,
    progress:
      state === 'running' && merge
        ? {
            label: job?.step ?? 'Starting',
            stage: job?.done ?? 0,
            stages: job?.total ?? 0,
            round: merge.round,
            rounds: hasRounds(merge.parameters.kind) ? merge.parameters.maxRounds : 1,
            spentUsd: spent,
            pausing: merge.pauseRequested,
          }
        : null,
    actions: actionsIn(state, mergeFacts(cs)),
    summary,
    account: approving && proposal ? proposal.summary : '',
    changes,
    review: approving && cs && proposal && merge ? { mergeId: reviewIdOf(merge), decisions: decisionsOf(proposal), answers: merge.review, outcome: reviewOutcome(proposal, merge.review, cs.baseVersion, merge.parameters.kind) } : null,
    report: approving && cs && proposal && merge ? await mergeReport(store, cs, proposal, merge) : [],
    notice: cs?.notice ?? '',
    needsAuthor: state === 'approving' || (state === 'paused' && reason?.owner === 'author'),
  };
}

/** The merge's record, read fresh. */
export async function currentMergeRecord(store: ProjectStore): Promise<MergeRecord> {
  return mergeRecord(store, await readPending(store));
}

/** One proposed change's text, for the author to read when they open it. */
export async function mergeChangeText(store: ProjectStore, path: string): Promise<MergeChangeText> {
  const proposal = (await readPending(store))?.proposal;
  const change = proposal?.fileChanges.find((c) => c.path === path);
  if (!proposal || !change) throw new ChangeSetError(`The merge has no change to ${path}`);
  return { change, passages: passagesOf(change), patterns: patternsIn(change), ensemble: proposal.ensembles.find((e) => e.path === path) ?? null };
}
