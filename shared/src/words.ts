/**
 * Words as the platform's language-aware segmenter finds them, so counts and comparisons hold
 * in languages that don't put spaces between words. The one word counter: never split on
 * spaces to count or compare words (the architecture test checks this).
 */
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });

export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const s of segmenter.segment(text)) if (s.isWordLike) out.push(s.segment);
  return out;
}

export function wordCount(text: string): number {
  let n = 0;
  for (const s of segmenter.segment(text)) if (s.isWordLike) n++;
  return n;
}
