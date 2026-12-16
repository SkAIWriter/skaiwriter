/** Provider-agnostic web search, one interface over several search services. */
export type WebSearchProviderId = 'brave' | 'gemini' | 'anthropic';

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

/** Token usage when the search itself ran a model (Gemini grounding), so its cost is traced too. */
export interface SearchModelUsage {
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
}

export type WebSearchResponse =
  | { ok: true; results: WebSearchResult[]; durationMs: number; modelUsage?: SearchModelUsage }
  | { ok: false; errorMessage: string; durationMs: number; statusCode?: number };

export interface WebSearchProvider {
  readonly id: WebSearchProviderId;
  /** Shown to the author, e.g. "Brave". */
  readonly label: string;
  search(query: string, count: number): Promise<WebSearchResponse>;
}
