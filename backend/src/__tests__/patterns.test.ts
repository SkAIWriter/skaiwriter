import { describe, expect, it } from 'vitest';
import type { FileChange, MergeReview, Proposal } from '@skai/shared';
import { applyLearned, forget, learn, patternsIn } from '../changesets/patterns';

const change = (before: string | null, after: string, path = 'draft/chapter-01.md'): FileChange => ({ path, kind: 'draft', before, after, intentIds: [], rewritesVerbatim: [], writtenBy: [] });
const SPACES = { before: '  ', after: ' ' };
const HYPHEN = { before: ' ', after: '-' };

/** Six passages: spacing; spacing twice; a hyphen; spacing and a hyphen; spacing and a word; a new line. */
const BOOK = change(
  'One.  Two.\n\nA.  B.  C.\n\nthird party\n\nWell.  A third party\n\nIt is.  Red\n\nEnd.\n',
  'One. Two.\n\nA. B. C.\n\nthird-party\n\nWell. A third-party\n\nIt is. Blue\n\nEnd.\nMore.\n',
);
const unit = (n: number) => `draft/chapter-01.md#${n}`;

/** The review after the author answers some changes, teaching each one's patterns. */
function taught(...lessons: [number, boolean][]): MergeReview {
  const review: MergeReview = { changes: {}, decisions: {} };
  const patterns = patternsIn(BOOK);
  for (const [n, accept] of lessons) {
    review.changes[unit(n)] = { accept, reason: '' };
    review.learned = learn(review.learned, patterns[unit(n)] ?? [], accept);
    applyLearned({ fileChanges: [BOOK] } as unknown as Proposal, review);
  }
  return review;
}
const answers = (r: MergeReview) => Object.fromEntries(Object.entries(r.changes).map(([id, v]) => [Number(id.split('#')[1]), `${v.accept ? 'accept' : 'reject'}${v.learned ? '*' : ''}`]));

describe('patterns the author teaches the review (spec §10.4)', () => {
  it('are the exact replacements of each change, each once', () => {
    const p = patternsIn(BOOK);
    expect(p[unit(0)]).toEqual([SPACES]);
    expect(p[unit(1)]).toEqual([SPACES]);
    expect(p[unit(2)]).toEqual([HYPHEN]);
    expect(p[unit(3)]).toEqual([SPACES, HYPHEN]);
    // A new file replaces nothing, so there is nothing to learn from it.
    expect(patternsIn(change(null, 'New.\n'))).toEqual({ 'draft/chapter-01.md': [] });
  });

  it('answer a change only when every replacement in it was taught the same way', () => {
    expect(answers(taught([0, true]))).toEqual({ 0: 'accept', 1: 'accept*' });
    expect(answers(taught([0, false]))).toEqual({ 0: 'reject', 1: 'reject*' });
    expect(answers(taught([0, true], [2, true]))).toEqual({ 0: 'accept', 1: 'accept*', 2: 'accept', 3: 'accept*' });
    // One accepted pattern and one rejected in the same change: the author decides.
    expect(answers(taught([0, true], [2, false]))).toEqual({ 0: 'accept', 1: 'accept*', 2: 'reject' });
  });

  it('are in neither list when taught both ways, and what they had answered comes back', () => {
    const r = taught([0, true], [3, false]);
    expect(r.learned).toEqual({ accept: [], reject: [HYPHEN] });
    // The author's own answers stand; only what the pattern had answered is open again.
    expect(answers(r)).toEqual({ 0: 'accept', 3: 'reject', 2: 'reject*' });
  });

  it('can be taken back', () => {
    const r = taught([0, true]);
    r.learned = forget(r.learned, SPACES);
    applyLearned({ fileChanges: [BOOK] } as unknown as Proposal, r);
    expect(answers(r)).toEqual({ 0: 'accept' });
  });
});
