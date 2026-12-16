import { describe, expect, it, vi } from 'vitest';
import type { WebSearchResponse } from '../providers/search/types';

const fake = vi.hoisted(() => ({ env: {} as Record<string, string | undefined>, response: null as unknown }));
vi.mock('../env', () => ({ env: () => fake.env }));
vi.mock('../providers/search/gemini', () => ({
  GeminiSearchProvider: class {
    readonly id = 'gemini';
    readonly label = 'Gemini (Google Search)';
    async search(): Promise<WebSearchResponse> {
      return fake.response as WebSearchResponse;
    }
  },
}));
vi.mock('../providers/search/anthropic', () => ({
  AnthropicSearchProvider: class {
    readonly id = 'anthropic';
    readonly label = 'Claude web search';
    async search(): Promise<WebSearchResponse> {
      return { ok: true, durationMs: 3, results: [{ title: 'Backup', url: 'https://example.org/b', snippet: 'From Claude.' }] };
    }
  },
}));

const { searchWeb, webSearchProviders } = await import('../providers/search');
const ids = () => webSearchProviders().map((p) => p.id);

describe('choosing a web search service', () => {
  it('orders Brave, then Gemini (with a key and a model), then Claude', () => {
    fake.env = { BRAVE_SEARCH_API_KEY: 'b', GEMINI_API_KEY: 'g', GEMINI_DEFAULT_MODEL: 'm', ANTHROPIC_API_KEY: 'a' };
    expect(ids()).toEqual(['brave', 'gemini', 'anthropic']);
    fake.env = { GEMINI_API_KEY: 'g', ANTHROPIC_API_KEY: 'a' };
    expect(ids()).toEqual(['anthropic']);
    fake.env = {};
    expect(ids()).toEqual([]);
  });

  it('falls through to the next service when one fails, and traces both attempts', async () => {
    fake.env = { GEMINI_API_KEY: 'g', GEMINI_DEFAULT_MODEL: 'm', ANTHROPIC_API_KEY: 'a' };
    fake.response = { ok: false, durationMs: 2, errorMessage: 'Gemini search failed: 429' };
    const spans: string[] = [];
    const sink = { appendSpan: async (s: string) => void spans.push(s), readSpans: async () => spans.join('\n') };
    const res = await searchWeb(sink, 't', 'q');
    expect(res.ok && res.results[0]?.url).toBe('https://example.org/b');
    expect(spans.filter((s) => s.includes('"web_search"'))).toHaveLength(2);
    expect(spans[0]).toContain('Gemini search failed: 429');
  });

  it('traces both the search and the tokens Gemini spent running it', async () => {
    fake.env = { GEMINI_API_KEY: 'g', GEMINI_DEFAULT_MODEL: 'm' };
    fake.response = {
      ok: true,
      durationMs: 5,
      results: [{ title: 'Saigon', url: 'https://example.org/saigon', snippet: 'Saigon fell in 1975.' }],
      modelUsage: { provider: 'gemini', model: 'm', inputTokens: 100, outputTokens: 50, cacheReadTokens: 0 },
    };
    const spans: string[] = [];
    const sink = { appendSpan: async (s: string) => void spans.push(s), readSpans: async () => spans.join('\n') };
    const res = await searchWeb(sink, 't', 'fall of Saigon');
    expect(res.ok).toBe(true);
    expect(spans).toHaveLength(2);
    expect(spans[0]).toContain('"web_search"');
    expect(spans[1]).toContain('"gen_ai.usage.output_tokens","value":{"intValue":"50"}');
  });
});
