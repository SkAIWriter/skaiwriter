import { env } from '../../env';
import { createLogger } from '../../logger';
import { recordLlmCall, recordWebSearch, type TraceSink } from '../../trace/tracer';
import { AnthropicSearchProvider } from './anthropic';
import { BraveSearchProvider } from './brave';
import { GeminiSearchProvider } from './gemini';
import type { WebSearchProvider, WebSearchResponse } from './types';

const log = createLogger('WebSearch');

/**
 * Every search service with a key, in the order they are tried: Brave, then Gemini's
 * Google Search grounding, then Claude's web search. A failure falls through to the next.
 */
export function webSearchProviders(): WebSearchProvider[] {
  const e = env();
  const out: WebSearchProvider[] = [];
  if (e.BRAVE_SEARCH_API_KEY) out.push(new BraveSearchProvider(e.BRAVE_SEARCH_API_KEY));
  if (e.GEMINI_API_KEY && e.GEMINI_DEFAULT_MODEL) out.push(new GeminiSearchProvider(e.GEMINI_API_KEY, e.GEMINI_DEFAULT_MODEL));
  if (e.ANTHROPIC_API_KEY) out.push(new AnthropicSearchProvider(e.ANTHROPIC_API_KEY));
  return out;
}

export function isWebSearchConfigured(): boolean {
  return webSearchProviders().length > 0;
}

/** Search the web and trace every attempt, so every external call is in the trace (spec §11). */
export async function searchWeb(sink: TraceSink, traceId: string, query: string, count = 6): Promise<WebSearchResponse> {
  const providers = webSearchProviders();
  if (!providers.length) {
    return { ok: false, errorMessage: 'Web search is not configured. Add a Brave, Gemini or Anthropic key with the key icon (top right).', durationMs: 0 };
  }
  const errors: string[] = [];
  let durationMs = 0;
  for (const provider of providers) {
    const res = await tracedSearch(sink, traceId, provider, query, count);
    durationMs += res.durationMs;
    if (res.ok) return { ...res, durationMs };
    log.warn({ provider: provider.id, error: res.errorMessage }, 'Web search failed; trying the next service');
    errors.push(res.errorMessage);
  }
  return { ok: false, errorMessage: errors.join(' Then: '), durationMs };
}

async function tracedSearch(sink: TraceSink, traceId: string, provider: WebSearchProvider, query: string, count: number): Promise<WebSearchResponse> {
  const startMs = Date.now();
  const res = await provider.search(query, count);
  const endMs = startMs + res.durationMs;
  await recordWebSearch(sink, {
    traceId,
    provider: provider.id,
    query,
    results: res.ok ? res.results.length : 0,
    startMs,
    endMs,
    error: res.ok ? undefined : res.errorMessage,
  });
  // Grounded searches run a model; its tokens are billed, so they are traced too.
  if (res.ok && res.modelUsage) {
    const u = res.modelUsage;
    await recordLlmCall(sink, {
      traceId,
      agent: 'web-search',
      purpose: 'grounding',
      provider: u.provider,
      requestModel: u.model,
      responseModel: u.model,
      startMs,
      endMs,
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      cacheReadTokens: u.cacheReadTokens,
    });
  }
  return res;
}
