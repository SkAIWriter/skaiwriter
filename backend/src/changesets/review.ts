import { passagesOf, rebuild, imagesIn, versionName, type ChangeSet, type FileChange, type Intent, type MergeAnswer, type MergeDecision, type MergeExclusion, type MergeKind, type MergeReview, type Proposal, type RejectedChange } from '@skai/shared';
import { unitsOf } from './passages';
import { DRAFT_PREFIX, makeIntent, type NewIntent } from './service';

/** A file's name as the author knows it: chapter-03.md, characters/mara.md. */
export function nameOf(change: Pick<FileChange, 'path'>): string {
  return change.path.slice(change.path.indexOf('/') + 1);
}

/** In a squash a rejection comes back as an intent only when the author said what they want instead. */
export function redoFor(kind: MergeKind): (reason: string) => boolean {
  return kind === 'squash' ? (reason) => reason.trim() !== '' : () => true;
}

/** The note every excluded change carries back into the intents (spec §10.4). */
export const EXCLUDED_NOTE = 'The author decided to exclude this change from the last merge.';

export class ExclusionError extends Error {}

/**
 * The author rejected changes in the review (spec §10.4): they leave the proposal and go back into
 * the intents, each with a note in front, to merge later. The rest is accepted. A file rejected in
 * part keeps its other passages.
 *
 * Sauce the merge added from the final draft is held back with a new or composed chapter that was
 * rejected whole (`holdsSauceBack`), since it may describe the words that were turned down. Until
 * 2026-12-06 it was then lost: no intent brought it back (review fault 8). Now one intent asks the
 * next merge to bring sauce up to date with the chapters that were kept. For a smaller rejection
 * the sauce stays, and the intent asks the next merge to correct it. Pictures planned in rejected
 * text are not made.
 *
 * `redo` says which rejections come back as intents, by the author's reason: every one, or in a
 * squash only those that ask for something, since rejecting a correction just puts the old text back.
 *
 * Changes `cs` in place and returns the intents added, which wait for the next merge.
 */
export function excludeChanges(cs: ChangeSet & { proposal: Proposal }, excluded: MergeExclusion[], authorRef: string, redo: (reason: string) => boolean = () => true): Intent[] {
  const proposal = cs.proposal;
  const byPath = new Map(proposal.fileChanges.map((c) => [c.path, c]));
  const unknown = excluded.filter((r) => !byPath.has(r.path));
  if (unknown.length) throw new ExclusionError(`The proposal has no change to ${unknown.map((r) => r.path).join(', ')}`);
  if (!excluded.length) return [];

  const at = new Date().toISOString();
  const all = excluded.map((r) => ({ change: byPath.get(r.path) as FileChange, reason: r.reason.trim(), passages: r.passages }));
  const parts = all.filter((r) => r.passages.length);
  const partIntents = parts.map((r) => ({ ...r, passages: r.passages.filter((p) => redo(p.reason)) })).filter((r) => r.passages.length).map((r) => makeIntent(redoPassages(r, cs.intents, authorRef)));
  for (const r of parts) {
    cs.rejected.push({ at, change: { ...r.change }, reason: r.passages.map((p) => p.reason.trim()).filter(Boolean).join('; '), authorRef, heldBack: false });
    r.change.after = rebuild(passagesOf(r.change), new Set(r.passages.map((p) => p.n)));
  }
  const chosen = all.filter((r) => !r.passages.length);
  const excludedPaths = new Set(chosen.map((r) => r.change.path));
  const heldBack = chosen.some((r) => holdsSauceBack(r.change, proposal)) ? proposal.fileChanges.filter((c) => proposal.sauceFromDraft.includes(c.path) && !excludedPaths.has(c.path)) : [];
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
  const partDraft = new Map(parts.map((r) => [r.change.path.slice(DRAFT_PREFIX.length), new Set(imagesIn(r.change.after).map((i) => i.id))]));
  const planned = proposal.plannedImages.filter((p) => !excludedDraft.has(p.path) && (partDraft.get(p.path)?.has(p.id) ?? true));
  if (planned.length < proposal.plannedImages.length) {
    proposal.plannedImagesUsd = proposal.plannedImages.length ? (proposal.plannedImagesUsd * planned.length) / proposal.plannedImages.length : 0;
    proposal.plannedImages = planned;
  }

  const covered = new Set(proposal.intentIds ?? cs.intents.map((i) => i.id));
  const added = [...partIntents, ...chosen.filter((r) => redo(r.reason)).map((r) => makeIntent(redoIntent(r, cs.intents, covered, authorRef)))];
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

/** Rejecting this chapter whole takes with it the sauce written from the final draft: only when the chapter itself was the merge's writing. */
function holdsSauceBack(change: FileChange, proposal: Proposal): boolean {
  return change.kind === 'draft' && (change.before === null || proposal.ensembles.some((e) => e.path === change.path));
}

const SAUCE_FOLLOWS = 'Where sauce records something only the rejected text said, correct sauce to match the draft as it stands.';

/** The intent that brings rejected passages back: what each was, what was proposed, and why it was turned down. */
function redoPassages(r: { change: FileChange; passages: MergeExclusion['passages'] }, intents: Intent[], authorRef: string): NewIntent {
  const rejected = new Map(r.passages.map((p) => [p.n, p.reason.trim()]));
  const asked = intents.filter((i) => r.change.intentIds.includes(i.id));
  return {
    source: 'chat',
    summary: `Redo ${r.passages.length === 1 ? 'a passage' : `${r.passages.length} passages`} in ${nameOf(r.change)}, rejected from the last merge`,
    detail: [
      EXCLUDED_NOTE,
      `Only the passages below of ${nameOf(r.change)} were rejected; the rest of that file's change was accepted and is in the draft. The author's reasons decide what to do with each; without one, leave the passage as it is unless what was asked for still needs it.`,
      ...passagesOf(r.change).flatMap((p) =>
        p.kind === 'change' && rejected.has(p.n)
          ? [`### Rejected: ${rejected.get(p.n) || 'no reason given'}\n\nThe draft has:\n\n${quoted(p.before)}\n\nThe merge proposed:\n\n${quoted(p.after)}`]
          : [],
      ),
      asked.length ? `The file's change was made for:\n${asked.map((i) => `- ${i.summary}: ${i.detail}`).join('\n')}` : '',
      SAUCE_FOLLOWS,
    ]
      .filter(Boolean)
      .join('\n\n'),
    verbatim: [],
    authorRef,
  };
}

function quoted(text: string): string {
  return text.trim() ? text.trimEnd().split('\n').map((l) => `> ${l}`).join('\n') : '(nothing)';
}

/* ------------------------------------------------------------------ */
/* The review: open decisions, and what the author made of them        */
/* ------------------------------------------------------------------ */

/** A finding the writers did not fix and that is more than information. */
export function isOpen(f: Proposal['findings'][number]): boolean {
  return !f.resolved && (f.escalated || f.severity !== 'info');
}

/**
 * Everything the agents left open, as one list: the Producer's questions, the fixes it recommends,
 * and every open finding its write-up did not deal with. A finding it said nothing about is
 * listed, so none is dropped silently. Ids hold while the merge waits: the proposal doesn't change.
 */
export function decisionsOf(proposal: Proposal): MergeDecision[] {
  return [
    ...proposal.questions.map((q, i) => ({ id: `question-${i}`, from: 'Producer', text: q.text, suggestion: q.suggestion ?? '' })),
    ...proposal.proposedFixes.map((f, i) => ({ id: `fix-${i}`, from: 'Producer', text: f, suggestion: f })),
    ...proposal.findings.flatMap((f, i) => (isOpen(f) && !f.settledBy ? [{ id: `finding-${i}`, from: f.agent, text: f.ruling ? `${f.text}\n\nThe Producer ruled: ${f.ruling}` : f.text, suggestion: f.suggestion ?? '' }] : [])),
  ];
}

/** What the author turned down, by file: the whole file when they rejected all of it. */
export function exclusionsOf(proposal: Proposal, review: MergeReview): MergeExclusion[] {
  return proposal.fileChanges.flatMap((change) => {
    const units = unitsOf(change);
    const rejected = units.flatMap((id) => (review.changes[id]?.accept === false ? [{ id, reason: review.changes[id]?.reason.trim() ?? '' }] : []));
    if (!rejected.length) return [];
    if (rejected.length === units.length) return [{ path: change.path, reason: [...new Set(rejected.map((r) => r.reason).filter(Boolean))].join('; '), passages: [] }];
    return [{ path: change.path, reason: '', passages: rejected.map((r) => ({ n: Number(r.id.slice(r.id.lastIndexOf('#') + 1)), reason: r.reason })) }];
  });
}

/** The decisions that ask for something, each with the author's answer. One left alone, or skipped, asks for nothing. */
function decided(proposal: Proposal, review: MergeReview): { decision: MergeDecision; answer: MergeAnswer }[] {
  return decisionsOf(proposal).flatMap((decision) => {
    const answer = review.decisions[decision.id];
    return answer && answer.choice !== 'leave' ? [{ decision, answer }] : [];
  });
}

const askedFor = (d: MergeDecision, a: MergeAnswer) => (a.choice === 'suggested' ? `Do what was suggested: ${d.suggestion}` : `In the author's words: ${a.text.trim()}`);

const SUMMARY_CHARS = 110;

/** What the author decided about each open point, as intents for the next merge. */
export function decisionIntents(proposal: Proposal, review: MergeReview, authorRef: string): Intent[] {
  return decided(proposal, review).map(({ decision, answer }) => {
    const said = Array.from((answer.choice === 'suggested' ? decision.suggestion : answer.text).replace(/\n/g, ' ').trim());
    return makeIntent({
      source: 'chat',
      summary: said.length > SUMMARY_CHARS ? `${said.slice(0, SUMMARY_CHARS).join('')}…` : said.join(''),
      detail: ['The author decided this open point while reviewing the last merge.', `The point, raised by ${decision.from}:\n${decision.text}`, `The author's decision. ${askedFor(decision, answer)}`].join('\n\n'),
      verbatim: [],
      authorRef,
    });
  });
}

/** The review as author input, or empty when the author rejected and asked for nothing. */
export function reviewText(proposal: Proposal, review: MergeReview, baseVersion: number): string {
  const lines = [
    ...exclusionsOf(proposal, review).flatMap((e) => (e.passages.length ? e.passages.map((p) => `- Rejected passage ${p.n + 1} of ${e.path}${p.reason ? `: ${p.reason}` : ''}`) : [`- Rejected ${e.path}${e.reason ? `: ${e.reason}` : ''}`])),
    ...decided(proposal, review).map(({ decision, answer }) => `- ${decision.from} raised: ${decision.text}\n  ${askedFor(decision, answer)}`),
  ];
  return lines.length ? `Reviewing the merge based on ${versionName(baseVersion)}:\n${lines.join('\n')}\n` : '';
}

/** What accepting now would do, in plain words. */
export function reviewOutcome(proposal: Proposal, review: MergeReview, baseVersion: number, kind: MergeKind): string[] {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  const units = proposal.fileChanges.flatMap(unitsOf);
  const rejections = units.flatMap((id) => (review.changes[id]?.accept === false ? [review.changes[id]?.reason ?? ''] : []));
  const rejected = rejections.length;
  const redone = rejections.filter(redoFor(kind)).length;
  const taught = units.filter((id) => review.changes[id]?.learned).length;
  const unseen = units.filter((id) => !review.changes[id]).length;
  const asks = decided(proposal, review).length;
  const skipped = decisionsOf(proposal).filter((d) => !review.decisions[d.id]).length;
  const whole = new Set(exclusionsOf(proposal, review).filter((e) => !e.passages.length).map((e) => e.path));
  const held = proposal.fileChanges.some((c) => whole.has(c.path) && holdsSauceBack(c, proposal)) ? proposal.sauceFromDraft.filter((p) => !whole.has(p)).length : 0;
  return [
    `${units.length - rejected} of ${n(units.length, 'change')} ${units.length - rejected === 1 ? 'goes' : 'go'} into ${versionName(baseVersion + 1)}${unseen ? `, ${unseen === units.length ? 'none of them looked at yet' : `including ${unseen} you haven't looked at`}` : ''}.`,
    ...(taught ? [`${n(taught, 'change was', 'changes were')} answered by the patterns you taught.`] : []),
    ...(rejected > redone ? [`${n(rejected - redone, 'rejected change')} ${rejected - redone === 1 ? 'keeps' : 'keep'} the text of ${versionName(baseVersion)}.`] : []),
    ...(redone ? [`${n(redone, 'rejected change')} ${redone === 1 ? 'goes' : 'go'} back into your intents, with your reasons.`] : []),
    ...(held ? [`${n(held, 'sauce file')} written from a chapter you rejected ${held === 1 ? 'is' : 'are'} held back too; an intent brings sauce up to date in the next merge.`] : []),
    ...(asks ? [kind === 'squash' ? `${n(asks, 'suggestion waits', 'suggestions wait')} as ${asks === 1 ? 'an intent' : 'intents'} for a full merge.` : `${n(asks, 'decision becomes an intent', 'decisions become intents')} for the next merge.`] : []),
    ...(skipped && kind === 'squash' ? [`${n(skipped, 'suggestion')} you didn't answer ${skipped === 1 ? 'is' : 'are'} dropped.`] : []),
    ...(skipped && kind !== 'squash' ? [`${n(skipped, 'open decision')} you skipped ${skipped === 1 ? 'is' : 'are'} left as ${skipped === 1 ? 'it is' : 'they are'}.`] : []),
  ];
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
      r.change.kind === 'draft' ? SAUCE_FOLLOWS : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    verbatim: [...new Set(asked.flatMap((i) => i.verbatim))],
    authorRef,
  };
}
