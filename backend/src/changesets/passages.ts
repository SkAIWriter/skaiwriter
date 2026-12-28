import { passagesOf, type FileChange } from '@skai/shared';

/**
 * What the author decides in one change, as ids: a changed chapter passage by passage; sauce, and
 * a new or removed chapter, as a whole file (reading sauce fact by fact is tedious, and half a
 * new chapter is no chapter).
 */
export function unitsOf(change: FileChange): string[] {
  if (change.kind === 'sauce' || change.before === null || change.after === '') return [change.path];
  return passagesOf(change).flatMap((p) => (p.kind === 'change' ? [`${change.path}#${p.n}`] : []));
}
