import { diffLines } from 'diff';
import type { FileChange, MergePassage } from '@skai/shared';

/**
 * A proposed change as passages the author can accept or reject one by one (spec §10.4). The
 * split is mechanical, by lines, so it works in any language: nothing here reads the words. It is
 * worked out the same way each time, so a passage's number stays its own while the merge waits.
 */
export function passagesOf(change: Pick<FileChange, 'before' | 'after'>): MergePassage[] {
  const before = change.before ?? '';
  const out: MergePassage[] = [];
  let n = 0;
  for (const part of diffLines(before, change.after)) {
    const last = out.at(-1);
    if (!part.added && !part.removed) {
      out.push({ kind: 'same', text: part.value });
    } else if (last?.kind === 'change') {
      if (part.added) last.after += part.value;
      else last.before += part.value;
    } else {
      out.push({ kind: 'change', n: n++, before: part.removed ? part.value : '', after: part.added ? part.value : '' });
    }
  }
  // The passages must put both texts back exactly; if they ever don't, the file is one passage.
  if (rebuild(out, new Set()) !== change.after || rebuild(out, new Set(Array.from({ length: n }, (_, i) => i))) !== before) {
    return [{ kind: 'change', n: 0, before, after: change.after }];
  }
  return out;
}

/** The file with the rejected passages left as they were. */
export function rebuild(passages: MergePassage[], rejected: ReadonlySet<number>): string {
  return passages.map((p) => (p.kind === 'same' ? p.text : rejected.has(p.n) ? p.before : p.after)).join('');
}

/**
 * What the author decides in one change, as ids: a changed chapter passage by passage; sauce, and
 * a new or removed chapter, as a whole file (reading sauce fact by fact is tedious, and half a
 * new chapter is no chapter).
 */
export function unitsOf(change: FileChange): string[] {
  if (change.kind === 'sauce' || change.before === null || change.after === '') return [change.path];
  return passagesOf(change).flatMap((p) => (p.kind === 'change' ? [`${change.path}#${p.n}`] : []));
}
