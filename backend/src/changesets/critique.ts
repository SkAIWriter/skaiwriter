import { z } from 'zod';
import type { Finding, ProjectMeta } from '@skai/shared';
import { runAgent } from '../agents/runner';
import { listAgents, type AgentDefinition } from '../agents/definitions';
import type { ProjectStore } from '../projects/projectStore';
import { renderFiles, sortPaths, type FileMap } from '../projects/content';
import { timelineFindings } from '../sauce/timeline';
import { renderKept, type KeptItem } from '../projects/keepExact';
import { stopsTheRun } from '../agents/runner';
import { createLogger } from '../logger';

const log = createLogger('Critique');

/** Agents with a fixed part in the merge run; every other active critic joins the review. */
const FIXED_ROLES = new Set(['producer', 'drafter', 'continuity', 'viewpoint', 'fact-checker']);

export const CheckOut = z.object({
  findings: z.array(
    z.object({
      severity: z.enum(['info', 'warning', 'issue']),
      text: z.string().describe('The passage, what is wrong for this work and reader, and a suggested direction'),
    }),
  ),
  prior: z
    .array(z.object({ index: z.number().int(), open: z.boolean() }))
    .describe('For each earlier finding listed in the brief, by its index, whether it still applies'),
});

export const RulingsOut = z.object({
  rulings: z.array(
    z.object({
      index: z.number().int().describe('Index of the disputed finding'),
      outcome: z.enum(['critic', 'drafter', 'compromise', 'possible-feature']),
      rationale: z.string(),
      instruction: z.string().describe('For critic or compromise: exactly what the Drafter must now do. Otherwise empty.'),
    }),
  ),
});

export interface CritiqueContext {
  store: ProjectStore;
  meta: ProjectMeta;
  traceId: string;
  runPath: string;
  sauce: FileMap;
  draft: FileMap;
  changedPaths: string[];
  authorCorpus: string[];
  /** Text the author asked to keep exactly; Continuity checks the draft honors it. */
  kept: KeptItem[];
  /** The step's shared project material (changesets/material.ts): fields, intents, kept text, sauce, the committed draft. */
  material: string;
  /** A sequel's earlier chapters, which Continuity can open (spec §10.13). */
  earlierChapters?: FileMap;
}

export interface CriticRun {
  findings: Finding[];
  /** Indices into the prior list that the critics say are fixed. */
  closedPrior: Set<number>;
}

function renderFieldsBrief(meta: ProjectMeta): string {
  return `## Project fields\n\n${Object.entries(meta.fields).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '(none)'}`;
}

function renderPrior(prior: Finding[], agent: string): { text: string; indices: number[] } {
  const indices = prior.map((f, i) => (f.agent === agent && f.severity === 'issue' ? i : -1)).filter((i) => i >= 0);
  if (!indices.length) return { text: '', indices };
  return {
    text: `## Your earlier findings\n\nThe Drafter has revised since you reported these. For each, say in "prior" whether it still applies.\n\n${indices.map((i) => `- [${i}] ${prior[i]?.text ?? ''}`).join('\n')}`,
    indices,
  };
}

export async function activeCritics(store: ProjectStore): Promise<AgentDefinition[]> {
  return (await listAgents(store)).filter((a) => a.active && a.role === 'critic' && !FIXED_ROLES.has(a.name));
}

/**
 * Run every checker on the changed draft, in parallel: Continuity against
 * sauce, plus every active critic agent, each with its own brief. Critics
 * report; they never edit (spec §8.3).
 */
export async function runCritics(ctx: CritiqueContext, prior: Finding[]): Promise<CriticRun> {
  const changed: FileMap = Object.fromEntries(
    sortPaths(ctx.changedPaths.filter((p) => p in ctx.draft)).map((p) => [p, ctx.draft[p] ?? '']),
  );
  const others = sortPaths(Object.keys(ctx.draft).filter((p) => !(p in changed)));
  const changedBlock = renderFiles('Changed draft files', changed);
  const othersBlock = `## Other draft files (unchanged)\n\n${others.join('\n') || '(none)'}`;
  const earlier = ctx.earlierChapters && Object.keys(ctx.earlierChapters).length ? ctx.earlierChapters : undefined;
  const closedPrior = new Set<number>();
  const notes: Finding[] = [];

  // Findings keep a fixed order (Continuity, then each critic, then mechanical checks),
  // because the Drafter rebuts them by index.
  const run = async (agent: string, brief: string[], withMaterial = true, library?: FileMap): Promise<Finding[]> => {
    const p = renderPrior(prior, agent);
    const out = await runAgent({
      store: ctx.store,
      agent,
      purpose: 'check',
      traceId: ctx.traceId,
      runPath: ctx.runPath,
      schema: CheckOut,
      brief: [...brief, p.text, 'Return an empty findings list when there is nothing a reader would notice.'].filter(Boolean).join('\n\n'),
      context: withMaterial ? ctx.material : undefined,
      library,
    });
    for (const r of out.output.prior) if (!r.open && p.indices.includes(r.index)) closedPrior.add(r.index);
    return out.output.findings.map((f) => ({ agent, severity: f.severity, text: f.text, resolved: false, escalated: false }));
  };

  /**
   * An optional critic that fails (no credit, an outage, a bad model name) is
   * reported instead of sinking the merge. The spend cap still stops everything.
   */
  const optional = (agent: string, job: Promise<Finding[]>): Promise<Finding[]> =>
    job.catch((err: unknown) => {
      if (stopsTheRun(err)) throw err;
      log.warn({ err, agent }, 'Critic failed; continuing without it');
      return [
        {
          agent,
          severity: 'warning' as const,
          text: `${agent} could not run: ${err instanceof Error ? err.message.slice(0, 300) : String(err)}`,
          resolved: false,
          escalated: false,
        },
      ];
    });

  const jobs: Promise<Finding[]>[] = [
    run('continuity', [
      '# Task: check the changed draft against sauce',
      'Report contradictions and inconsistencies in the changed files, judged for this genre and audience.',
      earlier ? 'This work is a sequel: check the changed files against the previous book too, opening the chapters they touch on. Report as an issue anything a reader of that book would know to be wrong, quoting its words.' : '',
      ctx.kept.length
        ? 'Also check the keep-exact list: wherever the changed files use a kept item, it must appear exactly as written. Report any altered, trimmed or paraphrased kept text as an issue, quoting the item.'
        : '',
      'Sauce, the keep-exact list and the rest of the draft are in the project material above.',
      changedBlock,
    ], true, earlier),
  ];

  for (const critic of await activeCritics(ctx.store)) {
    if (critic.name === 'voice') {
      if (!ctx.authorCorpus.length) {
        notes.push({
          agent: 'voice',
          severity: 'info',
          text: 'There is none of your own writing to compare against yet. Upload some, or give text verbatim, and Voice will check the draft against it.',
          resolved: false,
          escalated: false,
        });
        continue;
      }
      jobs.push(
        optional('voice', run('voice', [
          "# Task: compare the changed prose with the author's own writing",
          `## The author's own writing (the benchmark)\n\n${ctx.authorCorpus.map((t) => `---\n${t}`).join('\n\n')}`,
          changedBlock,
        ], false)),
      );
      continue;
    }
    jobs.push(
      optional(critic.name, run(critic.name, [
        `# Task: review the changed draft for your objective: ${critic.objective}`,
        'Sauce and the rest of the draft are in the project material above.',
        changedBlock,
      ])),
    );
  }

  const findings = [...(await Promise.all(jobs)).flat(), ...timelineFindings(ctx.sauce), ...notes];
  return { findings, closedPrior };
}

/**
 * The Producer judges disputes on their merits, within default precedence
 * rules (spec §8.4). A possible feature goes to the author.
 */
export async function adjudicate(
  ctx: CritiqueContext,
  disputes: { index: number; finding: Finding; argument: string }[],
): Promise<z.infer<typeof RulingsOut>['rulings']> {
  if (!disputes.length) return [];
  const out = await runAgent({
    store: ctx.store,
    agent: 'producer',
    purpose: 'dispute',
    traceId: ctx.traceId,
    runPath: ctx.runPath,
    schema: RulingsOut,
    context: ctx.material,
    brief: [
      '# Task: rule on disputes between the Drafter and the critics',
      'Judge each dispute on its merits, not by precedence alone. Default precedence when the merits are even: a character\'s voice outranks grammar inside dialog; the author\'s stated intent outranks every agent; sauce outranks the Drafter on facts.',
      'Outcomes: "critic" (the Drafter must fix it), "drafter" (leave the text), "compromise" (give the Drafter a specific middle course), or "possible-feature" (the anomaly may be a deliberate, interesting trait, such as an uneducated character using a big word; the author decides).',
      `## Disputes\n\n${disputes.map((d) => `### [${d.index}] ${d.finding.agent} reported\n\n${d.finding.text}\n\nThe Drafter argues:\n\n${d.argument}`).join('\n\n')}`,
    ].join('\n\n'),
  });
  const known = new Set(disputes.map((d) => d.index));
  return out.output.rulings.filter((r) => known.has(r.index));
}

/** Revise-and-recheck rounds in one merge run; the second round admits no rebuttals (spec §8.4 housekeeping). */
export const MAX_REVISION_ROUNDS = 2;

/** Sources whose issues go to the author rather than to the Drafter. */
const ALWAYS_ESCALATE = new Set(['timeline']);

export interface ReviewCycleOptions {
  ctx: CritiqueContext;
  /** Collects decisions for the author. */
  questions: { text: string; intentIds: string[] }[];
  /** Ask the Drafter to revise. Returns its rebuttals, by finding index. */
  revise: (round: number, issueBlock: string) => Promise<{ index: number; argument: string }[]>;
}

/**
 * Critics review the draft; the Drafter revises or rebuts; the Producer rules
 * on rebuttals; critics check again. Issues from agents set to escalate (Voice)
 * go to the author instead of being quietly rewritten (spec §9).
 */
export async function reviewCycle({ ctx, questions, revise }: ReviewCycleOptions): Promise<Finding[]> {
  const escalating = new Set([...ALWAYS_ESCALATE, ...(await activeCritics(ctx.store)).filter((a) => a.onIssue === 'escalate').map((a) => a.name)]);
  const history: Finding[] = [];
  let current = (await runCritics(ctx, [])).findings;
  let mustFix: string[] = [];

  for (let round = 1; round <= MAX_REVISION_ROUNDS; round++) {
    const open = current.map((f, i) => ({ f, i })).filter(({ f }) => f.severity === 'issue' && !escalating.has(f.agent));
    if (!open.length && !mustFix.length) break;

    const finalRound = round === MAX_REVISION_ROUNDS;
    const block = [
      open.length ? `## The checkers found these issues\n\n${open.map(({ f, i }) => `- [${i}] (${f.agent}) ${f.text}`).join('\n')}` : '',
      mustFix.length ? `## The Producer ruled you must also do this\n\n${mustFix.map((m) => `- ${m}`).join('\n')}` : '',
      finalRound
        ? 'This is the final revision round. Fix the issues; rebuttals are no longer considered.'
        : 'Fix them. If you believe one is not a real problem, leave the text and rebut it by its index in rebuttals.',
    ]
      .filter(Boolean)
      .join('\n\n');
    mustFix = [];
    const rebuttals = await revise(round, block);

    if (!finalRound && rebuttals.length) {
      const openIdx = new Set(open.map((o) => o.i));
      const disputes = rebuttals
        .filter((r) => openIdx.has(r.index))
        .map((r) => ({ index: r.index, argument: r.argument, finding: current[r.index] as Finding }));
      for (const r of await adjudicate(ctx, disputes)) {
        const f = current[r.index];
        if (!f) continue;
        f.ruling = `${r.outcome}: ${r.rationale}`;
        if (r.outcome === 'drafter') f.resolved = true;
        if (r.outcome === 'possible-feature') {
          f.escalated = true;
          questions.push({ text: `Possible feature, not a flaw? ${f.text} (The Producer: ${r.rationale}) If you keep it, say so and it becomes a trait in sauce.`, intentIds: [] });
        }
        if (r.outcome === 'critic' || r.outcome === 'compromise') mustFix.push(r.instruction || f.text);
      }
    }

    const recheck = await runCritics(ctx, current);
    current.forEach((f, i) => {
      if (f.severity !== 'issue' || escalating.has(f.agent)) return;
      if (!f.resolved && !f.escalated) f.resolved = recheck.closedPrior.has(i);
      history.push(f);
    });
    current = recheck.findings;
  }

  for (const f of current) {
    if (f.severity === 'issue' && escalating.has(f.agent)) {
      f.escalated = true;
      questions.push({ text: `${f.agent === 'voice' ? 'Voice drift' : f.agent}: ${f.text}`, intentIds: [] });
    }
  }
  return [...history, ...current];
}
