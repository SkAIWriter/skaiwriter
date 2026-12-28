import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { versionName, type MergeAnswer, type MergeChange, type MergeDecision, type MergePassage, type MergeRecord, type MergeReview, type MergeReviewPatch, type MergeReviewState, type MergeVerdict } from '@skai/shared';
import { DiffPassage, DiffView } from '../DiffView';
import { Badge, Button, CapWarning, ErrorNote, usd } from '../ui';
import { ChangeDialog } from './ChangeDialog';
import type { MergeClient } from './mergeClient';

type Step = 'changes' | 'decisions' | 'save';
interface Unit {
  id: string;
  change: MergeChange;
}

/**
 * What the choices mean depends on the kind of merge. A squash only corrects, so rejecting puts the
 * old text back, and what is left over are suggestions the author approves for a full merge.
 */
const REVIEW_WORDS = {
  full: {
    step: 'Decisions',
    reject: () => '',
    reason: 'Why, or what you want instead (optional). It goes back into your intents with this.',
    intro: 'The agents left these open. Nothing here changes this version: what you ask for becomes an intent for the next merge. Anything you skip stays as it is.',
    none: 'The agents left nothing open.',
    suggested: "Do what's suggested",
    leave: 'Leave it',
    said: { suggested: 'You: do what is suggested', leave: 'You: leave it as it is' },
    kept: 'for the next merge',
    left: 'left as it is',
  },
  squash: {
    step: 'Suggestions',
    reject: (from: string) => `This puts back the text of ${from} here, your own edit of the passage included.`,
    reason: 'What you want instead (optional). With this it also becomes an intent; without, nothing more happens.',
    intro: 'These were noticed and not changed. The ones you approve wait as intents for a full merge. The rest are dropped.',
    none: 'There are no suggestions.',
    suggested: 'Approve',
    leave: 'Drop it',
    said: { suggested: 'You approved this', leave: 'You dropped this' },
    kept: 'for a full merge',
    left: 'dropped',
  },
};
type ReviewWords = (typeof REVIEW_WORDS)['full' | 'squash'];

/** Laid over what the record says until a poll brings the same. */
function overlay<T>(saved: Record<string, T>, mine: Record<string, T | null>): Record<string, T> {
  return Object.fromEntries(Object.entries({ ...saved, ...mine }).filter((e): e is [string, T] => e[1] !== null));
}

/**
 * Reviewing a finished merge (spec §10.4): each change as a diff to accept or reject, then each
 * open decision, then saving. Every choice is saved as it is made, so the author can leave and
 * come back. What saving will do is the engine's account, shown as given.
 */
export function Review({
  pid,
  record,
  review,
  client,
  busy,
  onChanged,
  onAccept,
  onClose,
  onOpenFile,
}: {
  pid: string;
  record: MergeRecord;
  review: MergeReviewState;
  client: MergeClient;
  busy: boolean;
  onChanged: () => Promise<unknown> | void;
  onAccept: () => void;
  onClose: () => void;
  onOpenFile: (path: string) => void;
}) {
  const [mine, setMine] = useState<{ changes: Record<string, MergeVerdict | null>; decisions: Record<string, MergeAnswer | null> }>({ changes: {}, decisions: {} });
  const answers: MergeReview = { changes: overlay(review.answers.changes, mine.changes), decisions: overlay(review.answers.decisions, mine.decisions) };
  const [saving, setSaving] = useState(0);
  const [error, setError] = useState<unknown>(null);
  // One save at a time, in the order the author clicked.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = (patch: Omit<MergeReviewPatch, 'mergeId'>) => {
    setMine((m) => ({ changes: { ...m.changes, ...patch.changes }, decisions: { ...m.decisions, ...patch.decisions } }));
    setSaving((n) => n + 1);
    setError(null);
    queue.current = queue.current.then(async () => {
      try {
        await client.review({ mergeId: review.mergeId, ...patch });
        await onChanged();
      } catch (err) {
        // Show only what is really saved.
        setMine({ changes: {}, decisions: {} });
        setError(err);
      } finally {
        setSaving((n) => n - 1);
      }
    });
  };

  const units = record.changes.flatMap((change) => change.units.map((id): Unit => ({ id, change })));
  const seen = units.filter((u) => answers.changes[u.id]).length;
  const answered = review.decisions.filter((d) => answers.decisions[d.id]).length;
  const [step, setStep] = useState<Step>(units.length && seen < units.length ? 'changes' : review.decisions.length && answered < review.decisions.length ? 'decisions' : 'save');
  const next = versionName(record.latestVersion + 1);
  const words = REVIEW_WORDS[record.parameters.kind === 'squash' ? 'squash' : 'full'];
  const steps: { id: Step; label: string; note: string }[] = [
    { id: 'changes', label: 'Changes', note: `${seen} of ${units.length}` },
    { id: 'decisions', label: words.step, note: `${answered} of ${review.decisions.length}` },
    { id: 'save', label: `Save ${next}`, note: '' },
  ];

  return (
    <section className="space-y-4" aria-label="Review">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={onClose}>
          <ArrowLeft size={14} /> Back
        </Button>
        <nav className="flex flex-1 flex-wrap gap-1" aria-label="Review steps">
          {steps.map((s, i) => (
            <button
              key={s.id}
              type="button"
              aria-current={s.id === step ? 'step' : undefined}
              onClick={() => setStep(s.id)}
              className={`rounded-md border px-3 py-1.5 text-sm ${s.id === step ? 'border-accent bg-accent/15 font-medium' : 'border-line text-muted hover:text-ink'}`}
            >
              {i + 1}. {s.label} {s.note && <span className="text-xs text-muted">{s.note}</span>}
            </button>
          ))}
        </nav>
        <span className="text-xs text-muted">{saving ? 'Saving…' : 'Your choices are kept if you leave.'}</span>
      </div>
      <ErrorNote error={error} />
      {step === 'changes' && (
        <Changes pid={pid} mergeId={review.mergeId} units={units} answers={answers.changes} words={words} from={versionName(record.latestVersion)} client={client} onDecide={(changes) => save({ changes })} onDone={() => setStep(review.decisions.length ? 'decisions' : 'save')} onOpenFile={onOpenFile} />
      )}
      {step === 'decisions' && <Decisions decisions={review.decisions} answers={answers.decisions} words={words} onAnswer={(id, a) => save({ decisions: { [id]: a } })} onDone={() => setStep('save')} />}
      {step === 'save' && <Save outcome={review.outcome} next={next} client={client} waiting={saving > 0} busy={busy} onAccept={onAccept} />}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Changes                                                             */
/* ------------------------------------------------------------------ */

function Changes({
  pid,
  mergeId,
  units,
  answers,
  words,
  from,
  client,
  onDecide,
  onDone,
  onOpenFile,
}: {
  pid: string;
  mergeId: string;
  units: Unit[];
  answers: Record<string, MergeVerdict>;
  words: ReviewWords;
  /** The version the changes are compared with. */
  from: string;
  client: MergeClient;
  onDecide: (changes: Record<string, MergeVerdict | null>) => void;
  onDone: () => void;
  onOpenFile: (path: string) => void;
}) {
  const firstOpen = units.findIndex((u) => !answers[u.id]);
  const [at, setAt] = useState(Math.max(0, firstOpen));
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [whole, setWhole] = useState(false);
  // Each change starts at its top, not where the last one was scrolled to.
  const top = useRef<HTMLDivElement>(null);
  const shown = useRef(at);
  useEffect(() => {
    if (shown.current === at) return;
    shown.current = at;
    top.current?.scrollIntoView({ block: 'start' });
  }, [at]);
  const unit = units[at];
  if (!unit) return <Card>This merge changes no file. Go on to what is left to decide.</Card>;
  const { change } = unit;
  const verdict = answers[unit.id];
  const go = (i: number) => {
    setRejecting(null);
    setAt(i);
  };
  /** Decide these, then show the next change still open; after the last one, move on. */
  const decide = (ids: string[], v: MergeVerdict) => {
    onDecide(Object.fromEntries(ids.map((id) => [id, v])));
    const open = (i: number) => !answers[units[i]?.id ?? ''] && !ids.includes(units[i]?.id ?? '');
    const order = [...units.keys()].map((i) => (at + 1 + i) % units.length);
    const nextOpen = order.find(open);
    if (nextOpen === undefined) onDone();
    else go(nextOpen);
  };
  const accept = { accept: true, reason: '' };
  const openIn = (match: (u: Unit) => boolean) => units.filter((u) => match(u) && !answers[u.id]).map((u) => u.id);
  const restOfFile = openIn((u) => u.change.path === change.path);
  const allSauce = openIn((u) => u.change.kind === 'sauce');
  const allOpen = openIn(() => true);
  const inFile = change.units.indexOf(unit.id) + 1;

  // Scroll anchoring off: when a change's text loaded, the browser moved the page to keep the buttons still.
  return (
    <div className="space-y-3 [overflow-anchor:none]">
      {allOpen.length > 1 && (
        <div className="flex justify-end">
          <Button onClick={() => decide(allOpen, accept)} title="Accepts every change you haven't answered yet. Ones you rejected stay rejected, and you can still go back and change any.">
            <Check size={15} /> Accept all{allOpen.length < units.length ? ' the rest' : ''} ({allOpen.length})
          </Button>
        </div>
      )}
      <Files units={units} answers={answers} current={change.path} onGo={(path) => go(Math.max(0, units.findIndex((u) => u.change.path === path)))} />
      <div ref={top} className="scroll-mt-4 rounded-lg border border-line bg-surface px-4 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="flex-1 font-semibold">
            {change.name}
            {change.units.length > 1 && <span className="font-normal text-muted"> · passage {inFile} of {change.units.length}</span>}
          </h3>
          <Badge tone={change.kind === 'draft' ? 'accent' : 'muted'}>{change.kind}</Badge>
          {change.status !== 'changed' && <Badge tone={change.status === 'new' ? 'ok' : 'danger'}>{change.status}</Badge>}
          {change.notes.map((n) => (
            <Badge key={n}>{n}</Badge>
          ))}
        </div>
        {change.serves.length > 0 && <p className="mt-1 text-xs text-muted">For: {change.serves.join('; ')}</p>}
        {/* The text scrolls with the page: a scroll box of its own caught the wheel and left the buttons out of reach. */}
        <div className="mt-3 rounded-md border border-line bg-bg p-4">
          <UnitText key={unit.id} pid={pid} mergeId={mergeId} unit={unit} client={client} />
        </div>
        <div role="group" aria-label="Your answer" className="sticky bottom-0 -mx-4 mt-3 rounded-b-lg border-t border-line bg-surface px-4 py-3">
          {rejecting !== null ? (
            <div className="space-y-2">
              {words.reject(from) && <p className="text-sm text-muted">{words.reject(from)}</p>}
              <textarea
                autoFocus
                aria-label="Why reject it?"
                value={rejecting}
                onChange={(e) => setRejecting(e.target.value)}
                rows={2}
                placeholder={words.reason}
                className="w-full rounded-md border border-line bg-bg p-2 text-sm outline-none focus:border-accent"
              />
              <div className="flex justify-end gap-2">
                <Button onClick={() => setRejecting(null)}>Back</Button>
                <Button variant="danger" onClick={() => decide([unit.id], { accept: false, reason: rejecting.trim() })}>
                  Reject this change
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={() => decide([unit.id], accept)}>
                <Check size={15} /> Accept
              </Button>
              <Button onClick={() => setRejecting(verdict?.reason ?? '')}>
                <X size={15} /> Reject…
              </Button>
              {verdict && <Badge tone={verdict.accept ? 'ok' : 'danger'}>{verdict.accept ? 'accepted' : 'rejected'}</Badge>}
              <span className="flex-1" />
              <Button size="sm" variant="ghost" onClick={() => setWhole(true)}>
                See the whole file
              </Button>
              <Button size="sm" variant="ghost" aria-label="Previous change" disabled={at === 0} onClick={() => go(at - 1)}>
                <ChevronLeft size={15} />
              </Button>
              <span className="text-xs tabular-nums text-muted">
                {at + 1} of {units.length}
              </span>
              <Button size="sm" variant="ghost" aria-label="Next change" disabled={at === units.length - 1} onClick={() => go(at + 1)}>
                <ChevronRight size={15} />
              </Button>
            </div>
          )}
          {verdict && !verdict.accept && verdict.reason && rejecting === null && <p className="mt-2 text-sm text-muted">Your reason: {verdict.reason}</p>}
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {restOfFile.length > 1 && (
          <Button size="sm" onClick={() => decide(restOfFile, accept)}>
            Accept the rest of {change.name} ({restOfFile.length})
          </Button>
        )}
        {allSauce.length > 1 && (
          <Button size="sm" onClick={() => decide(allSauce, accept)}>
            Accept all sauce ({allSauce.length})
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Skip to the next step
        </Button>
      </div>
      {whole && <ChangeDialog pid={pid} mergeId={mergeId} client={client} change={change} onOpenFile={onOpenFile} onClose={() => setWhole(false)} />}
    </div>
  );
}

/** Every changed file, how far through it the author is, and a way to jump to it. */
function Files({ units, answers, current, onGo }: { units: Unit[]; answers: Record<string, MergeVerdict>; current: string; onGo: (path: string) => void }) {
  const changes = [...new Map(units.map((u) => [u.change.path, u.change])).values()];
  return (
    <details className="rounded-lg border border-line bg-surface">
      <summary className="cursor-pointer select-none px-4 py-2 text-sm text-muted hover:text-ink">All {changes.length} files</summary>
      <ul className="max-h-60 overflow-y-auto border-t border-line p-2 text-sm">
        {changes.map((c) => {
          const seen = c.units.filter((id) => answers[id]).length;
          const rejected = c.units.filter((id) => answers[id]?.accept === false).length;
          return (
            <li key={c.path}>
              <button type="button" className={`flex w-full items-center gap-2 rounded px-2 py-1 text-left hover:bg-sunken ${c.path === current ? 'font-medium' : ''}`} onClick={() => onGo(c.path)}>
                <span className="flex-1 truncate">{c.name}</span>
                {rejected > 0 && <Badge tone="danger">{rejected} rejected</Badge>}
                <span className={`text-xs tabular-nums ${seen === c.units.length ? 'text-ok' : 'text-muted'}`}>
                  {seen} of {c.units.length}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/** How much of the unchanged text either side of a passage is shown with it. */
const CONTEXT_CHARS = 400;

function UnitText({ pid, mergeId, unit, client }: { pid: string; mergeId: string; unit: Unit; client: MergeClient }) {
  const text = useQuery({ queryKey: ['merge-change', pid, mergeId, unit.change.path], queryFn: () => client.change(unit.change.path) });
  if (text.error) return <ErrorNote error={text.error} />;
  // A screen's height while loading: on a page too short to scroll, the change opened where the last one was left.
  if (!text.data) return <p className="min-h-screen text-sm text-muted">Loading…</p>;
  const { change, passages } = text.data;
  const i = passages.findIndex((p) => p.kind === 'change' && unit.id === `${unit.change.path}#${p.n}`);
  const passage = passages[i];
  if (passage?.kind !== 'change') return <DiffView before={change.before} after={change.after} pid={pid} />;
  const same = (p: MergePassage | undefined) => (p?.kind === 'same' ? p.text : '');
  const lead = same(passages[i - 1]);
  const tail = same(passages[i + 1]);
  return (
    <div className="whitespace-pre-wrap break-words font-serif text-[15px] leading-relaxed">
      <span className="text-muted">
        {lead.length > CONTEXT_CHARS && '…'}
        {lead.slice(-CONTEXT_CHARS)}
      </span>
      <DiffPassage before={passage.before} after={passage.after} />
      <span className="text-muted">
        {tail.slice(0, CONTEXT_CHARS)}
        {tail.length > CONTEXT_CHARS && '…'}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Decisions                                                           */
/* ------------------------------------------------------------------ */

function Decisions({ decisions, answers, words, onAnswer, onDone }: { decisions: MergeDecision[]; answers: Record<string, MergeAnswer>; words: ReviewWords; onAnswer: (id: string, a: MergeAnswer | null) => void; onDone: () => void }) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        {decisions.length ? words.intro : words.none}
      </p>
      <ul className="space-y-3">
        {decisions.map((d, i) => (
          <DecisionCard key={d.id} decision={d} n={i + 1} answer={answers[d.id]} words={words} onAnswer={(a) => onAnswer(d.id, a)} />
        ))}
      </ul>
      <div className="flex justify-end">
        <Button variant="primary" onClick={onDone}>
          Go on to saving
        </Button>
      </div>
    </div>
  );
}

function DecisionCard({ decision, n, answer, words, onAnswer }: { decision: MergeDecision; n: number; answer: MergeAnswer | undefined; words: ReviewWords; onAnswer: (a: MergeAnswer | null) => void }) {
  const [telling, setTelling] = useState<string | null>(null);
  const said = answer && { ...words.said, tell: `You: ${answer.text}` }[answer.choice];
  return (
    <li className="rounded-lg border border-line bg-surface p-4 text-sm" aria-label={`Decision ${n}`}>
      <div className="mb-1 flex items-center gap-2 text-xs text-muted">
        <span className="flex-1">
          {n} · from {decision.from}
        </span>
        {answer && <Badge tone={answer.choice === 'leave' ? 'muted' : 'accent'}>{answer.choice === 'leave' ? words.left : words.kept}</Badge>}
      </div>
      <p className="whitespace-pre-wrap">{decision.text}</p>
      {decision.suggestion && decision.suggestion !== decision.text && (
        <p className="mt-2 text-muted">
          <span className="font-medium text-ink">Suggested:</span> {decision.suggestion}
        </p>
      )}
      {said && telling === null ? (
        <div className="mt-3 flex items-center gap-2 rounded-md bg-sunken px-3 py-2">
          <span className="flex-1 whitespace-pre-wrap">{said}</span>
          <Button size="sm" variant="ghost" onClick={() => onAnswer(null)}>
            Change
          </Button>
        </div>
      ) : telling !== null ? (
        <div className="mt-3 space-y-2">
          <textarea autoFocus aria-label="Tell the Producer" value={telling} onChange={(e) => setTelling(e.target.value)} rows={2} placeholder="What should happen, in your own words." className="w-full rounded-md border border-line bg-bg p-2 outline-none focus:border-accent" />
          <div className="flex justify-end gap-2">
            <Button size="sm" onClick={() => setTelling(null)}>
              Back
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={!telling.trim()}
              onClick={() => {
                onAnswer({ choice: 'tell', text: telling.trim() });
                setTelling(null);
              }}
            >
              Keep this {words.kept}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mt-3 flex flex-wrap gap-2">
          {decision.suggestion && (
            <Button size="sm" onClick={() => onAnswer({ choice: 'suggested', text: '' })}>
              {words.suggested}
            </Button>
          )}
          <Button size="sm" onClick={() => onAnswer({ choice: 'leave', text: '' })}>
            {words.leave}
          </Button>
          <Button size="sm" onClick={() => setTelling('')}>
            Tell the Producer…
          </Button>
        </div>
      )}
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Saving                                                              */
/* ------------------------------------------------------------------ */

function Save({ outcome, next, client, waiting, busy, onAccept }: { outcome: string[]; next: string; client: MergeClient; waiting: boolean; busy: boolean; onAccept: () => void }) {
  const estimate = useQuery({ queryKey: ['merge-accept-estimate', next], queryFn: () => client.estimate({ action: 'accept' }), staleTime: 0 });
  const pictures = estimate.data?.likelyUsd ?? 0;
  return (
    <Card>
      <h3 className="font-semibold">Save {next}</h3>
      <ul className="my-3 list-disc space-y-1 pl-5 text-sm">
        {outcome.map((line) => (
          <li key={line}>{line}</li>
        ))}
        {pictures > 0 && <li>The planned pictures are made first, for about {usd(pictures)}.</li>}
      </ul>
      <CapWarning show={estimate.data?.exceedsCap} />
      <ErrorNote error={estimate.error} />
      <div className="mt-3 flex justify-end">
        <Button variant="primary" disabled={busy || waiting || !estimate.data || (pictures > 0 && estimate.data.exceedsCap)} onClick={onAccept}>
          Accept and save {next}
        </Button>
      </div>
    </Card>
  );
}

function Card({ children }: { children: ReactNode }) {
  return <div className="rounded-lg border border-line bg-surface p-4">{children}</div>;
}
