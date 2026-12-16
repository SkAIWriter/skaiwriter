import type { RegressionResult, RegressionRun, RegressionStatus } from '@skai/shared';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { CostEstimate } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { REGRESSION_DIR } from '../projects/folders';
import { joinPath } from '../storage/types';
import { costSummary, newTraceId } from '../trace/tracer';
import { loadPrices, priceFor, usdFor } from '../trace/prices';
import { resolveModel } from '../providers/llm/registry';
import { agentPath, coachingPath, loadAgent } from './definitions';
import { runAgent } from './runner';

/**
 * Regression cases are a held-out test set: one per coaching event, never
 * shown to the agent they test (spec §8.5). They live in
 * assistant/regression/<agent>/, which no brief ever includes.
 */
export const RegressionCaseSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  /** A self-contained task for the agent. */
  task: z.string(),
  /** What a good answer does, for the judge. */
  expectation: z.string(),
  /** The author's coaching message this case came from. */
  authorRef: z.string(),
});
export type RegressionCase = z.infer<typeof RegressionCaseSchema>;


const casesDir = (agent: string) => joinPath(REGRESSION_DIR, agent, 'cases');
const lastRunPath = (agent: string) => joinPath(REGRESSION_DIR, agent, 'last-run.json');

/** Changes whenever the agent's definition file or coaching changes. */
export async function agentFingerprint(store: ProjectStore, agent: string): Promise<string> {
  const def = (await store.readOptional(agentPath(agent))) ?? '';
  const coaching = (await store.readOptional(coachingPath(agent))) ?? '';
  return createHash('sha256').update(def).update('\0').update(coaching).digest('hex').slice(0, 16);
}

export async function addRegressionCase(store: ProjectStore, agent: string, task: string, expectation: string, authorRef: string): Promise<RegressionCase> {
  const c: RegressionCase = { id: randomUUID().slice(0, 8), createdAt: new Date().toISOString(), task, expectation, authorRef };
  await store.writeAssistant(joinPath(casesDir(agent), `${c.createdAt.slice(0, 10)}-${c.id}.json`), `${JSON.stringify(c, null, 2)}\n`);
  return c;
}

export async function listRegressionCases(store: ProjectStore, agent: string): Promise<RegressionCase[]> {
  const out: RegressionCase[] = [];
  for (const path of await store.listFiles(casesDir(agent))) {
    out.push(RegressionCaseSchema.parse(JSON.parse(await store.read(path))));
  }
  return out;
}

async function readLastRun(store: ProjectStore, agent: string): Promise<RegressionRun | null> {
  const raw = await store.readOptional(lastRunPath(agent));
  return raw ? (JSON.parse(raw) as RegressionRun) : null;
}

export async function regressionStatus(store: ProjectStore, agent: string): Promise<RegressionStatus> {
  const cases = (await listRegressionCases(store, agent)).length;
  const last = await readLastRun(store, agent);
  const fingerprint = await agentFingerprint(store, agent);
  return {
    cases,
    lastRun: last ? { at: last.at, passed: last.results.filter((r) => r.pass).length, failed: last.results.filter((r) => !r.pass).length } : null,
    stale: cases > 0 && last?.fingerprint !== fingerprint,
  };
}

const TOKENS_PER_CASE = { agentIn: 6000, agentOut: 2000, judgeIn: 5000, judgeOut: 400 };

export async function estimateRegression(store: ProjectStore, agent: string): Promise<CostEstimate> {
  const n = (await listRegressionCases(store, agent)).length;
  const prices = loadPrices();
  const priced = async (name: string, input: number, output: number) => {
    const def = await loadAgent(store, name);
    const r = resolveModel(def.provider, def.model);
    const p = priceFor(prices, r.provider.id, r.model);
    return p ? usdFor(p, input, output, 0) : 0;
  };
  const usd =
    n * ((await priced(agent, TOKENS_PER_CASE.agentIn, TOKENS_PER_CASE.agentOut)) + (await priced('producer', TOKENS_PER_CASE.judgeIn, TOKENS_PER_CASE.judgeOut)));
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  return {
    usd,
    calls: n * 2,
    inputTokens: n * (TOKENS_PER_CASE.agentIn + TOKENS_PER_CASE.judgeIn),
    outputTokens: n * (TOKENS_PER_CASE.agentOut + TOKENS_PER_CASE.judgeOut),
    exceedsCap: spent.totalUsd + usd > meta.budget.capUsd,
  };
}

const RegressionAnswer = z.object({ response: z.string().describe('Your complete answer to the task') });
const Verdict = z.object({ pass: z.boolean(), reason: z.string() });

/** Run every case through the agent as it is now, and have the Producer judge each answer. */
export async function runRegression(store: ProjectStore, agent: string): Promise<RegressionRun> {
  const cases = await listRegressionCases(store, agent);
  const traceId = newTraceId();
  const fingerprint = await agentFingerprint(store, agent);
  const results: RegressionResult[] = [];
  for (const c of cases) {
    const answer = await runAgent({
      store,
      agent,
      purpose: 'regression',
      traceId,
      schema: RegressionAnswer,
      brief: `# Task\n\n${c.task}`,
    });
    const verdict = await runAgent({
      store,
      agent: 'producer',
      purpose: 'regression-judge',
      traceId,
      schema: Verdict,
      brief: [
        `# Task: judge whether the ${agent} agent kept a lesson the author taught it`,
        `## What a good answer does\n\n${c.expectation}`,
        `## The task it was given\n\n${c.task}`,
        `## Its answer\n\n${answer.output.response}`,
        'Pass it only if the answer clearly meets the expectation.',
      ].join('\n\n'),
    });
    results.push({ caseId: c.id, pass: verdict.output.pass, reason: verdict.output.reason });
  }
  const run: RegressionRun = { at: new Date().toISOString(), fingerprint, results };
  await store.writeAssistant(lastRunPath(agent), `${JSON.stringify(run, null, 2)}\n`);
  await store.writeAssistant(joinPath(REGRESSION_DIR, agent, 'runs', `${run.at.replace(/[:.]/g, '-')}.json`), `${JSON.stringify(run, null, 2)}\n`);
  return run;
}
