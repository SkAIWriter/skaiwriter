import type { WebSource } from '@skai/shared';
import type { WebSearchResult } from '../providers/search/types';
import { scanFacts } from './provenance';

/** Search results an agent was given as evidence. */
export function consulted(query: string, results: WebSearchResult[]): WebSource[] {
  return results.map((r) => ({ url: r.url, title: r.title, query, use: 'consulted' as const }));
}

/** Sources cited by sauce facts tagged web:<url>, across the given sauce text. */
export function citedIn(...contents: string[]): WebSource[] {
  return contents.flatMap((content) =>
    scanFacts('', content)
      .map((f) => f.provenance?.source)
      .filter((s): s is string => !!s?.startsWith('web:'))
      .map((s) => ({ url: s.slice('web:'.length), title: '', query: '', use: 'cited' as const })),
  );
}

/** One entry per URL; a citation outranks a consultation, and a known title or query is kept. */
export function dedupeSources(sources: WebSource[]): WebSource[] {
  const byUrl = new Map<string, WebSource>();
  for (const s of sources) {
    const prior = byUrl.get(s.url);
    byUrl.set(s.url, prior ? { url: s.url, title: prior.title || s.title, query: prior.query || s.query, use: prior.use === 'cited' || s.use === 'cited' ? 'cited' : 'consulted' } : s);
  }
  return [...byUrl.values()];
}
