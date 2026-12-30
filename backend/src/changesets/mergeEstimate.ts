import { missingRequiredFields, type ChangeSet, type CostEstimate, type Intent, type MergeParameters } from '@skai/shared';
import { listAgents, loadAgent } from '../agents/definitions';
import type { ProjectStore } from '../projects/projectStore';
import { readDraft, readSauce, type FileMap } from '../projects/content';
import { resolveModel } from '../providers/llm/registry';
import { costSummary } from '../trace/tracer';
import { isWebSearchConfigured } from '../providers/search';
import { loadPrices, priceFor, usdFor } from '../trace/prices';
import { imageModels } from '../providers/image';
import { activeCritics, MAX_REVISION_ROUNDS } from './critique';
import { picturesOnly, STYLE_FILE } from './mergeBriefs';
import { previousMaterialNow } from './previousBook';
import { ChangeSetError, readPending } from './service';

/* ------------------------------------------------------------------ */
/* Estimate                                                            */
/* ------------------------------------------------------------------ */

export const CHARS_PER_TOKEN = 4;
const BRIEF_OVERHEAD_TOKENS = 4000;
const OUTPUT_PER_INTENT_TOKENS = 3000;
/** For the estimate: a new chapter, and how many intents usually make one. */
const CHAPTER_TOKENS = 6000;
const INTENTS_PER_NEW_CHAPTER = 4;

export interface PlannedCall {
  agent: string;
  /** Prompt tokens beyond the shared material. */
  input: number;
  /** Whether the call carries the shared material (sauce and draft), which providers cache. */
  material: boolean;
  output: number;
}

type Scenario = 'likely' | 'worst';

/**
 * The calls a merge makes, sized from the project. "worst": a new chapter written several
 * ways and every revision round, each rewriting the whole draft and sauce. "likely": what a
 * merge usually does: the chapters the intents name (edits and spoken notes say which file),
 * the ensemble only for chat intents (which can ask for new chapters), no revision rounds.
 */
async function plannedCalls(store: ProjectStore, intents: Intent[], scenario: Scenario): Promise<{ calls: PlannedCall[]; materialT: number }> {
  const meta = await store.readMeta();
  const sauce = await readSauce(store);
  const draft = await readDraft(store);
  const tokens = (text: string) => text.length / CHARS_PER_TOKEN;
  const size = (m: FileMap) => Object.values(m).reduce((n, s) => n + tokens(s), 0);
  const sauceT = size(sauce);
  const draftT = size(draft.files);
  const active = intents;
  // Uploads and pasted texts go into every brief whole.
  const carried = [...new Set(active.flatMap((i) => [...(i.source === 'upload' ? [i.authorRef] : []), ...i.material]))];
  const carriedT = (await Promise.all(carried.map(async (ref) => tokens((await store.readOptional(ref)) ?? '')))).reduce((n, t) => n + t, 0);
  const intentT = active.reduce((n, i) => n + tokens(i.detail + i.summary), 0) + 500 * active.length + carriedT;
  const writesProse = missingRequiredFields(meta).length === 0;
  const growth = OUTPUT_PER_INTENT_TOKENS * active.length;
  const worst = scenario === 'worst';

  // The chapters the intents name, by their file; chat intents may also ask for new ones.
  const named = new Set(active.flatMap((i) => (i.path && /\/draft\//.test(i.path) ? [i.path.replace(/^.*?\/draft\//, '')] : [])));
  const namedT = [...named].reduce((n, rel) => n + tokens(draft.files[rel] ?? ''), 0);
  const openEnded = active.filter((i) => i.source === 'chat' || i.source === 'upload').length;
  const newChapters = worst ? Math.max(1, Math.ceil(active.length / INTENTS_PER_NEW_CHAPTER)) : Math.ceil(openEnded / INTENTS_PER_NEW_CHAPTER);
  const draftOut = worst ? draftT + growth : namedT + growth;
  // Continuity returns only the sauce files it changes.
  const sauceOut = worst ? sauceT + growth / 3 : sauceT / 2 + growth / 3;

  const calls: PlannedCall[] = [{ agent: 'continuity', input: intentT, material: true, output: sauceOut }];
  if (writesProse) {
    // The chapter plan, in its own call once sauce is updated.
    calls.push({ agent: 'continuity', input: intentT + sauceOut / 3, material: true, output: 2000 * Math.max(1, newChapters) + 500 * named.size });
    const critics = ['continuity', ...(await activeCritics(store)).map((a) => a.name)];
    const review = (extra: number) => critics.forEach((agent) => calls.push({ agent, input: extra, material: true, output: 1500 }));
    if (worst || named.size || !newChapters) {
      calls.push({ agent: 'drafter', input: intentT, material: true, output: draftOut });
      review(growth);
    }
    const candidates = (await listAgents(store)).filter((a) => a.active && a.role === 'candidate' && !resolveModel(a.provider, a.model).substitutedFrom);
    if (candidates.length >= 2) {
      for (let ch = 0; ch < newChapters; ch++) {
        for (const c of candidates) {
          calls.push({ agent: c.name, input: intentT, material: true, output: CHAPTER_TOKENS });
          critics.forEach((agent) => calls.push({ agent, input: CHAPTER_TOKENS, material: true, output: 1500 }));
        }
        calls.push({ agent: 'composer', input: intentT + candidates.length * (CHAPTER_TOKENS + 1500), material: true, output: CHAPTER_TOKENS * 2 });
      }
    } else if (newChapters && !worst) {
      calls.push({ agent: 'drafter', input: intentT, material: true, output: newChapters * CHAPTER_TOKENS });
      review(newChapters * CHAPTER_TOKENS);
    }
    calls.push({ agent: 'continuity', input: growth, material: true, output: sauceOut / 3 });
    if (worst) {
      // Every revision round, with one dispute ruling.
      for (let r = 0; r < MAX_REVISION_ROUNDS; r++) {
        calls.push({ agent: 'drafter', input: growth + 2000, material: true, output: draftT + growth });
        review(growth);
      }
      calls.push({ agent: 'producer', input: 4000, material: true, output: 1500 });
      // The Producer may plan pictures, reading the whole draft by block.
      if (imageModels().length) calls.push({ agent: 'producer', input: draftT + growth + 3000, material: true, output: 2500 });
    }
  }
  if (isWebSearchConfigured()) {
    calls.push({ agent: 'fact-checker', input: sauceT + draftT / 2, material: false, output: 1500 });
    calls.push({ agent: 'fact-checker', input: 8000, material: false, output: 1500 });
  }
  calls.push({ agent: 'producer', input: intentT + 3000, material: false, output: 1500 });
  return { calls, materialT: sauceT + draftT + tokens(await previousMaterialNow(store)) };
}

/**
 * A squash merge's calls: the Drafter for instructions that aren't the author's own edits, one
 * proofread per chapter in scope (the chapter, and before it when the merge changed it). The shared material is the intents and sauce's style file.
 */
async function squashCalls(store: ProjectStore, intents: Intent[], scope: MergeParameters['proofread'], scenario: Scenario): Promise<{ calls: PlannedCall[]; materialT: number }> {
  const sauce = await readSauce(store);
  const draft = (await readDraft(store)).files;
  const tokens = (text: string) => text.length / CHARS_PER_TOKEN;
  const intentT = intents.reduce((n, i) => n + tokens(i.detail + i.summary), 0) + 500 * intents.length;
  const named = new Set(intents.flatMap((i) => (i.path && /\/draft\//.test(i.path) ? [i.path.replace(/^.*?\/draft\//, '')] : [])));
  const calls: PlannedCall[] = [];
  if (intents.some((i) => !(i.path && /\/draft\//.test(i.path)))) calls.push({ agent: 'drafter', input: intentT, material: true, output: 4000 });
  // Touched: the chapters the intents name, and in the worst case every chapter (an instruction may reach any).
  const chapters = scope === 'whole' || scenario === 'worst' ? Object.keys(draft) : [...named];
  for (const path of chapters) {
    const t = tokens(draft[path] ?? '');
    calls.push({ agent: 'proofreader', input: named.has(path) ? t * 2 : t, material: true, output: (scenario === 'worst' ? t / 4 : t / 20) + 1500 });
  }
  return { calls, materialT: tokens(sauce[STYLE_FILE] ?? '') + intentT };
}

/** Price the calls. The shared material is written to each model's cache once and read after that. */
export async function priceCalls(store: ProjectStore, calls: PlannedCall[], materialT: number, cached: boolean) {
  const prices = loadPrices();
  const warm = new Set<string>();
  let usd = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const c of calls) {
    const material = c.material ? materialT : 0;
    const input = c.input + material + BRIEF_OVERHEAD_TOKENS;
    inputTokens += input;
    outputTokens += c.output;
    try {
      const def = await loadAgent(store, c.agent);
      const resolved = resolveModel(def.provider, def.model);
      const price = priceFor(prices, resolved.provider.id, resolved.model);
      if (!price) continue;
      const key = `${resolved.provider.id}/${resolved.model}`;
      const read = cached && warm.has(key) ? material : 0;
      const written = cached && !warm.has(key) && price.cacheWrite !== undefined ? material : 0;
      if (cached && material) warm.add(key);
      usd += usdFor(price, input, c.output, read, written);
    } catch {
      // An unresolvable agent prices at zero here; the run itself will report the error.
    }
  }
  return { usd, inputTokens, outputTokens };
}

/** The intents an estimate is for: the ones named, or those the merge took, or every one waiting. */
function intentsFor(cs: ChangeSet, intentIds?: string[]): Intent[] {
  const active = cs.intents.filter((i) => !i.dropped);
  const ids = intentIds ?? cs.merge?.intentIds;
  return ids ? active.filter((i) => ids.includes(i.id)) : active;
}

/**
 * The cost of one round of a merge, shown before the author starts one: what it will likely
 * cost, and the most it could (a new chapter written several ways and every revision round,
 * uncached). The cap check uses the most.
 */
export async function estimateMerge(store: ProjectStore, intentIds?: string[], parameters?: MergeParameters): Promise<CostEstimate> {
  const meta = await store.readMeta();
  const cs = await readPending(store);
  if (!cs) throw new ChangeSetError('There is nothing to merge yet');
  const p = parameters ?? cs.merge?.parameters;
  const intents = intentsFor(cs, intentIds);
  // No agent runs, so it is free and the spend cap has no say.
  if (p?.kind === 'as-is') return { usd: 0, likelyUsd: 0, inputTokens: 0, outputTokens: 0, calls: 0, exceedsCap: false };
  const spent = await costSummary(store, meta);
  if (picturesOnly(intents, cs, await store.latestVersion())) {
    return { usd: 0, likelyUsd: 0, inputTokens: 0, outputTokens: 0, calls: 0, exceedsCap: spent.totalUsd > meta.budget.capUsd };
  }
  const plan = (scenario: Scenario) => (p?.kind === 'squash' ? squashCalls(store, intents, p.proofread, scenario) : plannedCalls(store, intents, scenario));
  const worst = await plan('worst');
  const likely = await plan('likely');
  const most = await priceCalls(store, worst.calls, worst.materialT, false);
  const usual = await priceCalls(store, likely.calls, likely.materialT, true);
  return {
    usd: most.usd,
    likelyUsd: Math.min(usual.usd, most.usd),
    inputTokens: Math.round(most.inputTokens),
    outputTokens: Math.round(most.outputTokens),
    calls: worst.calls.length,
    exceedsCap: spent.totalUsd + most.usd > meta.budget.capUsd,
  };
}
