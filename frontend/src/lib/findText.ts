/** Words to go to in an open file: where a search found them. `seq` tells one click from the next. */
export interface FindTarget {
  from: number;
  text: string;
  seq: number;
}

/** Where the words are now: at the place they were found, or, if the text has moved since, the nearest place that has them. */
export function locate(doc: string, target: { from: number; text: string }): number | null {
  const { from, text } = target;
  if (!text) return null;
  if (doc.startsWith(text, from)) return from;
  const [before, after] = [doc.lastIndexOf(text, from), doc.indexOf(text, from)];
  if (before < 0 || after < 0) return before < 0 && after < 0 ? null : Math.max(before, after);
  return from - before <= after - from ? before : after;
}
