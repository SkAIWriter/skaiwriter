import { passagesOf } from '@skai/shared';
import { diffWordsWithSpace } from 'diff';
import type { FileChange, LearnedPatterns, MergeReview, Proposal, ReplacePattern } from '@skai/shared';
import { unitsOf } from './passages';

/**
 * Patterns the author teaches while reviewing a merge (spec §10.4): the exact replacements a change
 * makes, such as two spaces for one. A change made only of replacements the author has accepted is
 * accepted by itself, and one made only of rejected ones is rejected; anything else comes to them.
 * Matching is exact text, never a judgment about the words, so it works in any language.
 */

const same = (a: ReplacePattern, b: ReplacePattern) => a.before === b.before && a.after === b.after;
const without = (list: ReplacePattern[], gone: ReplacePattern[]) => list.filter((p) => !gone.some((g) => same(p, g)));

/** The different replacements between two texts, as the page marks them (`DiffPassage` splits the text the same way). */
function replacements(before: string, after: string): ReplacePattern[] {
  const out: ReplacePattern[] = [];
  let open: ReplacePattern | null = null;
  for (const part of diffWordsWithSpace(before, after)) {
    if (!part.added && !part.removed) {
      open = null;
      continue;
    }
    if (!open) out.push((open = { before: '', after: '' }));
    if (part.removed) open.before += part.value;
    else open.after += part.value;
  }
  return out.filter((p, i) => out.findIndex((q) => same(p, q)) === i);
}

/** Each unit's patterns. A new or removed file replaces nothing, so it has none and always comes to the author. */
export function patternsIn(change: FileChange): Record<string, ReplacePattern[]> {
  const units = unitsOf(change);
  if (change.before === null || change.after === '') return Object.fromEntries(units.map((id) => [id, []]));
  const passages = passagesOf(change).flatMap((p) => (p.kind === 'change' ? [{ id: `${change.path}#${p.n}`, patterns: replacements(p.before, p.after) }] : []));
  if (units.length === 1 && units[0] === change.path) {
    const all = passages.flatMap((p) => p.patterns);
    return { [change.path]: all.filter((p, i) => all.findIndex((q) => same(p, q)) === i) };
  }
  return Object.fromEntries(passages.map((p) => [p.id, p.patterns]));
}

const NONE: LearnedPatterns = { accept: [], reject: [] };

/** Add a change's patterns to what is accepted or rejected. One that would be in both lists is in neither. */
export function learn(learned: LearnedPatterns = NONE, patterns: ReplacePattern[], accept: boolean): LearnedPatterns {
  const [to, other] = accept ? [learned.accept, learned.reject] : [learned.reject, learned.accept];
  const torn = patterns.filter((p) => other.some((q) => same(p, q)));
  const added = [...to, ...without(without(patterns, torn), to)];
  const kept = without(other, torn);
  return accept ? { accept: added, reject: kept } : { accept: kept, reject: added };
}

export function forget(learned: LearnedPatterns = NONE, pattern: ReplacePattern): LearnedPatterns {
  return { accept: without(learned.accept, [pattern]), reject: without(learned.reject, [pattern]) };
}

/**
 * Answer every change the author hasn't, by what they taught. Answers given this way before are
 * worked out again, so one that rested on a pattern since taken back comes to the author after all.
 * Changes `review` in place; the author's own answers are never touched.
 */
export function applyLearned(proposal: Proposal, review: MergeReview): void {
  const { accept, reject } = review.learned ?? NONE;
  for (const [id, v] of Object.entries(review.changes)) if (v.learned) delete review.changes[id];
  if (!accept.length && !reject.length) return;
  const all = (patterns: ReplacePattern[], list: ReplacePattern[]) => patterns.length > 0 && patterns.every((p) => list.some((q) => same(p, q)));
  for (const change of proposal.fileChanges) {
    for (const [id, patterns] of Object.entries(patternsIn(change))) {
      if (review.changes[id]) continue;
      if (all(patterns, accept)) review.changes[id] = { accept: true, reason: '', learned: true };
      else if (all(patterns, reject)) review.changes[id] = { accept: false, reason: '', learned: true };
    }
  }
}
