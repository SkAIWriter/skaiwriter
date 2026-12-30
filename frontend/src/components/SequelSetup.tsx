import { useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import type { FactGroup, RuleEffect, SequelAction, SequelQuestion, SequelView } from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, CapWarning, ErrorNote, usd } from './ui';

const RUNNING_POLL_MS = 1500;
/** Questions shown at a time: the author works through them from the top. */
const QUESTIONS_SHOWN = 20;

const GROUPS: { group: FactGroup; title: string; note: string }[] = [
  { group: 'book', title: 'In the book', note: 'The book says so. The sequel can add to these, never change them.' },
  { group: 'background', title: 'Background', note: 'The book doesn’t say, and it fits. The story can change these.' },
  { group: 'guidance', title: 'How to write', note: 'Style and format.' },
  { group: 'plan', title: 'Unused ideas', note: 'Planned and never happened. Kept for you as ideas.' },
  { group: 'cut', title: 'You cut these', note: 'An earlier draft had them; the book doesn’t.' },
  { group: 'contradicted', title: 'The book says otherwise', note: 'Left out. What the book says went in instead.' },
  { group: 'unclear', title: 'Not settled', note: 'Left out unless your answer lets them in.' },
];

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** A sequel's home page until its setup is finished (spec §10.13): check, review, approve the ending. */
export function SequelSetup({ pid, onDone }: { pid: string; onDone: () => void }) {
  const qc = useQueryClient();
  const view = useQuery({ queryKey: ['sequel', pid], queryFn: () => api.sequel(pid), refetchInterval: (q) => (q.state.data?.running ? RUNNING_POLL_MS : false) });
  const act = useMutation({
    mutationFn: (action: SequelAction) => api.actOnSequel(pid, action),
    onSuccess: async ({ view: next }) => {
      if (!next) return onDone();
      qc.setQueryData(['sequel', pid], next);
      await qc.invalidateQueries({ queryKey: ['sequel-facts', pid] });
    },
  });
  const stop = useMutation({ mutationFn: (jobId: string) => api.cancelJob(pid, jobId), onSuccess: () => view.refetch() });
  const v = view.data;
  if (!v) return <div className="p-8">{view.error ? <ErrorNote error={view.error} /> : <p className="text-sm text-muted">Loading…</p>}</div>;
  const busy = act.isPending || v.running !== null;
  const does = (action: SequelAction) => act.mutate(action);
  const steps = [
    { stage: 'ready', label: '1. Check the facts' },
    { stage: 'review', label: '2. Review' },
    { stage: 'ending', label: '3. Where the book ends' },
  ] as const;
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-6 py-8">
      <header>
        <h1 className="font-serif text-3xl tracking-tight">Set up the sequel</h1>
        <p className="mt-1 text-sm text-muted">It follows {v.of}. The chat opens when this is finished.</p>
        <ol className="mt-4 flex flex-wrap gap-2 text-sm">
          {steps.map((s) => (
            <li key={s.stage} aria-current={s.stage === v.stage ? 'step' : undefined} className={`rounded-md border px-3 py-1 ${s.stage === v.stage ? 'border-accent bg-accent/10 font-medium' : 'border-line text-muted'}`}>
              {s.label}
            </li>
          ))}
        </ol>
      </header>
      {v.running && (
        <section role="status" className="flex items-center gap-3 rounded-lg border border-line bg-surface p-4 text-sm">
          <Loader2 size={16} className="animate-spin text-accent" />
          <span className="flex-1">
            {v.running.step}
            {v.running.total ? ` (${v.running.done ?? 0} of ${v.running.total})` : ''}
          </span>
          <Button size="sm" disabled={stop.isPending} onClick={() => v.running && stop.mutate(v.running.jobId)}>
            Stop
          </Button>
        </section>
      )}
      {v.problem && <p className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-sm">The work stopped: {v.problem} What was finished is kept, so starting again goes on from there.</p>}
      <ErrorNote error={act.error ?? stop.error} />
      {v.stage === 'ready' && <Ready v={v} busy={busy} does={does} />}
      {v.stage === 'review' && <Review pid={pid} v={v} busy={busy} does={does} />}
      {v.stage === 'ending' && <Ending key={v.ending} v={v} busy={busy} does={does} />}
    </div>
  );
}

interface StageProps {
  v: SequelView;
  busy: boolean;
  does: (a: SequelAction) => void;
}

function Ready({ v, busy, does }: StageProps) {
  return (
    <>
      <p className="text-sm">
        Agents will read the book and judge {v.factsToCheck === 1 ? 'the one fact' : `all ${v.factsToCheck.toLocaleString()} facts`} in the old sauce against it. A fact goes in only if the book says it, or if it adds something the book doesn’t contradict. Anything unclear becomes a question for you.
      </p>
      <Instructions v={v} busy={busy} does={does} note="Optional. What you say here is followed during the check, so you are asked fewer questions." />
      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={busy || v.estimate.exceedsCap} onClick={() => does({ action: 'check' })}>
          {v.problem ? 'Go on with the check' : 'Start the check'}
        </Button>
        {!busy && <span className="text-sm text-muted">About {usd(v.estimate.checkUsd)}{v.problem ? ' for all of it' : ''}</span>}
      </div>
      <CapWarning show={v.estimate.exceedsCap} />
    </>
  );
}

function effectText(e: RuleEffect): string {
  const does = [
    e.leavesOut && `leaves out ${count(e.leavesOut, 'fact')}`,
    e.bringsIn && `brings in ${count(e.bringsIn, 'fact')}`,
    e.rewords && `rewords ${count(e.rewords, 'fact')}`,
    e.adds && `adds ${count(e.adds, 'fact')}`,
    e.answers && `answers ${count(e.answers, 'question')}`,
  ].filter(Boolean);
  const text = does.length ? does.join(', ') : 'changes nothing';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}. ${e.stillOpen ? `${count(e.stillOpen, 'question')} will still need you.` : 'No questions will be left.'}`;
}

/** The author says what they want done, in their own words; an agent works out what that changes. */
function Instructions({ v, busy, does, note }: StageProps & { note: string }) {
  const [text, setText] = useState('');
  const review = v.stage === 'review';
  const p = v.proposal;
  return (
    <section className="rounded-lg border border-line bg-surface p-5">
      <h2 className="font-semibold">Tell me what you want done</h2>
      <p className="mt-1 text-sm text-muted">{note}</p>
      {v.rules.length > 0 && (
        <ul className="mt-3 space-y-2 text-sm">
          {v.rules.map((r) => (
            <li key={r.id} className="flex items-start gap-3 rounded-md bg-sunken px-3 py-2">
              <span className="flex-1">
                {r.text}
                {r.understood && <span className="block text-muted">{r.understood}</span>}
              </span>
              <Button size="sm" disabled={busy} onClick={() => does({ action: 'undo_rule', id: r.id })}>
                {review ? 'Undo' : 'Remove'}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {p ? (
        <div className="mt-3 space-y-3 rounded-md border border-accent/40 bg-accent/10 p-4 text-sm">
          <p className="font-medium">“{p.text}”</p>
          <p>{p.understood}</p>
          {p.effect && <p className="font-medium">{effectText(p.effect)}</p>}
          <Examples title="Left out" lines={p.examples.leavesOut} />
          <Examples title="Brought in" lines={p.examples.bringsIn} />
          <Examples title="Reworded" lines={p.examples.rewords} />
          <Examples title="Added" lines={p.examples.adds} />
          <div className="flex gap-2">
            <Button variant="primary" size="sm" disabled={busy} onClick={() => does({ action: 'apply_rule' })}>
              Apply
            </Button>
            <Button size="sm" disabled={busy} onClick={() => does({ action: 'discard_rule' })}>
              Discard
            </Button>
          </div>
        </div>
      ) : (
        <form
          className="mt-3 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!text.trim()) return;
            does({ action: 'instruct', text });
            setText('');
          }}
        >
          <textarea
            aria-label="Your instruction"
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Don’t include anything about this character."
            className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
          />
          <div className="flex items-center gap-3">
            <Button size="sm" variant={review ? 'primary' : 'secondary'} type="submit" disabled={busy || !text.trim()}>
              {review ? 'Show me what it changes' : 'Add this instruction'}
            </Button>
            {review && !busy && <span className="text-xs text-muted">About {usd(v.estimate.ruleUsd)}. Nothing changes until you apply it.</span>}
          </div>
        </form>
      )}
    </section>
  );
}

function Examples({ title, lines }: { title: string; lines: string[] }) {
  if (!lines.length) return null;
  return (
    <details>
      <summary className="cursor-pointer text-muted">
        {title} ({lines.length.toLocaleString()})
      </summary>
      <ul className="mt-1 max-h-60 list-disc overflow-y-auto pl-5">
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </details>
  );
}

function Review({ pid, v, busy, does }: StageProps & { pid: string }) {
  const open = v.questions.filter((q) => q.answer === null);
  const settled = v.questions.filter((q) => q.answer !== null);
  return (
    <>
      <Instructions v={v} busy={busy} does={does} note="One instruction can settle many questions. It also holds for everything the agents write in the sequel." />
      <section>
        <div className="flex items-center gap-3">
          <h2 className="flex-1 font-semibold">{open.length ? `${count(open.length, 'question')} for you` : 'No questions left'}</h2>
          {open.length > 1 && (
            <Button size="sm" disabled={busy} onClick={() => does({ action: 'leave_rest_out' })}>
              Leave out all {open.length}
            </Button>
          )}
        </div>
        <ul className="mt-3 space-y-3">
          {open.slice(0, QUESTIONS_SHOWN).map((q) => (
            <Question key={q.id} q={q} busy={busy} does={does} />
          ))}
        </ul>
        {open.length > QUESTIONS_SHOWN && <p className="mt-2 text-sm text-muted">{count(open.length - QUESTIONS_SHOWN, 'more question')} will follow as you answer these.</p>}
        {settled.length > 0 && (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted">{count(settled.length, 'question')} settled</summary>
            <ul className="mt-2 space-y-1">
              {settled.map((q) => (
                <li key={q.id} className="flex items-start gap-3 rounded-md bg-sunken px-3 py-2">
                  <span className="flex-1">
                    {q.about[0] ?? q.text}
                    <span className="block text-muted">
                      {q.answer}
                      {q.byRule && ' (by your instruction)'}
                    </span>
                  </span>
                  <Button size="sm" disabled={busy} onClick={() => does({ action: 'reopen', id: q.id })}>
                    Reopen
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <Facts pid={pid} v={v} busy={busy} does={does} />
      <div className="flex items-center gap-3">
        <Button variant="primary" disabled={busy || open.length > 0 || v.proposal !== null || v.estimate.exceedsCap} onClick={() => does({ action: 'write_ending' })}>
          Next: where the book ends
        </Button>
        {!busy && <span className="text-sm text-muted">{open.length ? 'Settle the questions first.' : v.proposal ? 'Apply or discard your instruction first.' : `About ${usd(v.estimate.endingUsd)}`}</span>}
      </div>
      <CapWarning show={v.estimate.exceedsCap} />
    </>
  );
}

function Question({ q, busy, does }: { q: SequelQuestion; busy: boolean; does: (a: SequelAction) => void }) {
  const [words, setWords] = useState('');
  return (
    <li className="rounded-lg border border-line bg-surface p-4 text-sm">
      <p className="font-medium">{q.text}</p>
      {q.about.map((a, i) => (
        <p key={i} className="mt-1 border-l-2 border-line pl-3 text-muted">
          {a}
        </p>
      ))}
      <div className="mt-3 flex flex-wrap gap-2">
        {q.options.map((o, i) => (
          <button key={i} type="button" disabled={busy} onClick={() => does({ action: 'answer', id: q.id, option: i, words: '' })} className="rounded-md border border-line px-3 py-1.5 text-left hover:bg-sunken disabled:opacity-50">
            {o}
          </button>
        ))}
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (words.trim()) does({ action: 'answer', id: q.id, option: null, words });
        }}
      >
        <input aria-label="Say it your way" placeholder="Or say what is true, in your own words" value={words} onChange={(e) => setWords(e.target.value)} className="h-8 flex-1 rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent" />
        <Button size="sm" type="submit" disabled={busy || !words.trim()}>
          Use this
        </Button>
      </form>
    </li>
  );
}

/** Everything that went in or stayed out, with why; each can be switched. */
function Facts({ pid, v, busy, does }: StageProps & { pid: string }) {
  const [group, setGroup] = useState<FactGroup | null>(null);
  const [words, setWords] = useState('');
  const facts = useQuery({ queryKey: ['sequel-facts', pid, group, words], queryFn: () => api.sequelFacts(pid, group ?? 'book', words), enabled: group !== null, placeholderData: keepPreviousData });
  const about = GROUPS.find((g) => g.group === group);
  return (
    <section>
      <h2 className="font-semibold">What goes in, and what stays out</h2>
      <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label="Kinds of fact">
        {GROUPS.filter((g) => v.counts[g.group].total > 0).map((g) => (
          <button key={g.group} type="button" aria-pressed={group === g.group} onClick={() => setGroup(group === g.group ? null : g.group)} className={`rounded-md border px-3 py-1.5 text-left text-sm ${group === g.group ? 'border-accent bg-accent/10' : 'border-line hover:bg-sunken'}`}>
            {g.title}
            <span className="block text-xs text-muted">
              {v.counts[g.group].included.toLocaleString()} in, {(v.counts[g.group].total - v.counts[g.group].included).toLocaleString()} out
            </span>
          </button>
        ))}
      </div>
      {about && (
        <div className="mt-3 rounded-lg border border-line bg-surface p-4 text-sm">
          <p className="text-muted">{about.note}</p>
          <input type="search" aria-label="Find a fact" placeholder="Find a fact" value={words} onChange={(e) => setWords(e.target.value)} className="mt-2 h-8 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent" />
          <ErrorNote error={facts.error} />
          <ul className="mt-3 divide-y divide-line">
            {facts.data?.facts.map((f) => (
              <li key={f.id} className="flex items-start gap-3 py-2">
                <input type="checkbox" className="mt-1" aria-label={`Include: ${f.text}`} title={f.canInclude ? undefined : 'The book says otherwise, so this can’t go in'} checked={f.included} disabled={busy || !f.canInclude} onChange={(e) => does({ action: 'switch_fact', id: f.id, included: e.target.checked })} />
                <Lines>
                  <span>{f.text}</span>
                  {f.quote && (
                    <span className="text-muted">
                      {f.chapter}: “{f.quote}”
                    </span>
                  )}
                  {f.was && <span className="text-muted">Old sauce said: {f.was}</span>}
                  {f.why && <span className="text-muted">{f.why}</span>}
                </Lines>
                <Badge>{f.file}</Badge>
              </li>
            ))}
          </ul>
          {facts.data && facts.data.total > facts.data.facts.length && <p className="mt-2 text-muted">The first {facts.data.facts.length} of {facts.data.total.toLocaleString()}. Search to find others.</p>}
          {facts.data?.total === 0 && <p className="mt-2 text-muted">None match.</p>}
        </div>
      )}
    </section>
  );
}

const Lines = ({ children }: { children: ReactNode }) => <span className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</span>;

function Ending({ v, busy, does }: StageProps) {
  const [text, setText] = useState(v.ending);
  return (
    <>
      <p className="text-sm">Every agent starts from this page. Correct anything that is wrong or missing. Your changes here don’t alter the book.</p>
      <textarea aria-label="Where the book ends" rows={24} value={text} onChange={(e) => setText(e.target.value)} className="w-full rounded-md border border-line bg-surface px-4 py-3 text-sm leading-relaxed outline-none focus:border-accent" />
      <div className="flex gap-2">
        <Button variant="primary" disabled={busy || !text.trim()} onClick={() => does({ action: 'finish', ending: text })}>
          Approve, and start steering
        </Button>
        <Button disabled={busy} onClick={() => does({ action: 'back_to_review' })}>
          Back to the review
        </Button>
      </div>
    </>
  );
}
