import { useEffect, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { ChevronDown, ChevronRight, FilePen, ImageIcon, Loader2, MessageSquare, Mic, Quote, Upload } from 'lucide-react';
import {
  hasRounds,
  MERGE_KINDS,
  MERGE_STATES,
  PROOFREAD_SCOPES,
  STOP_LEVELS,
  versionName,
  type Intent,
  type MergeAction,
  type MergeActionRequest,
  type MergeKind,
  type MergeParameters,
  type MergeRecord,
  type ProofreadScope,
  type ReportSection,
  type StopLevel,
} from '@skai/shared';
import { Badge, Button, CapWarning, ConfirmDialog, Dialog, ErrorNote, InfoTip, usd } from '../ui';
import type { MergeClient } from './mergeClient';
import { actionWords, duration, OWNER_WORDS, STATE_WORDS } from './mergeWords';
import { CompareKinds } from './CompareKinds';
import { Review } from './Review';
import { UnsavedEdits, useUnsavedEdits } from './UnsavedEdits';

const SOURCE_ICON = { chat: MessageSquare, canvas: FilePen, upload: Upload, voice: Mic, image: ImageIcon } as const;

const STATE_NAMES: Record<MergeRecord['state'], string> = {
  not_merging: 'Not merging',
  configuring: 'Configuring',
  running: 'Running',
  paused: 'Paused',
  approving: 'Approving',
};

export interface MergePageProps {
  pid: string;
  record: MergeRecord;
  client: MergeClient;
  /** After any action, so the caller can refresh the record. */
  onChanged: () => Promise<unknown> | void;
  onOpenFile: (path: string) => void;
  /** Opens the chat with this text ready to send. */
  onAskProducer: (text: string) => void;
}

/**
 * "Merge your changes" (spec §10.4). Everything here comes from the merge record: the state,
 * what the author may do, and the words the engine wrote. The page decides only how it looks:
 * it never works out the state, decides what is allowed, or branches on a stage's name.
 */
export function MergePage(props: MergePageProps) {
  const { record } = props;
  const [confirming, setConfirming] = useState<MergeAction | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const unsaved = useUnsavedEdits(props.pid, record.latestVersion);
  // The record can't know of typing that is only in this browser, and would say there is nothing to merge.
  const words = record.state === 'not_merging' && unsaved.length ? { title: 'Your edits are not added yet', headline: 'Add them as intents, and you can merge them.' } : STATE_WORDS[record.state](record);
  const act = useMutation({
    mutationFn: (req: MergeActionRequest) => props.client.act(req),
    onSuccess: async () => {
      setConfirming(null);
      setReviewing(false);
      await props.onChanged();
    },
  });
  const run = (req: MergeActionRequest) => act.mutate(req);

  if (record.review && reviewing) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-lg font-semibold">Review the merge</h1>
        <ErrorNote error={act.error} />
        <Review pid={props.pid} record={record} review={record.review} client={props.client} busy={act.isPending} onChanged={props.onChanged} onAccept={() => run({ action: 'accept' })} onClose={() => setReviewing(false)} onOpenFile={props.onOpenFile} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-6">
      <StateStrip state={record.state} />
      <section className="space-y-3 rounded-lg border-2 border-accent/40 bg-surface p-4">
        <div className="flex items-start gap-2">
          <h2 className="flex-1 text-base font-semibold">{words.title}</h2>
          {record.needsAuthor && <Badge tone="accent">needs you</Badge>}
        </div>
        <p className="text-sm">{words.headline}</p>
        {record.notice && <p className="rounded-md bg-sunken px-3 py-2 text-sm text-muted">{record.notice}</p>}
        <ErrorNote error={act.error} />

        {(record.state === 'not_merging' || record.state === 'configuring') && <UnsavedEdits {...props} edits={unsaved} />}
        {record.state === 'configuring' && <Configure {...props} busy={act.isPending} onStart={run} />}
        {record.state === 'running' && <Running record={record} />}
        {record.state === 'paused' && <Paused {...props} busy={act.isPending} onResume={run} />}
        {record.state === 'approving' && <Approving record={record} />}
        {record.actions.some((a) => a.id === 'continue') && <Continue record={record} client={props.client} busy={act.isPending} onContinue={run} />}

        <ActionRow
          actions={record.actions.filter((a) => !OWN_CONTROLS[record.state].includes(a.id))}
          state={record.state}
          busy={act.isPending}
          onChoose={(a) => (a.asksFirst ? setConfirming(a) : a.inputs.includes('review') ? setReviewing(true) : run({ action: a.id }))}
        />
      </section>

      {record.state === 'approving' && <Notes record={record} onOpenFile={props.onOpenFile} />}
      {record.state !== 'approving' && record.state !== 'not_merging' && record.state !== 'configuring' && <IncludedIntents record={record} />}

      {confirming && (
        <ConfirmDialog title={`${actionWords(confirming.id).label}?`} confirmLabel={actionWords(confirming.id).label} busy={act.isPending} onClose={() => setConfirming(null)} onConfirm={() => run({ action: confirming.id })}>
          <p>{actionWords(confirming.id).detail}</p>
          <ErrorNote error={act.error} />
        </ConfirmDialog>
      )}
    </div>
  );
}

/** Actions a state renders with its own controls (a form or a dialog); the rest go in the plain action row. */
const OWN_CONTROLS: Record<MergeRecord['state'], string[]> = {
  not_merging: [],
  configuring: ['start'],
  running: [],
  paused: ['resume'],
  approving: ['continue'],
};

/** The five states in order, as one flow, with the one the merge is in marked. */
function StateStrip({ state }: { state: MergeRecord['state'] }) {
  return (
    <div>
      <h1 className="mb-2 text-lg font-semibold">Merging your changes into a draft</h1>
      <ol className="flex flex-wrap items-center gap-1 text-xs" aria-label="Merge state">
        {MERGE_STATES.map((s, i) => (
          <li key={s} className="flex items-center gap-1">
            {i > 0 && <ChevronRight size={14} className="text-muted" aria-hidden />}
            <span
              aria-current={s === state ? 'step' : undefined}
              className={`rounded-full border px-2.5 py-0.5 ${s === state ? 'border-accent bg-accent/15 font-medium text-ink' : 'border-line text-muted'}`}
            >
              {STATE_NAMES[s]}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** Every action the record offers that its state doesn't render itself, one style, in the record's order. */
function ActionRow({ actions, state, busy, onChoose }: { actions: MergeAction[]; state: MergeRecord['state']; busy: boolean; onChoose: (a: MergeAction) => void }) {
  if (!actions.length) return null;
  return (
    <ul className="space-y-2 border-t border-line pt-3">
      {actions.map((a) => {
        const w = actionWords(a.id);
        const label = a.id === 'abandon' && state === 'running' ? 'Cancel the merge' : w.label;
        return (
          <li key={a.id} className="flex items-center gap-4">
            <p className="flex-1 text-sm text-muted">{w.detail}</p>
            <Button className="shrink-0" variant={a.id === 'abandon' ? 'danger' : a.inputs.includes('review') ? 'primary' : 'secondary'} disabled={busy} onClick={() => onChoose(a)}>
              {label}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Configuring                                                         */
/* ------------------------------------------------------------------ */

function Configure({ pid, record, client, busy, onStart, onChanged, onOpenFile }: MergePageProps & { busy: boolean; onStart: (req: MergeActionRequest) => void }) {
  const waiting = record.intents.filter((i) => record.waitingIntentIds.includes(i.id));
  const setAside = record.intents.filter((i) => i.dropped);
  const [chosen, setChosen] = useState<string[]>(record.waitingIntentIds);
  const [parameters, setParameters] = useState<MergeParameters>(record.parameters);
  const [guidance, setGuidance] = useState('');
  const waitingKey = record.waitingIntentIds.join(',');
  // A new intent arriving while the author configures is ticked too. Only the new one: this used
  // to tick every waiting intent again whenever the list changed, undoing the author's choices.
  const seen = useRef(new Set(record.waitingIntentIds));
  useEffect(() => {
    const ids = waitingKey.split(',').filter(Boolean);
    const fresh = ids.filter((id) => !seen.current.has(id));
    for (const id of ids) seen.current.add(id);
    setChosen((c) => [...c.filter((id) => ids.includes(id)), ...fresh]);
  }, [waitingKey]);
  // An as-is merge takes only the author's own edits; which those are is the engine's to say.
  const asIs = parameters.kind === 'as-is';
  const taken = asIs ? chosen.filter((id) => record.asIsIntentIds.includes(id)) : chosen;
  const left = chosen.length - taken.length;
  const estimate = useEstimate(client, { action: 'start', intentIds: taken, parameters }, taken.length > 0);
  const drop = useMutation({ mutationFn: (v: { id: string; dropped: boolean }) => client.setIntentDropped(v.id, v.dropped), onSuccess: () => onChanged() });
  const start = record.actions.find((a) => a.id === 'start');
  const unsaved = useUnsavedEdits(pid, record.latestVersion);
  const [asking, setAsking] = useState(false);
  const begin = () => {
    setAsking(false);
    onStart({ action: 'start', intentIds: taken, parameters, guidance: asIs ? '' : guidance });
  };
  return (
    <div className="space-y-4">
      <Fieldset collapsible legend={`Intents to include (${chosen.filter((id) => waiting.some((i) => i.id === id)).length} of ${waiting.length})`} note="Ones you leave out wait for the next merge. If some belong together, include them all.">
        <ul className="space-y-1.5">
          {waiting.map((i) => (
            <IntentRow
              key={i.id}
              intent={i}
              lead={<input type="checkbox" aria-label={`Include “${i.summary}”`} checked={chosen.includes(i.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, i.id] : chosen.filter((x) => x !== i.id))} />}
              end={
                <Button size="sm" variant="ghost" disabled={drop.isPending} onClick={() => drop.mutate({ id: i.id, dropped: true })} title="Set it aside: it won't be merged until you bring it back">
                  Set aside
                </Button>
              }
            />
          ))}
        </ul>
        {setAside.length > 0 && (
          <ul className="mt-2 space-y-1">
            {setAside.map((i) => (
              <li key={i.id} className="flex items-center gap-2 rounded-md bg-sunken px-3 py-1.5 text-sm text-muted">
                <span className="flex-1">Set aside: “{i.summary}”</span>
                <Button size="sm" variant="ghost" disabled={drop.isPending} onClick={() => drop.mutate({ id: i.id, dropped: false })}>
                  Bring it back
                </Button>
              </li>
            ))}
          </ul>
        )}
        <ErrorNote error={drop.error} />
      </Fieldset>
      <ParametersFields value={parameters} onChange={setParameters} suggestedBudgetUsd={estimate.data?.suggestedBudgetUsd} />
      {asIs ? (
        <div className="space-y-1 text-sm">
          <p>
            {taken.length ? `${taken.length} edit${taken.length === 1 ? '' : 's'} will be saved as ${versionName(record.latestVersion + 1)}, word for word. It costs nothing.` : 'None of the chosen intents can be saved as they are.'}
          </p>
          {left > 0 && <p className="text-warn">{left === 1 ? '1 chosen intent needs an agent, so it waits' : `${left} chosen intents need an agent, so they wait`} for another merge: chat requests, uploads, and edits of an older version.</p>}
          <ErrorNote error={estimate.error} />
        </div>
      ) : (
        <>
          <GuidanceField value={guidance} onChange={setGuidance} />
          <EstimateLine estimate={estimate} rounds={hasRounds(parameters.kind)} />
        </>
      )}
      {start && (
        <div className="flex justify-end">
          <Button variant="primary" disabled={busy || !taken.length || !estimate.data || estimate.data.exceedsCap} onClick={() => (unsaved.length ? setAsking(true) : begin())} title={hasRounds(parameters.kind) ? actionWords('start').detail : undefined}>
            {asIs ? `Save as ${versionName(record.latestVersion + 1)}` : actionWords('start').label}
            {estimate.data && !asIs ? ` (likely about ${usd(estimate.data.likelyUsd)} a round)` : ''}
          </Button>
        </div>
      )}
      {/* Closes by itself once every edit is added, so the author sees them among the intents before starting. */}
      {asking && unsaved.length > 0 && (
        <ConfirmDialog title="Some of your edits aren't in this merge" confirmLabel="Go on without them" busy={busy} onClose={() => setAsking(false)} onConfirm={begin}>
          <UnsavedEdits pid={pid} edits={unsaved} client={client} onChanged={onChanged} onOpenFile={onOpenFile} />
        </ConfirmDialog>
      )}
    </div>
  );
}

function useEstimate(client: MergeClient, req: Pick<MergeActionRequest, 'action' | 'intentIds' | 'parameters'>, enabled = true) {
  // The last estimate stays on screen while a changed setting is estimated again, so the button doesn't flicker off.
  return useQuery({ queryKey: ['merge-estimate', req], queryFn: () => client.estimate(req), enabled, gcTime: 0, placeholderData: keepPreviousData });
}

function EstimateLine({ estimate, rounds }: { estimate: ReturnType<typeof useEstimate>; rounds: boolean }) {
  const e = estimate.data;
  return (
    <div className="text-xs text-muted">
      <ErrorNote error={estimate.error} />
      {e ? (
        <p>
          {rounds ? 'One round' : 'It'} is likely about {usd(e.likelyUsd)}, and at most about {usd(e.mostUsd)}{rounds ? ' if it writes a new chapter several ways and needs every revision' : ''} ({e.calls} model calls).
        </p>
      ) : (
        !estimate.error && <p>Estimating…</p>
      )}
      <CapWarning show={e?.exceedsCap} />
    </div>
  );
}

const KIND_WORDS: Record<MergeKind, { label: string; note: string }> = {
  full: { label: 'Full merge', note: 'Sauce is updated first, new and rewritten chapters are written several ways, and every checker reviews the draft.' },
  squash: {
    label: 'Squash: wording changes and a proofread',
    note: 'One pass: your edits and wording requests go in, and the chapters are proofread for spelling, punctuation, grammar and consistent style. You review every change. Anything more the Proofreader notices is a suggestion you can keep for a full merge.',
  },
  'as-is': {
    label: 'As is: save my edits, no agents',
    note: 'Your direct edits become the next version exactly as you typed them, at once and for free. Nothing is checked, and sauce is not updated to match your chapter edits.',
  },
};

const SCOPE_WORDS: Record<ProofreadScope, string> = {
  whole: 'Proofread the whole book',
  touched: 'Proofread only the chapters this merge changes',
};

const STOP_WORDS: Record<StopLevel, string> = {
  none: 'When it has no recommendations left',
  minor: 'When only minor ones are left (wording, small consistency)',
  moderate: 'When only moderate ones are left (noticeable, but nothing wrong)',
};

/** Every setting a merge runs with; one round is a single pass (spec §10.4). */
export function ParametersFields({ value, onChange, suggestedBudgetUsd }: { value: MergeParameters; onChange: (p: MergeParameters) => void; suggestedBudgetUsd?: number }) {
  const field = 'w-full rounded-md border border-line bg-bg px-2 py-1.5 text-sm outline-none focus:border-accent';
  const set = (p: Partial<MergeParameters>) => onChange({ ...value, ...p });
  return (
    <Fieldset legend="How the merge runs" note={!hasRounds(value.kind) ? '' : "It runs round after round with the Producer's recommendations, and stops at whichever of these comes first."}>
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 font-medium">
            Kind of merge <CompareKinds />
          </legend>
          {MERGE_KINDS.map((k) => (
            <label key={k} className="mt-1 flex items-start gap-2">
              <input type="radio" className="mt-1" name="merge-kind" checked={value.kind === k} onChange={() => set({ kind: k })} />
              <span>
                {KIND_WORDS[k].label}
                <span className="block text-xs text-muted">{KIND_WORDS[k].note}</span>
              </span>
            </label>
          ))}
          {value.kind === 'squash' && (
            <select aria-label="What to proofread" value={value.proofread} onChange={(e) => set({ proofread: PROOFREAD_SCOPES.find((x) => x === e.target.value) ?? value.proofread })} className={`${field} mt-2`}>
              {PROOFREAD_SCOPES.map((x) => (
                <option key={x} value={x}>
                  {SCOPE_WORDS[x]}
                </option>
              ))}
            </select>
          )}
        </fieldset>
        {value.kind !== 'as-is' && (
          <>
            {hasRounds(value.kind) && (
              <label className="block">
                <span className="mb-1 block font-medium">Rounds at most</span>
                <input type="number" min={1} max={10} value={value.maxRounds} onChange={(e) => set({ maxRounds: Math.min(10, Math.max(1, Number(e.target.value) || 1)) })} className={field} />
                <span className="mt-0.5 block text-xs text-muted">One round is a single pass.</span>
              </label>
            )}
            <label className="block">
              <span className="mb-1 block font-medium">Budget for the whole merge (US$)</span>
              <input type="number" min={0.5} step="0.5" value={value.budgetUsd} onChange={(e) => set({ budgetUsd: Math.max(0.5, Number(e.target.value) || 0.5) })} className={field} />
              {suggestedBudgetUsd !== undefined && suggestedBudgetUsd !== value.budgetUsd && (
                <button type="button" className="mt-0.5 block text-xs text-accent hover:underline" onClick={() => set({ budgetUsd: suggestedBudgetUsd })}>
                  Use {usd(suggestedBudgetUsd)}, suggested{hasRounds(value.kind) && ` for ${value.maxRounds} round${value.maxRounds === 1 ? '' : 's'}`}
                </button>
              )}
            </label>
          </>
        )}
        {hasRounds(value.kind) && (
          <>
            <label className="block sm:col-span-2">
              <span className="mb-1 block font-medium">The Producer is watching over the rounds and making recommendations. When do you want it to stop?</span>
              <select value={value.stopAt} onChange={(e) => set({ stopAt: STOP_LEVELS.find((l) => l === e.target.value) ?? value.stopAt })} className={field}>
                {STOP_LEVELS.map((l) => (
                  <option key={l} value={l}>
                    {STOP_WORDS[l]}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-start gap-2 sm:col-span-2">
              <input type="checkbox" className="mt-1" checked={value.stopWhenStuck} onChange={(e) => set({ stopWhenStuck: e.target.checked })} />
              <span>
                Also stop when the Producer is struggling or stuck
                <span className="block text-xs text-muted">Every fix a round was asked to make is recommended again: more rounds would likely not help.</span>
              </span>
            </label>
            <fieldset className="sm:col-span-2">
              <legend className="mb-1 font-medium">When the merge rounds end</legend>
              <label className="flex items-start gap-2">
                <input type="radio" className="mt-1" checked={value.atEnd === 'wait'} onChange={() => set({ atEnd: 'wait' })} />
                <span>Wait for me to approve each final change</span>
              </label>
              <label className="mt-1 flex items-start gap-2">
                <input type="radio" className="mt-1" checked={value.atEnd === 'accept'} onChange={() => set({ atEnd: 'accept' })} />
                <span>
                  Automatically update the version and finish
                  <span className="block text-xs text-muted">Unless the Producer has questions for you or the checkers sent you something; then it waits.</span>
                </span>
              </label>
            </fieldset>
          </>
        )}
      </div>
    </Fieldset>
  );
}

function GuidanceField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">Guidance for this merge (optional)</span>
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={2}
        placeholder="In your own words, e.g. “keep chapter 3's ending as it is”. Standing permissions you give in the chat apply too."
        className="w-full rounded-md border border-line bg-bg p-2 text-sm outline-none focus:border-accent"
      />
    </label>
  );
}

/* ------------------------------------------------------------------ */
/* Running and paused                                                  */
/* ------------------------------------------------------------------ */

function Running({ record }: { record: MergeRecord }) {
  const p = record.progress;
  if (!p) return null;
  const share = p.stages ? Math.min(100, Math.round((p.stage / p.stages) * 100)) : 0;
  return (
    <div className="space-y-2 rounded-md border border-line bg-bg p-3">
      <div className="flex items-center gap-2 text-sm">
        <Loader2 size={15} className="shrink-0 animate-spin text-accent" />
        <span className="flex-1">{p.label}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-sunken" role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-accent transition-all" style={{ width: `${share}%` }} />
      </div>
      <p className="text-xs text-muted">
        {p.stages ? `Stage ${p.stage} of ${p.stages} · ` : ''}{p.rounds > 1 ? `Round ${p.round} of at most ${p.rounds} · ` : ''}{usd(p.spentUsd)} so far
      </p>
      {p.pausing && <p className="text-sm text-muted">Pausing at the end of this stage…</p>}
    </div>
  );
}

function Paused({ record, client, busy, onResume, onAskProducer }: MergePageProps & { busy: boolean; onResume: (req: MergeActionRequest) => void }) {
  const reason = record.reason;
  const resume = record.actions.find((a) => a.id === 'resume');
  const takesParameters = !!resume?.inputs.includes('parameters');
  const [changing, setChanging] = useState(reason?.code === 'budget');
  const [parameters, setParameters] = useState<MergeParameters>(record.parameters);
  const estimate = useEstimate(client, { action: 'resume', parameters }, !!resume);
  return (
    <div className="space-y-3">
      {reason && (
        <div className="rounded-md border border-line bg-bg p-3">
          <div className="mb-1 flex items-center gap-2">
            <Badge tone={reason.owner === 'author' ? 'accent' : 'muted'}>{OWNER_WORDS[reason.owner]}</Badge>
            {reason.detail && <InfoTip text={reason.detail} />}
          </div>
          <p className="whitespace-pre-wrap text-sm">{reason.text}</p>
          {reason.code === 'producer_decision' && (
            <Button className="mt-2" size="sm" onClick={() => onAskProducer(`About your question on the merge: ${reason.text}\n\nMy answer: `)}>
              <MessageSquare size={13} /> Answer in the chat
            </Button>
          )}
        </div>
      )}
      {resume && (
        <div className="space-y-2">
          {takesParameters && !changing && (
            <button type="button" className="text-xs text-accent hover:underline" onClick={() => setChanging(true)}>
              Change how it runs before resuming
            </button>
          )}
          {takesParameters && changing && <ParametersFields value={parameters} onChange={setParameters} suggestedBudgetUsd={estimate.data?.suggestedBudgetUsd} />}
          {estimate.data && <p className="text-xs text-muted">The rest of {hasRounds(record.parameters.kind) ? 'this round' : 'the merge'} is likely under {usd(estimate.data.likelyUsd)}; finished stages are not paid for again.</p>}
          <CapWarning show={estimate.data?.exceedsCap} />
          <div className="flex items-center gap-4">
            <p className="flex-1 text-sm text-muted">{actionWords('resume').detail}</p>
            <Button className="shrink-0" variant="primary" disabled={busy} onClick={() => onResume({ action: 'resume', ...(takesParameters && changing ? { parameters } : {}) })}>
              {actionWords('resume').label}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Approving                                                           */
/* ------------------------------------------------------------------ */

function Approving({ record }: { record: MergeRecord }) {
  const s = record.summary;
  if (!s) return null;
  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile label="Changes" value={`${s.changes.chapters} chapter${s.changes.chapters === 1 ? '' : 's'}, ${s.changes.sauceFiles} sauce${s.changes.pictures ? `, ${s.changes.pictures} picture${s.changes.pictures === 1 ? '' : 's'}` : ''}`} />
        <Tile label="Left for you to decide" value={String(record.review?.decisions.length ?? 0)} tone={record.review?.decisions.length ? 'accent' : undefined} />
        <Tile label="Cost" value={usd(s.costUsd)} />
        {s.rounds > 1 || hasRounds(record.parameters.kind) ? <Tile label="Rounds" value={`${s.rounds} in ${duration(s.seconds)}`} /> : <Tile label="Time" value={duration(s.seconds)} />}
      </dl>
      {s.ended && <p className="text-sm">{s.ended}</p>}
      {s.errors.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer select-none text-muted hover:text-ink">Problems it met and got past ({s.errors.length})</summary>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {s.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** The Producer wants another round and a limit stopped it: what one costs, and the bigger budget that buys it. */
function Continue({ record, client, busy, onContinue }: { record: MergeRecord; client: MergeClient; busy: boolean; onContinue: (req: MergeActionRequest) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const estimate = useEstimate(client, { action: 'continue' });
  const e = estimate.data;
  const budget = typed ?? (e ? String(Math.max(e.suggestedBudgetUsd, record.parameters.budgetUsd)) : '');
  const amount = Number(budget);
  const words = actionWords('continue');
  const answers = record.review?.answers;
  const reviewStarted = !!answers && Object.keys({ ...answers.changes, ...answers.decisions }).length > 0;
  return (
    <div className="space-y-2 rounded-md border border-line bg-bg p-3 text-sm">
      <p>{words.detail}</p>
      {reviewStarted && <p className="text-muted">You have started reviewing this result. That review starts over if you continue.</p>}
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex-1">
          <span className="mb-1 block font-medium">New budget for the whole merge (US$)</span>
          <input type="number" min={0.5} step="0.5" value={budget} onChange={(ev) => setTyped(ev.target.value)} className="w-32 rounded-md border border-line bg-bg px-2 py-1.5 outline-none focus:border-accent" />
        </label>
        <Button className="shrink-0" disabled={busy || !e || !(amount > 0)} onClick={() => onContinue({ action: 'continue', parameters: { ...record.parameters, budgetUsd: amount } })}>
          {words.label}
        </Button>
      </div>
      <ErrorNote error={estimate.error} />
      {e && (
        <p className="text-xs text-muted">
          It was {usd(record.parameters.budgetUsd)}, and {usd(record.summary?.costUsd ?? 0)} is spent. Another round is likely about {usd(e.likelyUsd)}.
        </p>
      )}
      <CapWarning show={e?.exceedsCap} />
    </div>
  );
}

function Tile({ label, value, tone }: { label: string; value: string; tone?: 'accent' }) {
  return (
    <div className={`rounded-md border px-3 py-2 ${tone ? 'border-accent/40 bg-accent/5' : 'border-line bg-bg'}`}>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="text-sm font-medium">{value}</dd>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The notes                                                           */
/* ------------------------------------------------------------------ */

/** The Producer's account and the notes, folded away: background, with nothing in it to act on. Any kind of section renders the same way. */
function Notes({ record, onOpenFile }: { record: MergeRecord; onOpenFile: (path: string) => void }) {
  if (!record.report.length && !record.account) return null;
  return (
    <details className="rounded-lg border border-line bg-surface p-4">
      <summary className="cursor-pointer select-none text-sm font-semibold">
        Notes <span className="font-normal text-muted">· what happened and how. Nothing here needs you.</span>
      </summary>
      <div className="mt-3 space-y-2">
        {record.account && (
          <div className="prose-chat rounded-md border border-line bg-bg px-3 py-2 text-sm">
            <h4>The Producer's account</h4>
            <Markdown>{record.account}</Markdown>
          </div>
        )}
        {record.report.map((s) => (
          <ReportSectionView key={s.kind} section={s} onOpenFile={onOpenFile} />
        ))}
      </div>
    </details>
  );
}

function ReportSectionView({ section, onOpenFile }: { section: ReportSection; onOpenFile: (path: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border border-line bg-surface">
      <button type="button" className="flex w-full items-start gap-2 px-4 py-2.5 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={16} className="mt-0.5 shrink-0 text-muted" /> : <ChevronRight size={16} className="mt-0.5 shrink-0 text-muted" />}
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 text-sm font-semibold">
            {section.title} <span className="text-xs font-normal text-muted">({section.items.length})</span>
            {section.needsAuthor && <Badge tone="accent">for you</Badge>}
          </span>
          <span className="block text-xs text-muted">{section.gist}</span>
        </span>
      </button>
      {open && (
        <ul className="space-y-2 border-t border-line px-4 py-3 text-sm">
          {section.items.map((item, i) => (
            <li key={i}>
              <div className="font-medium">{item.title}</div>
              {item.text && <p className="whitespace-pre-wrap text-muted">{item.text}</p>}
              {item.link && <ItemLink link={item.link} onOpenFile={onOpenFile} />}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ItemLink({ link, onOpenFile }: { link: string; onOpenFile: (path: string) => void }) {
  if (/^https?:\/\//.test(link)) {
    return (
      <a href={link} target="_blank" rel="noopener noreferrer" className="text-xs text-accent hover:underline">
        {link}
      </a>
    );
  }
  return (
    <button type="button" className="text-xs text-accent hover:underline" onClick={() => onOpenFile(link)}>
      Open {link}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Intents                                                             */
/* ------------------------------------------------------------------ */

function IncludedIntents({ record }: { record: MergeRecord }) {
  const included = record.intents.filter((i) => record.includedIntentIds.includes(i.id));
  const waiting = record.intents.filter((i) => record.waitingIntentIds.includes(i.id));
  if (!included.length && !waiting.length) return null;
  return (
    <Fieldset legend={`In this merge (${included.length})`} note={waiting.length ? `${waiting.length} more wait for the next merge.` : 'Changing or taking out one of these starts the merge again.'}>
      <ul className="space-y-1.5">
        {included.map((i) => (
          <IntentRow key={i.id} intent={i} />
        ))}
        {waiting.map((i) => (
          <IntentRow key={i.id} intent={i} end={<Badge>next merge</Badge>} />
        ))}
      </ul>
    </Fieldset>
  );
}

function IntentRow({ intent, lead, end }: { intent: Intent; lead?: ReactNode; end?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const Icon = SOURCE_ICON[intent.source];
  return (
    <li className="rounded-md border border-line bg-surface px-3 py-2">
      <div className="flex items-start gap-2">
        {lead}
        <Icon size={15} className="mt-0.5 shrink-0 text-muted" />
        <button type="button" className="flex-1 text-left text-sm" onClick={() => setOpen(!open)}>
          {intent.summary}
        </button>
        {intent.anchor && <Badge>{intent.anchor.path.split('/').pop()} · passage {intent.anchor.passage}</Badge>}
        {end}
      </div>
      {open && (
        <div className="mt-2 space-y-2 pl-6 text-sm text-muted">
          <p className="whitespace-pre-wrap">{intent.detail}</p>
          {intent.verbatim.map((v, i) => (
            <p key={i} className="flex gap-1.5 font-serif italic text-ink">
              <Quote size={13} className="mt-1 shrink-0" /> {v}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}

/** A titled group; `collapsible` lets the author fold it away (open to start). */
function Fieldset({ legend, note, collapsible, children }: { legend: string; note?: string; collapsible?: boolean; children: ReactNode }) {
  if (collapsible) {
    return (
      <details open className="rounded-md border border-line p-3">
        <summary className="cursor-pointer px-1 text-sm font-medium">{legend}</summary>
        <div className="mt-2">
          {note && <p className="mb-2 text-xs text-muted">{note}</p>}
          {children}
        </div>
      </details>
    );
  }
  return (
    <fieldset className="rounded-md border border-line p-3">
      <legend className="px-1 text-sm font-medium">{legend}</legend>
      {note && <p className="mb-2 text-xs text-muted">{note}</p>}
      {children}
    </fieldset>
  );
}
