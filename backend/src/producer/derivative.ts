import { z } from 'zod';
import type { CostEstimate } from '@skai/shared';
import { runAgent } from '../agents/runner';
import { loadAgent } from '../agents/definitions';
import type { ProjectStore } from '../projects/projectStore';
import { readSauce, renderFiles } from '../projects/content';
import { NOTHING_PUBLISHED, readPublished } from '../projects/publication';
import { ChangeSetError } from '../changesets/service';
import { resolveModel } from '../providers/llm/registry';
import { costSummary, newTraceId } from '../trace/tracer';
import { loadPrices, priceFor, usdFor } from '../trace/prices';

const CHARS_PER_TOKEN = 4;
const OUTPUT_TOKENS = 4000;

const DerivativeOut = z.object({
  title: z.string(),
  content: z.string().describe('The derivative, in Markdown'),
});

async function inputs(store: ProjectStore) {
  const draft = await readPublished(store);
  if (draft.version === 0) throw new ChangeSetError('There is no committed draft to derive from yet');
  if (!Object.keys(draft.files).length) throw new ChangeSetError(NOTHING_PUBLISHED);
  return { draft, sauce: await readSauce(store) };
}

export async function estimateDerivative(store: ProjectStore): Promise<CostEstimate> {
  const { draft, sauce } = await inputs(store);
  const chars = [...Object.values(draft.files), ...Object.values(sauce)].reduce((n, s) => n + s.length, 0);
  const inputTokens = Math.round(chars / CHARS_PER_TOKEN) + 2000;
  const def = await loadAgent(store, 'drafter');
  const resolved = resolveModel(def.provider, def.model);
  const price = priceFor(loadPrices(), resolved.provider.id, resolved.model);
  const usd = price ? usdFor(price, inputTokens, OUTPUT_TOKENS, 0) : 0;
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  return { usd, inputTokens, outputTokens: OUTPUT_TOKENS, calls: 1, exceedsCap: spent.totalUsd + usd > meta.budget.capUsd };
}

/**
 * A one-off derivative such as a blurb or cliff notes. It is stamped with its
 * source version and never updated by later change-sets.
 */
export async function makeDerivative(store: ProjectStore, kind: string, instructions: string): Promise<{ path: string; title: string }> {
  const { draft, sauce } = await inputs(store);
  const meta = await store.readMeta();
  const out = await runAgent({
    store,
    agent: 'drafter',
    purpose: 'derivative',
    traceId: newTraceId(),
    schema: DerivativeOut,
    brief: [
      `# Task: write a ${kind} of this work`,
      instructions.trim() ? `## The author's instructions\n\n${instructions.trim()}` : '',
      `## Project fields\n\n${Object.entries(meta.fields).map(([k, v]) => `- ${k}: ${v}`).join('\n')}`,
      renderFiles('Sauce', sauce),
      renderFiles(`Draft (v${draft.version})`, draft.files),
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  const stamp = `> ${kind} derived from v${String(draft.version).padStart(4, '0')} on ${new Date().toISOString().slice(0, 10)}. A one-off: later changes to the draft do not update it.`;
  const path = await store.createDerived(`${kind}-v${draft.version}`, `${stamp}\n\n# ${out.output.title}\n\n${out.output.content.trim()}\n`);
  return { path, title: out.output.title };
}
