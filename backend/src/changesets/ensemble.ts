import { z } from 'zod';
import type { EnsembleReport, Finding } from '@skai/shared';
import { runAgent, stopsTheRun } from '../agents/runner';
import { listAgents } from '../agents/definitions';
import { resolveModel } from '../providers/llm/registry';
import { renderFiles, type FileMap } from '../projects/content';
import { createLogger } from '../logger';
import { runCritics, type CritiqueContext } from './critique';

const log = createLogger('Ensemble');

/** Below this many candidates there is nothing to compose; the chapter takes the single-draft path. */
const MIN_CANDIDATES = 2;

/** A chapter Continuity planned as new or heavily rewritten. */
export interface ChapterPlan {
  path: string;
  change: 'new' | 'rewrite' | 'edit';
  brief: string;
  intentIds: string[];
}

const CandidateOut = z.object({
  content: z.string().describe('The whole chapter'),
  keptConflicts: z.array(z.string()).describe('Kept-exact items the intents would require you to change; you left them unchanged. Empty if none.'),
  notes: z.string(),
});

const ComposeOut = z.object({
  content: z.string().describe('The final chapter, in full'),
  used: z
    .array(z.object({ candidate: z.string().describe('The candidate letter, e.g. A'), what: z.string().describe('What you took from it, or "nothing"') }))
    .describe('For each candidate, what you drew from it'),
  keptConflicts: z.array(z.string()).describe('Kept-exact items the intents would require you to change; you left them unchanged. Empty if none.'),
  notes: z.string().describe('For the author: how you composed the chapter and why'),
});

export interface EnsembleResult {
  content: string;
  keptConflicts: string[];
  report: EnsembleReport;
}

export interface EnsembleOptions {
  /** Carries the step's shared material (fields, intents, sauce, the committed draft). */
  ctx: CritiqueContext;
  plan: ChapterPlan;
}

/**
 * Write one new or heavily rewritten chapter several ways and compose the best of them:
 * every active candidate drafts it in parallel, every checker reviews every candidate,
 * and the Composer writes the final chapter with all of that in view. Returns null when
 * fewer than two candidates can run, so the chapter takes the single-draft path.
 */
export async function draftEnsemble({ ctx, plan }: EnsembleOptions): Promise<EnsembleResult | null> {
  const skipped: string[] = [];
  const failed: string[] = [];
  const runnable = (await listAgents(ctx.store)).filter((a) => {
    if (!a.active || a.role !== 'candidate') return false;
    // A candidate falling back to another provider would only duplicate that provider's draft.
    const r = resolveModel(a.provider, a.model);
    if (r.substitutedFrom) skipped.push(`${a.name}: ${a.provider} has no key`);
    return !r.substitutedFrom;
  });
  if (runnable.length < MIN_CANDIDATES) {
    log.info({ path: plan.path, runnable: runnable.length }, 'Too few candidates; single draft');
    return null;
  }

  const chapterBrief = [
    `# Task: write ${plan.change === 'new' ? 'the new chapter' : 'a full rewrite of the chapter'} ${plan.path}`,
    `## The plan for this chapter\n\n${plan.brief}`,
    'The intents, sauce and the rest of the draft are in the project material above.',
    plan.change === 'rewrite' ? `The chapter as it is now is ${plan.path} in the committed draft above.` : '',
  ].filter(Boolean);

  // 1. Candidates, in parallel. One that fails is reported, not fatal.
  const drafts = await Promise.all(
    runnable.map(async (a) => {
      try {
        const out = await runAgent({ store: ctx.store, agent: a.name, purpose: 'candidate', traceId: ctx.traceId, runPath: ctx.runPath, schema: CandidateOut, brief: chapterBrief.join('\n\n'), context: ctx.material });
        return { agent: a.name, model: out.model, ...out.output };
      } catch (err) {
        if (stopsTheRun(err)) throw err;
        const why = `${a.name}: ${err instanceof Error ? err.message.slice(0, 200) : String(err)}`;
        skipped.push(why);
        failed.push(why);
        return null;
      }
    }),
  );
  const candidates = drafts.filter((d): d is NonNullable<typeof d> => d !== null && d.content.trim() !== '');
  if (!candidates.length) return null;

  // 2. Every checker reviews every candidate, in parallel. Timeline checks read sauce, not
  // the draft, so they would only repeat themselves here.
  const letter = (i: number) => String.fromCharCode(65 + i);
  const reviews: Finding[][] = await Promise.all(
    candidates.map(async (c) => {
      const draft: FileMap = { ...ctx.draft, [plan.path]: c.content };
      const run = await runCritics({ ...ctx, draft, changedPaths: [plan.path] }, []);
      return run.findings.filter((f) => f.agent !== 'timeline');
    }),
  );

  // Candidates are saved where the author can read them from the review.
  const files = await Promise.all(
    candidates.map(async (c, i) => {
      const file = `${ctx.runPath}/candidates/${plan.path.replace(/\.(md|txt)$/, '')}-${letter(i)}-${c.agent}.md`;
      await ctx.store.writeAssistant(file, c.content);
      return file;
    }),
  );

  // 3. The Composer writes the final chapter. If it fails, the candidate the checkers found
  // least wrong with stands in, so the run keeps the work already paid for; the checkers and
  // revisions that follow treat it like any other chapter.
  const fallback = (err: unknown) => {
    if (stopsTheRun(err)) throw err;
    const best = candidates.reduce((b, _c, i) => ((reviews[i]?.length ?? 0) < (reviews[b]?.length ?? 0) ? i : b), 0);
    const reason = err instanceof Error ? err.message : String(err);
    log.warn({ path: plan.path, err: reason, used: candidates[best]?.agent }, 'The Composer failed; using the best-reviewed candidate');
    return { output: { content: candidates[best]?.content ?? '', used: [{ candidate: letter(best), what: 'the whole chapter, as written' }], keptConflicts: [], notes: `The Composer failed (${reason}), so candidate ${letter(best)} (${candidates[best]?.agent ?? ''}), which the checkers found least wrong with, stands as written.` }, model: 'none' };
  };
  const composed = await runAgent({
    store: ctx.store,
    agent: 'composer',
    purpose: 'compose',
    traceId: ctx.traceId,
    runPath: ctx.runPath,
    schema: ComposeOut,
    context: ctx.material,
    brief: [
      ...chapterBrief,
      ...candidates.map(
        (c, i) =>
          `## Candidate ${letter(i)} (${c.agent}, ${c.model})\n\n${c.content}\n\n### What the checkers said about candidate ${letter(i)}\n\n${
            reviews[i]?.map((f) => `- [${f.agent}, ${f.severity}] ${f.text}`).join('\n') || '(nothing)'
          }${c.notes ? `\n\n### The drafter's notes\n\n${c.notes}` : ''}`,
      ),
      'Now write the final chapter: your own version, as good as or better than any candidate.',
    ].join('\n\n'),
  }).catch(fallback);

  const used = new Map(composed.output.used.map((u) => [u.candidate.trim().toUpperCase(), u.what]));
  return {
    content: composed.output.content,
    keptConflicts: [...new Set([...candidates.flatMap((c) => c.keptConflicts), ...composed.output.keptConflicts])],
    report: {
      path: plan.path,
      composer: composed.model === 'none' ? 'no one (the Composer failed; see the notes)' : composed.model,
      candidates: candidates.map((c, i) => ({
        agent: c.agent,
        model: c.model,
        file: files[i] ?? '',
        findings: reviews[i]?.length ?? 0,
        used: used.get(letter(i)) ?? '',
      })),
      skipped,
      failed,
      notes: composed.output.notes,
    },
  };
}
