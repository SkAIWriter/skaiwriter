import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import { createLogger } from '../../logger';
import type { WebSearchProvider, WebSearchResponse, WebSearchResult } from './types';

const log = createLogger('GeminiSearch');

const TIMEOUT_MS = 60_000;
const REDIRECT_TIMEOUT_MS = 5_000;
const SNIPPET_CAP = 500;
/** Grounding links go through Google's redirect host; the fact-checker cites the real page. */
const REDIRECT_HOST = 'vertexaisearch.cloud.google.com';

/**
 * Web search through Gemini's Grounding with Google Search. Gemini runs the search and
 * answers; the sources it grounded on become the results, each with the passages of its
 * answer that rest on that source as the snippet.
 */
export class GeminiSearchProvider implements WebSearchProvider {
  readonly id = 'gemini' as const;
  readonly label = 'Gemini (Google Search)';
  private readonly client: GoogleGenAI;

  constructor(
    apiKey: string,
    private readonly model: string,
  ) {
    this.client = new GoogleGenAI({ apiKey });
  }

  async search(query: string, count: number): Promise<WebSearchResponse> {
    const started = Date.now();
    let response: GenerateContentResponse;
    try {
      response = await this.client.models.generateContent({
        model: this.model,
        contents: [
          {
            role: 'user',
            parts: [{ text: `Search the web for: ${query.trim()}\n\nSay briefly and factually what reliable sources say. Do not speculate.` }],
          },
        ],
        config: { tools: [{ googleSearch: {} }], abortSignal: AbortSignal.timeout(TIMEOUT_MS) },
      });
    } catch (err) {
      log.warn({ err }, 'Gemini search failed');
      return { ok: false, errorMessage: `Gemini search failed: ${err instanceof Error ? err.message : String(err)}`, durationMs: Date.now() - started };
    }

    const meta = response.candidates?.[0]?.groundingMetadata;
    const chunks = meta?.groundingChunks ?? [];
    const passages = new Map<number, string[]>();
    for (const s of meta?.groundingSupports ?? []) {
      const text = s.segment?.text?.trim();
      if (!text) continue;
      for (const i of s.groundingChunkIndices ?? []) passages.set(i, [...(passages.get(i) ?? []), text]);
    }
    const answer = (response.text ?? '').trim();

    const found = chunks
      .map((c, i) => ({ title: c.web?.title?.trim() ?? '', uri: c.web?.uri?.trim() ?? '', snippet: (passages.get(i) ?? [answer]).join(' ').slice(0, SNIPPET_CAP) }))
      .filter((r) => r.uri)
      .slice(0, count);
    const results: WebSearchResult[] = await Promise.all(
      found.map(async (r) => ({ title: r.title || r.uri, url: await resolveRedirect(r.uri), snippet: r.snippet })),
    );

    const usage = response.usageMetadata;
    return {
      ok: true,
      results,
      durationMs: Date.now() - started,
      modelUsage: {
        provider: 'gemini',
        model: response.modelVersion ?? this.model,
        inputTokens: usage?.promptTokenCount ?? 0,
        outputTokens: (usage?.candidatesTokenCount ?? 0) + (usage?.thoughtsTokenCount ?? 0),
        cacheReadTokens: usage?.cachedContentTokenCount ?? 0,
      },
    };
  }
}

/** Follow one hop of Google's redirect link to the page itself; keep the link if that fails. */
async function resolveRedirect(uri: string): Promise<string> {
  try {
    if (new URL(uri).host !== REDIRECT_HOST) return uri;
    const res = await fetch(uri, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(REDIRECT_TIMEOUT_MS) });
    return res.headers.get('location') ?? uri;
  } catch {
    return uri;
  }
}
