import { wordsOf } from '@skai/shared';
/** Text comparison by runs of words, shared by author share, candidate survival and keep-exact checks. */

/** Default run length: five words in a row is rarely a coincidence. */
export const SHINGLE = 5;

export function words(text: string): string[] {
  return wordsOf(text.toLocaleLowerCase().replace(/[\u2018\u2019]/g, "'"));
}

export function shingles(w: string[], n = SHINGLE): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + n <= w.length; i++) out.add(w.slice(i, i + n).join(' '));
  return out;
}

/** Percent of a text's words that sit inside a run of n words found in any of the sources. */
export function overlapPercent(text: string, sources: string[], n = SHINGLE): number {
  const w = words(text);
  if (w.length < n) return 0;
  const known = new Set<string>();
  for (const s of sources) for (const g of shingles(words(s), n)) known.add(g);
  const covered = new Array<boolean>(w.length).fill(false);
  for (let i = 0; i + n <= w.length; i++) {
    if (known.has(w.slice(i, i + n).join(' '))) for (let j = i; j < i + n; j++) covered[j] = true;
  }
  return Math.round((covered.filter(Boolean).length / w.length) * 100);
}
