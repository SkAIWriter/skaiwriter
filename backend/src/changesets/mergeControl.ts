import { requireSetUp } from './previousBook';
import { randomUUID } from 'node:crypto';
import { requireModelKey } from '../agents/modelKey';
import { hasRounds,
  versionName,
  type ChangeSet,
  type MergeActionRequest,
  type MergeEstimate,
  type MergeParameters,
  type MergeRecord,
  type MergeReviewPatch,
  type MergeRun,
  type Proposal,
} from '@skai/shared';
import { BudgetExceededError } from '../agents/runner';
import { MergePauseSignal, pauseFor } from './mergePause';
import { createLogger } from '../logger';
import { JobCancelledError, currentJob, runningJob, startJob } from '../projects/jobs';
import type { ProjectStore } from '../projects/projectStore';
import { costSummary } from '../trace/tracer';
import { acceptStage, picturesToMake } from './accept';
import { asIsIntents } from './asIs';
import { forgetPlan, runRound } from './merge';
import { estimateMerge } from './mergeEstimate';
import { move } from './mergeMoves';
import { applyLearned, forget, learn, patternsIn } from './patterns';
import { mergeRecord, savedParameters } from './mergeRecord';
import { unitsOf } from './passages';
import { decisionsOf, exclusionsOf, nameOf, reviewText } from './review';
import { MERGE_PARAMETERS, MERGE_WORK } from '../projects/folders';
import { acceptable, ChangeSetError, ensurePending, fixesRequest, hasResult, levelOf, mergeFacts, mergeStateOf, producerWants, reviewIdOf, putAwayMerge, readPending, updatePending, waitingIntents, withPending, writePending } from './service';

const log = createLogger('Merge');

/**
 * "Merge your changes" (spec §10.4): what the author can do to the one merge, and the job that
 * runs it. Every action is checked against the move table (mergeMoves.ts) before anything
 * changes; the record (mergeRecord.ts) is what the page sees afterwards. A merge is always
 * automatic: it runs rounds until the Producer's recommendations are minor enough, or a limit
 * the author set is reached, then waits for approval (or accepts, when asked and nothing is open).
 */
export async function performMergeAction(store: ProjectStore, req: MergeActionRequest): Promise<MergeRecord> {
  await requireSetUp(store);
  await withPending(store, async () => {
    const cs = await readPending(store);
    const from = mergeStateOf(cs, store.projectId);
    // The table decides; this throws for a move it doesn't have (e.g. resuming a merge that isn't paused).
    move(from, req.action, !!cs && waitingIntents(cs).length > 0);
    const kind = (req.parameters ?? cs?.merge?.parameters ?? (await savedParameters(store))).kind;
    if (kind !== 'as-is' && (req.action === 'start' || req.action === 'resume' || req.action === 'continue')) requireModelKey();
    switch (req.action) {
      case 'start':
        return start(store, req);
      case 'pause':
        return pause(store);
      case 'resume':
        return resume(store, req.parameters);
      case 'abandon':
        return abandon(store);
      case 'accept':
        return accept(store);
      case 'continue':
        return continueMerge(store, req.parameters);
      case 'take_result':
        return takeResult(store);
    }
  });
  return mergeRecord(store, await readPending(store));
}

/** What the action would likely cost, shown before the author clicks (spec §11). */
export async function estimateAction(store: ProjectStore, req: Pick<MergeActionRequest, 'action' | 'intentIds' | 'parameters'>): Promise<MergeEstimate> {
  const meta = await store.readMeta();
  const spent = (await costSummary(store, meta)).totalUsd;
  const cs = await readPending(store);
  if (req.action === 'accept') {
    const proposal = cs?.proposal;
    const { usd } = proposal ? await picturesToMake(store, proposal.plannedImages, proposal.plannedImagesModel) : { usd: 0 };
    return { likelyUsd: usd, mostUsd: usd, suggestedBudgetUsd: 0, exceedsCap: spent + usd > meta.budget.capUsd, calls: 0 };
  }
  const parameters = req.parameters ?? cs?.merge?.parameters ?? (await savedParameters(store));
  const round = await estimateMerge(store, req.intentIds, parameters);
  const likely = round.likelyUsd ?? round.usd;
  // The budget covers the whole merge: what it has spent already, and the rounds still to run.
  const sofar = cs?.merge && req.action !== 'start' ? spent - cs.merge.startSpentUsd : 0;
  // Continuing buys one more round; the author can give more.
  const rounds = req.action === 'continue' || !hasRounds(parameters.kind) ? 1 : req.action === 'resume' ? Math.max(1, parameters.maxRounds - (cs?.merge?.round ?? 1) + 1) : parameters.maxRounds;
  return {
    likelyUsd: likely,
    mostUsd: round.usd,
    suggestedBudgetUsd: Math.max(1, Math.ceil(sofar + likely * rounds * 1.25)),
    exceedsCap: round.exceedsCap,
    calls: round.calls,
  };
}


/* ------------------------------------------------------------------ */
/* The actions                                                         */
/* ------------------------------------------------------------------ */

async function start(store: ProjectStore, req: MergeActionRequest): Promise<void> {
  const parameters = req.parameters ?? (await savedParameters(store));
  const estimate = await estimateMerge(store, req.intentIds, parameters);
  if (estimate.exceedsCap) throw new BudgetExceededError("One round of this merge could pass the project's spend cap. Raise the cap in the project settings, or include fewer intents.");
  const spent = (await costSummary(store, await store.readMeta())).totalUsd;
  const baseVersion = await store.latestVersion();
  const guidance = await guidanceNote(store, req.guidance);
  await updatePending(store, async (cs) => {
    const all = waitingIntents(cs);
    const waiting = parameters.kind === 'as-is' ? await asIsIntents(store, all) : all;
    if (parameters.kind === 'as-is' && (!waiting.length || req.intentIds?.some((id) => all.some((i) => i.id === id) && !waiting.some((i) => i.id === id)))) {
      throw new ChangeSetError('Only your own edits of the current version can be saved as they are. Chat requests, uploads and edits of an older version need a full merge or a squash.');
    }
    const chosen = req.intentIds ? waiting.filter((i) => req.intentIds?.includes(i.id)) : waiting;
    if (!chosen.length) throw new ChangeSetError('Choose at least one intent to merge.');
    const unknown = (req.intentIds ?? []).filter((id) => !waiting.some((i) => i.id === id));
    if (unknown.length) throw new ChangeSetError(`These intents are not waiting to merge: ${unknown.join(', ')}`);
    cs.merge = {
      id: randomUUID().slice(0, 8),
      startedAt: new Date().toISOString(),
      intentIds: chosen.map((i) => i.id),
      parameters,
      guidance: guidance ? [guidance] : [],
      round: 1,
      startSpentUsd: spent,
      seconds: 0,
      pauseRequested: false,
      seen: [],
      errors: [],
      ended: '',
      phase: 'merging',
      traceIds: [],
      excluded: [],
      excludedRef: '',
      review: { changes: {}, decisions: {} },
    };
    cs.baseVersion = baseVersion;
    cs.notice = '';
    cs.comments = [];
    cs.proposal = undefined;
  });
  await store.writeAssistant(MERGE_PARAMETERS, `${JSON.stringify(parameters, null, 2)}\n`);
  launch(store);
}

async function pause(store: ProjectStore): Promise<void> {
  await updatePending(store, (cs) => {
    if (cs.merge) cs.merge.pauseRequested = true;
  });
}

/** Go on from where it stopped; a resumed merge pays nothing again for finished stages. */
export async function resume(store: ProjectStore, parameters?: MergeParameters): Promise<void> {
  const total = (await costSummary(store, await store.readMeta())).totalUsd;
  await updatePending(store, (cs) => {
    const merge = cs.merge;
    if (!merge?.pause) throw new ChangeSetError('The merge is not paused');
    // A merge at its budget goes on only with a bigger one: resumed as it is, it would pay for one more stage and pause again.
    const spent = total - merge.startSpentUsd;
    const budget = (parameters ?? merge.parameters).budgetUsd;
    if (merge.pause.code === 'budget' && budget <= spent) {
      throw new ChangeSetError(`The merge has spent $${spent.toFixed(2)}, and its budget is $${budget.toFixed(2)}. Give it a budget above what it has spent to go on, or abandon it.`);
    }
    // Problems it met and got past: a service, the connection, a failure. A question or a pause of the author's own isn't one.
    if (merge.pause.owner === 'outside' || merge.pause.code === 'failed') merge.errors.push(`Paused: ${merge.pause.text}`);
    if (parameters) merge.parameters = parameters;
    merge.pause = undefined;
    merge.pauseRequested = false;
  });
  launch(store);
}

async function abandon(store: ProjectStore): Promise<void> {
  await updatePending(store, async (cs) => {
    await putAwayMerge(store, cs, 'abandon', "You abandoned the merge. The agents' work is put away (a copy is archived), and your intents are all here.");
  });
}

/** Save the version as the author reviewed it: what they rejected and decided is already on the merge (`saveReview`). */
async function accept(store: ProjectStore): Promise<void> {
  const ok = await acceptable(store);
  const review = ok.merge?.review ?? { changes: {}, decisions: {} };
  const said = reviewText(ok.proposal, review, ok.baseVersion);
  const authorRef = said ? await store.recordAuthorInput('chat', 'merge-review', said) : '';
  await updatePending(store, (cs) => {
    if (!cs.merge || !cs.proposal) throw new ChangeSetError('There is no merge to accept');
    // The rejected changes leave the proposal when the version is saved (accept.ts), not now: an
    // accept that pauses and is then abandoned must leave no "redo" intents for work never saved.
    cs.merge.excluded = exclusionsOf(cs.proposal, review);
    cs.merge.excludedRef = authorRef;
    cs.merge.phase = 'accepting';
  });
  launch(store);
}

/** A merge stopped in a later round: leave that round and take the last one it finished to approval. */
async function takeResult(store: ProjectStore): Promise<void> {
  await updatePending(store, (cs) => {
    if (!cs.merge || !hasResult(cs)) throw new ChangeSetError('The merge has not finished a round yet, so there is no result to review.');
    const stopped = cs.merge.round;
    cs.merge.round = Math.max(1, stopped - 1);
    cs.merge.ended = `Stopped in round ${stopped}; this is the result of round ${cs.merge.round}.`;
    cs.merge.pause = undefined;
    cs.merge.pauseRequested = false;
    // What the stopped round was asked to do never happened, so the version's record must not list it.
    cs.comments = cs.comments.filter((c) => c.from !== 'fixes');
  });
  if (await store.exists(MERGE_WORK)) await store.removeAssistant(MERGE_WORK);
}

/** A limit stopped the merge while the Producer wanted another round, and the author pays for it: the same rounds go on. */
async function continueMerge(store: ProjectStore, parameters?: MergeParameters): Promise<void> {
  const total = (await costSummary(store, await store.readMeta())).totalUsd;
  const round = await estimateMerge(store);
  const next = round.likelyUsd ?? round.usd;
  await updatePending(store, (cs) => {
    const { merge, proposal } = cs;
    if (!merge || !proposal || !mergeFacts(cs).wantsMore) throw new ChangeSetError('The Producer does not want another round, so there is nothing to continue.');
    const p = parameters ?? merge.parameters;
    const spent = total - merge.startSpentUsd;
    // The rule that ends the rounds (`roundOutcome`): below this it would stop again at once.
    if (spent + next > p.budgetUsd) {
      throw new ChangeSetError(`The merge has spent $${spent.toFixed(2)}, and another round is about $${next.toFixed(2)}. Give it a budget of at least $${(Math.ceil((spent + next) * 100) / 100).toFixed(2)} to go on.`);
    }
    askNextRound(cs, merge, proposal);
    // The author was about to review a result, so the new one waits for them too, even in a merge set to accept by itself.
    merge.parameters = { ...p, maxRounds: Math.max(p.maxRounds, merge.round), atEnd: 'wait' };
    merge.ended = '';
    merge.pauseRequested = false;
    // It was about the result this round replaces.
    merge.review = { changes: {}, decisions: {} };
  });
  launch(store);
}

/** Keep what the author decides as they review a finished merge (spec §10.4), so they can leave and come back. */
export async function saveReview(store: ProjectStore, patch: MergeReviewPatch): Promise<MergeRecord> {
  const cs = await updatePending(store, (c) => {
    if (mergeStateOf(c, store.projectId) !== 'approving' || !c.merge || !c.proposal || reviewIdOf(c.merge) !== patch.mergeId) {
      throw new ChangeSetError('This merge is no longer waiting for your review.');
    }
    const keep = <T>(into: Record<string, T>, more: Record<string, T | null> | undefined, known: Set<string>) => {
      for (const [id, value] of Object.entries(more ?? {})) {
        if (!known.has(id)) throw new ChangeSetError(`The merge has nothing to decide called ${id}`);
        if (value === null) delete into[id];
        else into[id] = value;
      }
    };
    const open = decisionsOf(c.proposal);
    for (const [id, a] of Object.entries(patch.decisions ?? {})) {
      if (a?.choice === 'tell' && !a.text.trim()) throw new ChangeSetError('Say what the Producer should do.');
      if (a?.choice === 'suggested' && !open.find((d) => d.id === id)?.suggestion) throw new ChangeSetError('Nothing was suggested for this, so say what to do.');
    }
    const { review } = c.merge;
    keep(review.changes, patch.changes, new Set(c.proposal.fileChanges.flatMap(unitsOf)));
    keep(review.decisions, patch.decisions, new Set(open.map((d) => d.id)));
    if (patch.learn) {
      const patterns = Object.assign({}, ...c.proposal.fileChanges.map(patternsIn)) as ReturnType<typeof patternsIn>;
      for (const [id, v] of Object.entries(patch.changes ?? {})) if (v) review.learned = learn(review.learned, patterns[id] ?? [], v.accept);
    }
    if (patch.forget) review.learned = forget(review.learned, patch.forget);
    if (patch.learn || patch.forget) applyLearned(c.proposal, review);
  });
  return mergeRecord(store, cs);
}

/** The Producer brings the author's answer from the chat into a merge it paused, and resumes it when the author settled it (spec §10.4). */
export async function answerFromChat(store: ProjectStore, answer: string, authorRef: string, resumeNow: boolean): Promise<boolean> {
  let resumed = false;
  await withPending(store, async () => {
    const cs = await readPending(store);
    if (!cs?.merge?.pause || cs.merge.pause.code !== 'producer_decision' || !answer.trim()) return;
    await updatePending(store, (c) => {
      c.merge?.guidance.push({ at: new Date().toISOString(), text: answer.trim(), authorRef, from: 'producer' });
    });
    // The plan is made again with the answer; until there is one, the saved plan and question stand.
    await forgetPlan(store);
    if (resumeNow) {
      move(mergeStateOf(cs, store.projectId), 'resume', waitingIntents(cs).length > 0);
      await resume(store);
      resumed = true;
    }
  });
  return resumed;
}

/** The author's note of guidance for this merge, kept as author input. */
async function guidanceNote(store: ProjectStore, text: string | undefined): Promise<MergeRun['guidance'][number] | null> {
  const t = text?.trim();
  if (!t) return null;
  return { at: new Date().toISOString(), text: t, authorRef: await store.recordAuthorInput('chat', 'merge-guidance', `${t}\n`), from: 'author' };
}

/* ------------------------------------------------------------------ */
/* The job                                                             */
/* ------------------------------------------------------------------ */

/** Run the merge as a background job; the record shows it as Running until the job ends. */
function launch(store: ProjectStore): void {
  if (runningJob(store.projectId, 'merge')) throw new ChangeSetError('A merge is already running');
  const job = startJob(store.projectId, { kind: 'merge', label: 'Merge your changes' }, () => drive(store));
  log.info({ projectId: store.projectId, job: job.id }, 'Merge running');
}

/** The current merge, or null once it is gone (abandoned, or its intents changed). */
async function current(store: ProjectStore, mergeId: string): Promise<(ChangeSet & { merge: MergeRun }) | null> {
  const cs = await readPending(store);
  return cs?.merge?.id === mergeId ? { ...cs, merge: cs.merge } : null;
}

/** The job: rounds until the merge waits for approval, then (on accept) the last stage. It never throws: how it stopped is written on the merge. */
async function drive(store: ProjectStore): Promise<void> {
  const first = await readPending(store);
  const mergeId = first?.merge?.id;
  if (!mergeId) return;
  const started = Date.now();
  try {
    for (;;) {
      const cs = await current(store, mergeId);
      if (!cs) return;
      if (cs.merge.phase === 'accepting') {
        const version = await acceptStage(store, () => between(store, mergeId));
        // The engine's own moves go through the move table too, so it and `mergeStateOf` can't drift apart.
        move(mergeStateOf(cs, store.projectId), 'saved', false);
        // The change-set is archived with the version; the next one starts with what waits, and says so.
        await withPending(store, async () => {
          const next = await ensurePending(store);
          const waiting = next.intents.some((i) => !i.dropped) ? ' Your intents for the next merge are waiting.' : '';
          next.notice = version === cs.baseVersion ? `Nothing changed, so no new version was saved.${waiting}` : `Saved as ${versionName(version)}.${waiting}`;
          await writePending(store, next);
        });
        return;
      }
      const proposal = await runRound(store, { cs, between: (at) => between(store, mergeId, at) });
      if ((await afterRound(store, mergeId, proposal, started)) === 'stop') return;
    }
  } catch (err) {
    if (err instanceof JobCancelledError || currentJob()?.signal.aborted) {
      // Cancelling from the Tasks menu is the same as abandoning (spec §10.4).
      await updatePending(store, async (cs) => {
        if (cs.merge?.id === mergeId) await putAwayMerge(store, cs, 'abandon', "You cancelled the merge. The agents' work is put away (a copy is archived), and your intents are all here.");
      }).catch(() => undefined);
      return;
    }
    const pause = pauseFor(err, runningJob(store.projectId, 'merge')?.step ?? '');
    if (pause.code === 'failed') log.error({ err, projectId: store.projectId }, 'Merge stopped');
    else log.warn({ projectId: store.projectId, code: pause.code, detail: pause.detail }, 'Merge paused');
    await updatePending(store, (cs) => {
      if (cs.merge?.id !== mergeId) return;
      move(mergeStateOf(cs, store.projectId), 'paused', true);
      cs.merge.pause = { ...pause, at: new Date().toISOString() };
      cs.merge.pauseRequested = false;
      cs.merge.seconds += (Date.now() - started) / 1000;
    }).catch((e: unknown) => log.error({ err: e }, 'Could not record the pause'));
  }
}

/**
 * After each stage: stop here when the author asked to pause, or when the merge has reached its
 * budget. Not for the budget when only the Producer's write-up is left: Project N's first merge
 * (2026-12-06) paused at $47.37 of $47 with that one call to go, and everything else paid for.
 */
async function between(store: ProjectStore, mergeId: string, at = { onlyWriteUpLeft: false }): Promise<void> {
  const cs = await current(store, mergeId);
  if (!cs) throw new JobCancelledError();
  if (cs.merge.pauseRequested) {
    throw new MergePauseSignal({ code: 'author_paused', owner: 'author', text: 'You paused the merge. Resume it to go on from here; nothing it finished is paid for again.', detail: `It stopped at the end of: ${runningJob(store.projectId, 'merge')?.step ?? 'a stage'}` });
  }
  const spent = (await costSummary(store, await store.readMeta())).totalUsd - cs.merge.startSpentUsd;
  if (budgetReached(cs.merge.parameters, spent, at)) {
    throw new MergePauseSignal({
      code: 'budget',
      owner: 'author',
      text: `The merge has spent $${spent.toFixed(2)} of its $${cs.merge.parameters.budgetUsd.toFixed(2)} budget. Resume with a bigger budget to go on, or abandon it.`,
      detail: `Spent since it started: $${spent.toFixed(4)}`,
    });
  }
}

/** The merge has spent its budget and must stop for a bigger one; never with only the write-up left to pay for. */
export function budgetReached(parameters: MergeParameters, spentUsd: number, at: { onlyWriteUpLeft: boolean }): boolean {
  return spentUsd >= parameters.budgetUsd && !at.onlyWriteUpLeft;
}

/** What comes after a round: another round, approval, or accepting by itself. With why, in plain words. */
export async function roundOutcome(o: { merge: MergeRun; proposal: Proposal; spentUsd: number; nextRoundUsd: () => Promise<number> }): Promise<{ next: 'again' | 'approve' | 'accept'; ended: string }> {
  const { merge, proposal } = o;
  const p = merge.parameters;
  const level = levelOf(proposal);
  const wants = producerWants(merge, proposal);
  if (p.kind === 'as-is') {
    // Nothing for the author to review: every word is theirs. A picture that would go missing still stops for them.
    const open = proposal.findings.some((f) => f.escalated && !f.resolved);
    return open ? { next: 'approve', ended: 'Your edits are ready, but something about the pictures needs you first.' } : { next: 'accept', ended: 'Your edits are being saved as they are.' };
  }
  if (p.kind === 'squash') return { next: 'approve', ended: 'Your edits are in and the chapters are proofread. Nothing is saved until you have reviewed it.' };
  const rounds = `${merge.round} round${merge.round === 1 ? '' : 's'}`;
  if (wants === 'done') {
    const left = level === 'none' ? 'no recommendations are left' : `the recommendations left are ${level}`;
    if (p.atEnd === 'wait') return { next: 'approve', ended: `Done after ${rounds}: ${left}.` };
    const needsYou = [
      ...(proposal.questions.length ? [`the Producer has ${proposal.questions.length} question${proposal.questions.length === 1 ? '' : 's'}`] : []),
      ...(proposal.findings.some((f) => f.escalated && !f.resolved) ? ['the checkers sent something to you'] : []),
    ];
    if (needsYou.length) return { next: 'approve', ended: `Done after ${rounds}: ${left}, but ${needsYou.join(' and ')}, so it waits for you instead of accepting.` };
    return { next: 'accept', ended: `Done after ${rounds}: ${left}, so it is being accepted, as you asked.` };
  }
  if (wants === 'stuck') {
    const asked = merge.seen.at(-2)?.fixes ?? 0;
    return {
      next: 'approve',
      ended: `Stopped after ${rounds} because it stopped improving: it was asked for ${asked} fix${asked === 1 ? '' : 'es'}, and ${proposal.repeatedFixes === 1 ? 'it is' : 'all of them are'} recommended again.`,
    };
  }
  if (merge.round >= p.maxRounds) return { next: 'approve', ended: `Stopped after ${rounds}, the most you allowed: the recommendations left are still ${level}.` };
  const next = await o.nextRoundUsd();
  if (o.spentUsd + next > p.budgetUsd) {
    return { next: 'approve', ended: `Stopped after ${rounds} to stay in budget: spent $${o.spentUsd.toFixed(2)} of $${p.budgetUsd.toFixed(2)}, and another round is about $${next.toFixed(2)}.` };
  }
  return { next: 'again', ended: '' };
}

/**
 * Set up the next round. It asks for this round's recommendations only: earlier rounds' are done,
 * or are in this list again. Left in, round 3 of Project N's first merge was asked for round 1's 14 as well.
 */
function askNextRound(cs: ChangeSet, merge: MergeRun, proposal: Proposal): void {
  cs.comments = cs.comments.filter((x) => x.from !== 'fixes');
  cs.comments.push({ at: new Date().toISOString(), from: 'fixes', text: fixesRequest(proposal) });
  merge.round += 1;
}

/** Save the round's proposal and decide what comes next. */
async function afterRound(store: ProjectStore, mergeId: string, proposal: Proposal, started: number): Promise<'again' | 'stop'> {
  const spent = (await costSummary(store, await store.readMeta())).totalUsd;
  let next: 'again' | 'approve' | 'accept' = 'approve';
  await updatePending(store, async (cs) => {
    const merge = cs.merge;
    if (merge?.id !== mergeId) throw new JobCancelledError();
    cs.proposal = proposal;
    // A drafter that was asked and failed (a timeout, an error) is a problem the merge met and got past.
    for (const e of proposal.ensembles) {
      for (const why of e.failed) {
        const text = `A drafter did not write ${nameOf(e)}: ${why}`;
        if (!merge.errors.includes(text)) merge.errors.push(text);
      }
    }
    if (proposal.traceId && !merge.traceIds.includes(proposal.traceId)) merge.traceIds.push(proposal.traceId);
    merge.seen.push({ level: levelOf(proposal), fixes: proposal.proposedFixes.length, repeated: proposal.repeatedFixes });
    const outcome = await roundOutcome({ merge, proposal, spentUsd: spent - merge.startSpentUsd, nextRoundUsd: async () => {
      const e = await estimateMerge(store);
      return e.likelyUsd ?? e.usd;
    } });
    next = outcome.next;
    if (next === 'again') {
      askNextRound(cs, merge, proposal);
      return;
    }
    if (next === 'approve') move(mergeStateOf(cs, store.projectId), 'finished', true);
    merge.ended = outcome.ended;
    merge.seconds += (Date.now() - started) / 1000;
    // A pause asked for during the last stage is answered by stopping here for approval; it must not pause the next run.
    merge.pauseRequested = false;
    if (next === 'accept') merge.phase = 'accepting';
  });
  return next === 'approve' ? 'stop' : 'again';
}
