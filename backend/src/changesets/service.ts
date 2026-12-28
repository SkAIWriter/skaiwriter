import { randomUUID } from 'node:crypto';
import { ChangeSetSchema, FIX_LEVELS, hasRounds, type ChangeSet, type FixLevel, type Intent, type MergeParameters, type MergeRun, type MergeState, type Proposal } from '@skai/shared';
import { move, type MergeFacts } from './mergeMoves';
import type { ProjectStore } from '../projects/projectStore';
import { CHANGESET_ARCHIVE_DIR, MERGE_WORK, PENDING_CHANGESET, SAUCE_DIR, VERSION_CHANGESET, VERSION_DRAFT, VERSION_PROVENANCE, VERSION_SAUCE, versionDir } from '../projects/folders';
import { readAuthorizations, readDraft, readSauce, type FileMap } from '../projects/content';
import { buildProvenance, ensureProvenance, renderProvenance, writeAuthorship } from './provenance';
import { joinPath } from '../storage/types';
import { cancelJob, runningJob } from '../projects/jobs';
import { createLogger } from '../logger';
import { versionImageFiles } from '../projects/pictures';
import { withLock } from '../concurrency';
import { costSummary } from '../trace/tracer';

const log = createLogger('ChangeSets');

export class ChangeSetError extends Error {}

/** Logical path prefixes used in a proposal's file changes. */
export const DRAFT_PREFIX = `${VERSION_DRAFT}/`;
export const SAUCE_PREFIX = `${VERSION_SAUCE}/`;

/** What a merge starts from when the author has not chosen yet (spec §10.4). A budget is suggested from the estimate. */
export const DEFAULT_PARAMETERS: MergeParameters = { kind: 'full', proofread: 'whole', maxRounds: 3, stopAt: 'minor', budgetUsd: 25, stopWhenStuck: true, atEnd: 'wait' };

/** A merge runs as a background job (projects/jobs.ts); jobs live in memory only. */
export function isMerging(projectId: string): boolean {
  return runningJob(projectId, 'merge') !== null;
}

/**
 * Every read-modify-write of the pending change-set holds this lock, so chat, the canvas and a
 * running merge can't lose each other's change (review fault 1, 2026-12-05).
 */
export function withPending<T>(store: ProjectStore, fn: () => Promise<T>): Promise<T> {
  return withLock(`pending:${store.projectId}`, fn);
}

/** The intents the merge locked; with no merge, an older proposal's, or every active one. */
export function coveredIntentIds(cs: ChangeSet): Set<string> {
  return new Set(cs.merge?.intentIds ?? cs.proposal?.intentIds ?? cs.intents.filter((i) => !i.dropped).map((i) => i.id));
}

/** Active intents no merge has taken: all of them when no merge exists. They wait for the next merge. */
export function waitingIntents(cs: ChangeSet): Intent[] {
  const active = cs.intents.filter((i) => !i.dropped);
  if (!cs.merge) return active;
  const covered = new Set(cs.merge.intentIds);
  return active.filter((i) => !covered.has(i.id));
}

/** The merge has a finished round whose result the author could take, even if a later round stopped. */
export function hasResult(cs: ChangeSet | null): boolean {
  return !!cs?.proposal && cs.merge?.phase === 'merging';
}

/** How serious a proposal's open recommendations are; an older proposal never rated them, so they count as serious. */
export function levelOf(proposal: Proposal): FixLevel {
  return proposal.proposedFixes.length ? (proposal.fixesLevel ?? 'major') : 'none';
}

/**
 * Whether the Producer is done, stuck, or wants another round, limits aside. One answer for both
 * who ask: the engine between rounds, and the page's offer to go on with a bigger budget.
 *
 * Stuck: the round was asked for fixes and every one comes back again. New recommendations are
 * progress, however many: Circle Pond v0009 (2026-12-07) made both of round 1's moderate fixes,
 * found two new moderate ones, and was stopped as "2 moderate → 2 moderate" with a round left.
 */
export function producerWants(merge: MergeRun, proposal: Proposal): 'done' | 'stuck' | 'more' {
  if (!hasRounds(merge.parameters.kind)) return 'done';
  if (FIX_LEVELS.indexOf(levelOf(proposal)) <= FIX_LEVELS.indexOf(merge.parameters.stopAt)) return 'done';
  const before = merge.seen.at(-2);
  return merge.parameters.stopWhenStuck && before && before.fixes > 0 && proposal.repeatedFixes >= before.fixes ? 'stuck' : 'more';
}

/** What the page's offers depend on besides the state. */
export function mergeFacts(cs: ChangeSet | null): MergeFacts {
  const more = cs?.merge?.phase === 'merging' && cs.proposal ? producerWants(cs.merge, cs.proposal) === 'more' : false;
  return { hasResult: hasResult(cs), wantsMore: more };
}

/** One result's review: a merge that goes on for another round gets a new one, so an old page can't answer it. */
export function reviewIdOf(merge: MergeRun): string {
  return `${merge.id}-${merge.round}`;
}

/** The merge's rounds are over and it waits for approval. */
export function roundsEnded(cs: ChangeSet): boolean {
  return !!cs.merge && cs.merge.phase === 'merging' && cs.merge.ended !== '' && !!cs.proposal;
}

/**
 * The one state of "Merge your changes" (spec §10.4), from the saved merge and whether its job
 * runs. Nothing else works it out: the page shows it, and every move, the author's and the
 * engine's own, is checked against the move table from it.
 */
export function mergeStateOf(cs: ChangeSet | null, projectId: string): MergeState {
  const waiting = cs ? waitingIntents(cs).length > 0 : false;
  if (!cs?.merge) return waiting ? 'configuring' : 'not_merging';
  if (runningJob(projectId, 'merge')) return 'running';
  if (cs.merge.pause) return 'paused';
  if (roundsEnded(cs)) return 'approving';
  // A merge with no job and no pause stopped with the server; readPending records that as a pause.
  return 'paused';
}

function now(): string {
  return new Date().toISOString();
}

export async function readPending(store: ProjectStore): Promise<ChangeSet | null> {
  return withPending(store, async () => {
    const raw = await store.readOptional(PENDING_CHANGESET);
    if (raw === null) return null;
    const cs = ChangeSetSchema.parse(JSON.parse(raw));
    let healed = false;
    // A proposal from before merges had their own state (2026-12-06) is a merge waiting for approval.
    if (cs.proposal && !cs.merge) {
      cs.merge = {
        id: randomUUID().slice(0, 8),
        startedAt: cs.proposal.createdAt,
        intentIds: cs.proposal.intentIds ?? cs.intents.filter((i) => !i.dropped).map((i) => i.id),
        parameters: DEFAULT_PARAMETERS,
        guidance: [],
        round: 1,
        startSpentUsd: (await costSummary(store, await store.readMeta())).totalUsd,
        seconds: 0,
        pauseRequested: false,
        seen: [],
        errors: [],
        ended: 'This proposal was made before merges had their own page, so its cost and time are not counted here.',
        phase: 'merging',
        traceIds: cs.proposal.traceId ? [cs.proposal.traceId] : [],
        excluded: [],
        excludedRef: '',
        review: { changes: {}, decisions: {} },
      };
      healed = true;
    }
    // A merge whose job died with the server stops where it got to; its finished stages are saved.
    if (cs.merge && !cs.merge.pause && !roundsEnded(cs) && !isMerging(store.projectId)) {
      cs.merge.pause = {
        code: 'failed',
        owner: 'author',
        text: 'The merge stopped when SkAIWriter restarted. Resume it to go on from the last stage it finished.',
        detail: 'The server stopped while the merge was running; nothing it had finished is lost.',
        at: now(),
      };
      cs.merge.pauseRequested = false;
      healed = true;
    }
    if (healed) await writePending(store, cs);
    return cs;
  });
}

/** Write the pending change-set; hold `withPending` around the read that came before. */
export async function writePending(store: ProjectStore, cs: ChangeSet): Promise<void> {
  cs.updatedAt = now();
  await store.writeAssistant(PENDING_CHANGESET, `${JSON.stringify(cs, null, 2)}\n`);
}

/** Read, change and write the pending change-set under the lock; throws when there is none. */
export async function updatePending(store: ProjectStore, change: (cs: ChangeSet) => void | Promise<void>): Promise<ChangeSet> {
  return withPending(store, async () => {
    const cs = await readPending(store);
    if (!cs) throw new ChangeSetError('There is nothing to merge yet');
    await change(cs);
    await writePending(store, cs);
    return cs;
  });
}

export async function ensurePending(store: ProjectStore): Promise<ChangeSet> {
  return withPending(store, async () => {
    const existing = await readPending(store);
    if (existing) return existing;
    const cs: ChangeSet = {
      id: randomUUID(),
      createdAt: now(),
      updatedAt: now(),
      baseVersion: await store.latestVersion(),
      intents: [],
      comments: [],
      rejected: [],
      notice: '',
    };
    await writePending(store, cs);
    return cs;
  });
}

/**
 * The author changed what a merge locked (spec §10.4): the agents' work is put away, a copy
 * archived, and the merge is gone, so the page returns to Configuring with every intent kept.
 * A running merge is cancelled. `notice` says why, until the next merge starts.
 */
export async function putAwayMerge(store: ProjectStore, cs: ChangeSet, on: 'abandon' | 'intents_changed', notice: string): Promise<void> {
  // The move table has this move from every state a merge can be in; a state it doesn't allow it from is refused.
  if (cs.merge) move(mergeStateOf(cs, store.projectId), on, true);
  if (cs.merge || cs.proposal) {
    const at = now();
    await store.writeAssistant(joinPath(CHANGESET_ARCHIVE_DIR, `${cs.createdAt.slice(0, 10)}-${cs.id}-put-away-${at.replace(/[:.]/g, '-')}.json`), `${JSON.stringify({ ...cs, updatedAt: at }, null, 2)}\n`);
  }
  const job = runningJob(store.projectId, 'merge');
  if (job) cancelJob(store.projectId, job.id);
  if (await store.exists(MERGE_WORK)) await store.removeAssistant(MERGE_WORK);
  cs.merge = undefined;
  cs.proposal = undefined;
  cs.comments = [];
  cs.rejected = [];
  cs.notice = notice;
}

export type NewIntent = Omit<Intent, 'id' | 'createdAt' | 'dropped' | 'webSources' | 'imagesOnly' | 'material'> & { webSources?: Intent['webSources']; imagesOnly?: boolean; material?: string[] };

/** A new intent from what was captured, with its id and time. */
export function makeIntent(i: NewIntent): Intent {
  return { ...i, webSources: i.webSources ?? [], imagesOnly: i.imagesOnly ?? false, material: i.material ?? [], id: randomUUID().slice(0, 8), createdAt: now(), dropped: false };
}

export async function addIntents(store: ProjectStore, intents: NewIntent[]): Promise<Intent[]> {
  if (!intents.length) return [];
  return withPending(store, async () => {
    const cs = await ensurePending(store);
    // New intents wait for the next merge; only replacing one a merge locked restarts it.
    const locked = new Set(cs.merge?.intentIds ?? []);
    let changedLocked = '';
    const added: Intent[] = [];
    for (const i of intents) {
      const intent = makeIntent(i);
      // A second canvas edit of the same file replaces the first; the author/ copy of both stays.
      if (intent.source === 'canvas' && intent.path) {
        const prior = cs.intents.findIndex((x) => x.source === 'canvas' && x.path === intent.path && !x.dropped);
        const old = cs.intents[prior];
        if (old) {
          intent.id = old.id;
          if (locked.has(old.id)) changedLocked = old.summary;
          cs.intents.splice(prior, 1, intent);
          added.push(intent);
          continue;
        }
      }
      cs.intents.push(intent);
      added.push(intent);
    }
    if (changedLocked) await putAwayMerge(store, cs, 'intents_changed', `You changed “${changedLocked}”, which the merge was working on, so its work was put away. Your intents are all here; start the merge again when you're ready.`);
    await writePending(store, cs);
    return added;
  });
}

/** Take an intent out (or bring it back). Taking out one a merge locked restarts the merge (spec §10.4). */
export async function setIntentDropped(store: ProjectStore, intentId: string, dropped: boolean): Promise<ChangeSet> {
  return updatePending(store, async (cs) => {
    const intent = cs.intents.find((i) => i.id === intentId);
    if (!intent) throw new ChangeSetError('No such intent');
    intent.dropped = dropped;
    if (cs.merge?.intentIds.includes(intent.id)) {
      await putAwayMerge(store, cs, 'intents_changed', `You took out “${intent.summary}”, which the merge was working on, so its work was put away. Start the merge again when you're ready.`);
    }
  });
}

/** How a request for the Producer's recommended fixes starts; older change-sets are recognised by it. */
export const FIXES_PREFIX = 'Apply these fixes:';

export function fixesRequest(proposal: Proposal): string {
  return `${FIXES_PREFIX}\n${proposal.proposedFixes.map((f) => `- ${f}`).join('\n')}`;
}

async function archive(store: ProjectStore, cs: ChangeSet): Promise<void> {
  await store.writeAssistant(joinPath(CHANGESET_ARCHIVE_DIR, `${cs.createdAt.slice(0, 10)}-${cs.id}.json`), `${JSON.stringify(cs, null, 2)}\n`);
  await store.removeAssistant(PENDING_CHANGESET);
  if (await store.exists(MERGE_WORK)) await store.removeAssistant(MERGE_WORK);
}

/** The pending change-set, if its proposal can be committed now; otherwise why not. */
export async function acceptable(store: ProjectStore): Promise<ChangeSet & { proposal: Proposal }> {
  const cs = await readPending(store);
  if (!cs?.proposal) throw new ChangeSetError('There is no proposal to accept. Run a merge first.');
  const latest = await store.latestVersion();
  if (latest !== cs.baseVersion && (await savedAs(store, cs)) === null) {
    throw new ChangeSetError(`The draft moved from v${cs.baseVersion} to v${latest} since this merge (a snapshot was restored). Abandon this merge and start a new one.`);
  }
  return { ...cs, proposal: cs.proposal };
}

/** The draft the proposal would commit: the base version with its draft changes applied. */
export async function proposedDraft(store: ProjectStore, cs: ChangeSet & { proposal: Proposal }): Promise<FileMap> {
  const draft: FileMap = { ...(await readDraft(store, cs.baseVersion)).files };
  for (const change of cs.proposal.fileChanges.filter((c) => c.kind === 'draft')) {
    const rel = change.path.slice(DRAFT_PREFIX.length);
    if (change.after === '') delete draft[rel];
    else draft[rel] = change.after;
  }
  return draft;
}

/**
 * Commit the proposal: update sauce, write the next version folder with the draft and the
 * matching sauce, and archive the change-set (spec §7.4). Its pictures must all exist by now
 * (the accept stage makes planned ones). Intents the merge did not take start the next change-set.
 */
export async function commitProposal(store: ProjectStore, cs: ChangeSet & { proposal: Proposal }): Promise<number> {
  return withPending(store, async () => {
    const latest = cs.baseVersion;
    // A squash hands back intents that change the story: they wait for a full merge, like intents no merge took.
    const deferred = new Set(cs.proposal.deferredIntentIds);
    const waiting = [...waitingIntents(cs), ...cs.intents.filter((i) => !i.dropped && deferred.has(i.id))];
    cs.intents = cs.intents.filter((i) => !waiting.includes(i));

    // Saved before a crash, but the change-set was not archived: finish what the commit started.
    const saved = await savedAs(store, cs);
    if (saved !== null) {
      await archive(store, { ...cs, committedVersion: saved });
      await carryForward(store, waiting);
      return saved;
    }

    // A proposal with no file or picture changes closes the change-set without an identical new version.
    if (!cs.proposal.fileChanges.length && !cs.proposal.images.some((i) => i.changed)) {
      cs.committedVersion = latest;
      cs.updatedAt = now();
      await archive(store, cs);
      await carryForward(store, waiting);
      return latest;
    }

    for (const change of cs.proposal.fileChanges.filter((c) => c.kind === 'sauce')) {
      const rel = change.path.slice(SAUCE_PREFIX.length);
      if (change.after === '') await store.removeAssistant(joinPath(SAUCE_DIR, rel));
      else await store.writeAssistant(joinPath(SAUCE_DIR, rel), change.after);
    }
    const draft = await proposedDraft(store, cs);

    const next = await saveVersion(store, cs, draft, await versionImageFiles(store, cs.proposal.images));
    await archive(store, cs);
    await carryForward(store, waiting);
    return next;
  });
}

/** Write the version after the change-set's base: this draft, the live sauce, the pictures and the records of how it was made. */
export async function saveVersion(store: ProjectStore, cs: ChangeSet, draft: FileMap, images: Record<string, Uint8Array>): Promise<number> {
  const next = cs.baseVersion + 1;
  cs.committedVersion = next;
  cs.updatedAt = now();
  const files: FileMap = { [VERSION_CHANGESET]: `${JSON.stringify(cs, null, 2)}\n` };
  for (const [rel, content] of Object.entries(draft)) files[joinPath(VERSION_DRAFT, rel)] = content;
  for (const [rel, content] of Object.entries(await readSauce(store))) files[joinPath(VERSION_SAUCE, rel)] = content;

  // The provenance record goes in with the version; older versions get theirs first, so the chain is whole.
  await ensureProvenance(store, cs.baseVersion).catch((err: unknown) => log.warn({ err }, 'Could not rebuild older provenance records'));
  const content: FileMap = Object.fromEntries(Object.entries(files).filter(([rel]) => rel !== VERSION_CHANGESET));
  files[VERSION_PROVENANCE] = renderProvenance(
    await buildProvenance(store, { cs, version: next, committedAt: cs.updatedAt, content, delegations: await readAuthorizations(store), reconstructed: false }),
  );
  // The version, its pictures included, appears all at once (review fault 2).
  await store.writeVersion(next, files, images);
  await writeAuthorship(store, next).catch((err: unknown) => log.warn({ err, version: next }, 'Could not write the authorship report'));
  return next;
}

/**
 * The version this change-set was already saved as, when a commit wrote it and then stopped
 * (a crash or restart) before archiving the change-set; null when it was not saved.
 */
async function savedAs(store: ProjectStore, cs: ChangeSet): Promise<number | null> {
  const next = cs.baseVersion + 1;
  const raw = await store.readOptional(joinPath(versionDir(next), VERSION_CHANGESET));
  if (raw === null) return null;
  const saved = ChangeSetSchema.safeParse(JSON.parse(raw));
  return saved.success && saved.data.id === cs.id ? next : null;
}

/** Intents the committed proposal didn't cover start the next change-set. */
async function carryForward(store: ProjectStore, intents: Intent[]): Promise<void> {
  if (!intents.length) return;
  const cs = await ensurePending(store);
  cs.intents.push(...intents);
  await writePending(store, cs);
}
