import Anthropic from '@anthropic-ai/sdk';
import { createLogger } from '../../logger';
import type { WebSearchProvider, WebSearchResponse, WebSearchResult } from './types';

const log = createLogger('ClaudeSearch');

/** A mid-priced model that has the current web search tool; search needs little reasoning. */
const SEARCH_MODEL = 'claude-sonnet-5-5';
const MAX_TOKENS = 4000;
const TIMEOUT_MS = 90_000;
const SNIPPET_CAP = 500;

/**
 * Web search through Claude's server-side web search tool. Claude runs one search and
 * answers with citations; the results it searched become the results, and the text it
 * cited from each page becomes that result's snippet.
 */
export class AnthropicSearchProvider implements WebSearchProvider {
  readonly id = 'anthropic' as const;
  readonly label = 'Claude web search';
  private readonly client: Anthropic;

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey, timeout: TIMEOUT_MS });
  }

  async search(query: string, count: number): Promise<WebSearchResponse> {
    const started = Date.now();
    let message: Anthropic.Message;
    try {
      message = await this.client.messages.create({
        model: SEARCH_MODEL,
        max_tokens: MAX_TOKENS,
        // The basic tool on purpose: the newer one filters results with code execution, which
        // costs about twice the tokens and leaves the answer without citations (tested 2026-11-29).
        tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 1 }],
        messages: [{ role: 'user', content: `Search the web for: ${query.trim()}\n\nSay briefly and factually what reliable sources say, citing them. Do not speculate.` }],
      });
    } catch (err) {
      log.warn({ err }, 'Claude web search failed');
      return { ok: false, errorMessage: `Claude web search failed: ${err instanceof Error ? err.message : String(err)}`, durationMs: Date.now() - started };
    }

    const cited = new Map<string, string[]>();
    const answer: string[] = [];
    const found: { title: string; url: string }[] = [];
    let searchError = '';
    for (const block of message.content) {
      if (block.type === 'web_search_tool_result') {
        if (Array.isArray(block.content)) found.push(...block.content.map((r) => ({ title: r.title, url: r.url })));
        else searchError = block.content.error_code;
      }
      if (block.type === 'text') {
        answer.push(block.text);
        for (const c of block.citations ?? []) {
          if (c.type === 'web_search_result_location') cited.set(c.url, [...(cited.get(c.url) ?? []), c.cited_text]);
        }
      }
    }
    const durationMs = Date.now() - started;
    if (!found.length && searchError) return { ok: false, errorMessage: `Claude web search returned ${searchError}`, durationMs };

    const results: WebSearchResult[] = found
      // Cited pages first: Claude found something on them.
      .sort((a, b) => Number(cited.has(b.url)) - Number(cited.has(a.url)))
      .slice(0, count)
      .map((r) => ({ title: r.title || r.url, url: r.url, snippet: (cited.get(r.url) ?? [answer.join('').trim()]).join(' ').slice(0, SNIPPET_CAP) }));

    return {
      ok: true,
      results,
      durationMs,
      modelUsage: {
        provider: 'anthropic',
        model: message.model,
        inputTokens: message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0),
        outputTokens: message.usage.output_tokens,
        cacheReadTokens: message.usage.cache_read_input_tokens ?? 0,
      },
    };
  }
}
