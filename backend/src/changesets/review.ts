import type { ChangeSet, FileChange, Intent, Proposal, RejectedChange } from '@skai/shared';
import { DRAFT_PREFIX, makeIntent, type NewIntent } from './service';

/** A file's name as the author knows it: chapter-03.md, characters/mara.md. */
export function nameOf(change: Pick<FileChange, 'path'>): string {
  return change.path.slice(change.path.indexOf('/') + 1);
}

/** The note every excluded change carries back into the intents (spec §10.4). */
export const EXCLUDED_NOTE = 'The author decided to exclude this change from the last merge.';

export class ExclusionError extends Error {}

/**
 * The author unticked changes at accept (spec §10.4): they leave the proposal and go back into
 * the intents, each with a note in front, to merge later. The rest is accepted.
 *
 * Sauce the merge added from the final draft is held back with an excluded chapter, since it may
 * describe the words that were turned down. Until 2026-12-06 it was then lost: no intent brought
 * it back (review fault 8). Now one intent asks the next merge to bring sauce up to date with the
 * chapters that were kept. Pictures planned in an excluded chapter are not made.
 *
 * Changes `cs` in place and returns the intents added, which wait for the next merge.
 */
export function excludeChanges(cs: ChangeSet & { proposal: Proposal }, excluded: { path: string; reason: string }[], authorRef: string): Intent[] {
  const proposal = cs.proposal;
  const byPath = new Map(proposal.fileChanges.map((c) => [c.path, c]));
  const unknown = excluded.filter((r) => !byPath.has(r.path));
  if (unknown.length) throw new ExclusionError(`The proposal has no change to ${unknown.map((r) => r.path).join(', ')}`);
  if (!excluded.length) return [];

  const at = new Date().toISOString();
  const chosen = excluded.map((r) => ({ change: byPath.get(r.path) as FileChange, reason: r.reason.trim() }));
  const excludedPaths = new Set(chosen.map((r) => r.change.path));
  const heldBack = chosen.some((r) => r.change.kind === 'draft') ? proposal.fileChanges.filter((c) => proposal.sauceFromDraft.includes(c.path) && !excludedPaths.has(c.path)) : [];
  const removed: RejectedChange[] = [
    ...chosen.map((r) => ({ at, change: r.change, reason: r.reason, authorRef, heldBack: false })),
    ...heldBack.map((change) => ({ at, change, reason: '', authorRef, heldBack: true })),
  ];
  const gone = new Set(removed.map((r) => r.change.path));
  cs.rejected.push(...removed);
  proposal.fileChanges = proposal.fileChanges.filter((c) => !gone.has(c.path));
  proposal.sauceFromDraft = proposal.sauceFromDraft.filter((p) => !gone.has(p));
  proposal.authorShare = proposal.authorShare.filter((a) => !gone.has(a.path));
  proposal.ensembles = proposal.ensembles.filter((e) => !gone.has(e.path));

  // Pictures follow their chapter: planned ones in an excluded chapter are not made.
  const excludedDraft = new Set(chosen.filter((r) => r.change.kind === 'draft').map((r) => r.change.path.slice(DRAFT_PREFIX.length)));
  const planned = proposal.plannedImages.filter((p) => !excludedDraft.has(p.path));
  if (planned.length < proposal.plannedImages.length) {
    proposal.plannedImagesUsd = proposal.plannedImages.length ? (proposal.plannedImagesUsd * planned.length) / proposal.plannedImages.length : 0;
    proposal.plannedImages = planned;
  }

  const covered = new Set(proposal.intentIds ?? cs.intents.map((i) => i.id));
  const added = chosen.map((r) => makeIntent(redoIntent(r, cs.intents, covered, authorRef)));
  if (heldBack.length) {
    const kept = proposal.fileChanges.filter((c) => c.kind === 'draft').map(nameOf);
    added.push(
      makeIntent({
        source: 'chat',
        summary: 'Bring sauce up to date with the chapters you kept',
        detail: [
          EXCLUDED_NOTE,
          `Because a chapter was excluded, the sauce the merge added from the final draft was held back with it: ${heldBack.map(nameOf).join(', ')}. ${kept.length ? `Add to sauce what the chapters that were kept (${kept.join(', ')}) introduced` : 'Add to sauce what the committed draft introduced'}: characters, events, places and threads it does not record yet. Leave out anything only the excluded chapter had.`,
        ].join('\n\n'),
        verbatim: [],
        authorRef,
      }),
    );
  }
  cs.intents.push(...added);
  return added;
}

/** The intent that brings an excluded change back: the note, what was asked for, and why it was turned down. */
function redoIntent(r: { change: FileChange; reason: string }, intents: Intent[], covered: Set<string>, authorRef: string): NewIntent {
  // Agents don't always say which intents a file serves; then it served the merge as a whole.
  const tagged = intents.filter((i) => r.change.intentIds.includes(i.id));
  const asked = tagged.length ? tagged : intents.filter((i) => !i.dropped && covered.has(i.id));
  return {
    source: 'chat',
    summary: `Redo the change to ${nameOf(r.change)}, excluded from the last merge`,
    detail: [
      EXCLUDED_NOTE,
      `It was the proposed change to the ${r.change.kind} file ${nameOf(r.change)}${r.reason ? `, excluded because: ${r.reason}` : ', excluded without a reason'}.`,
      asked.length ? `It was made for:\n${asked.map((i) => `- ${i.summary}: ${i.detail}`).join('\n')}` : '',
      'The excluded text is kept in the archived change-set. Do not propose it again as it was.',
    ]
      .filter(Boolean)
      .join('\n\n'),
    verbatim: [...new Set(asked.flatMap((i) => i.verbatim))],
    authorRef,
  };
}
