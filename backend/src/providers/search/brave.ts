import { createLogger } from '../../logger';
import type { WebSearchProvider, WebSearchResponse, WebSearchResult } from './types';

const log = createLogger('BraveSearch');

const BRAVE_WEB_SEARCH_URL = 'https://api.search.brave.com/res/v1/web/search';
const FETCH_TIMEOUT_MS = 10_000;
const MAX_COUNT = 20;
const SNIPPET_CAP = 500;

interface BraveWebResult {
  title?: unknown;
  url?: unknown;
  description?: unknown;
}

function asString(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export class BraveSearchProvider implements WebSearchProvider {
  readonly id = 'brave' as const;
  readonly label = 'Brave';

  constructor(private readonly apiKey: string) {}

  async search(query: string, count: number): Promise<WebSearchResponse> {
    const url = new URL(BRAVE_WEB_SEARCH_URL);
    url.searchParams.set('q', query.trim());
    url.searchParams.set('count', String(Math.min(MAX_COUNT, Math.max(1, Math.trunc(count)))));
    const started = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { Accept: 'application/json', 'X-Subscription-Token': this.apiKey },
      });
      const durationMs = Date.now() - started;
      if (!res.ok) {
        return { ok: false, errorMessage: `Brave Search returned ${res.status}`, durationMs, statusCode: res.status };
      }
      const body = (await res.json()) as { web?: { results?: BraveWebResult[] } };
      const results: WebSearchResult[] = [];
      for (const r of body.web?.results ?? []) {
        const title = asString(r.title).trim();
        const link = asString(r.url).trim();
        if (title && link) results.push({ title, url: link, snippet: asString(r.description).trim().slice(0, SNIPPET_CAP) });
      }
      return { ok: true, results: results.slice(0, count), durationMs };
    } catch (err: unknown) {
      const aborted = err instanceof Error && err.name === 'AbortError';
      log.warn({ err, aborted }, 'Brave Search request failed');
      return {
        ok: false,
        errorMessage: aborted ? `Brave Search timed out after ${FETCH_TIMEOUT_MS}ms` : `Brave Search failed: ${err instanceof Error ? err.message : String(err)}`,
        durationMs: Date.now() - started,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
