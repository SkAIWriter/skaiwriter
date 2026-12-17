import { useEffect, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { ChevronDown, ChevronRight, FilePen, ImageIcon, Loader2, MessageSquare, Mic, Quote, Upload } from 'lucide-react';
import {
  MERGE_KINDS,
  MERGE_STATES,
  PROOFREAD_SCOPES,
  STOP_LEVELS,
  versionName,
  type Intent,
  type MergeAction,
  type MergeActionRequest,
  type MergeChange,
  type MergeKind,
  type MergeParameters,
  type MergeRecord,
  type ProofreadScope,
  type ReportSection,
  type StopLevel,
} from '@skai/shared';
import { Badge, Button, CapWarning, ConfirmDialog, Dialog, ErrorNote, InfoTip, usd } from '../ui';
import { ChangeDialog } from './ChangeDialog';
import type { MergeClient } from './mergeClient';
import { actionWords, duration, OWNER_WORDS, STATE_WORDS } from './mergeWords';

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
  const words = STATE_WORDS[record.state](record);
  const [confirming, setConfirming] = useState<MergeAction | null>(null);
  const act = useMutation({
    mutationFn: (req: MergeActionRequest) => props.client.act(req),
    onSuccess: async () => {
      setConfirming(null);
      await props.onChanged();
    },
  });
  const run = (req: MergeActionRequest) => act.mutate(req);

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

        {record.state === 'configuring' && <Configure {...props} busy={act.isPending} onStart={run} />}
        {record.state === 'running' && <Running record={record} />}
        {record.state === 'paused' && <Paused {...props} busy={act.isPending} onResume={run} />}
        {record.state === 'approving' && <Approving {...props} busy={act.isPending} onAct={run} />}

        <ActionRow
          actions={record.actions.filter((a) => !OWN_CONTROLS[record.state].includes(a.id))}
          state={record.state}
          busy={act.isPending}
          onChoose={(a) => (a.asksFirst ? setConfirming(a) : run({ action: a.id }))}
        />
      </section>

      {record.state === 'approving' && <Report {...props} />}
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
  approving: ['accept', 'merge_again'],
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
    <div className="flex flex-wrap gap-2 border-t border-line pt-3">
      {actions.map((a) => {
        const w = actionWords(a.id);
        const label = a.id === 'abandon' && state === 'running' ? 'Cancel the merge' : w.label;
        return (
          <Button key={a.id} variant={a.asksFirst ? 'danger' : 'secondary'} disabled={busy} title={w.detail} onClick={() => onChoose(a)}>
            {label}
          </Button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Configuring                                                         */
/* ------------------------------------------------------------------ */

function Configure({ record, client, busy, onStart, onChanged }: MergePageProps & { busy: boolean; onStart: (req: MergeActionRequest) => void }) {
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
  const estimate = useEstimate(client, { action: 'start', intentIds: chosen, parameters }, chosen.length > 0);
  const drop = useMutation({ mutationFn: (v: { id: string; dropped: boolean }) => client.setIntentDropped(v.id, v.dropped), onSuccess: () => onChanged() });
  const start = record.actions.find((a) => a.id === 'start');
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
      <GuidanceField value={guidance} onChange={setGuidance} />
      <EstimateLine estimate={estimate} />
      {start && (
        <div className="flex justify-end">
          <Button variant="primary" disabled={busy || !chosen.length || !estimate.data || estimate.data.exceedsCap} onClick={() => onStart({ action: 'start', intentIds: chosen, parameters, guidance })} title={actionWords('start').detail}>
            {actionWords('start').label}
            {estimate.data ? ` (likely about ${usd(estimate.data.likelyUsd)} a round)` : ''}
          </Button>
        </div>
      )}
    </div>
  );
}

function useEstimate(client: MergeClient, req: Pick<MergeActionRequest, 'action' | 'intentIds' | 'parameters'>, enabled = true) {
  // The last estimate stays on screen while a changed setting is estimated again, so the button doesn't flicker off.
  return useQuery({ queryKey: ['merge-estimate', req], queryFn: () => client.estimate(req), enabled, gcTime: 0, placeholderData: keepPreviousData });
}

function EstimateLine({ estimate }: { estimate: ReturnType<typeof useEstimate> }) {
  const e = estimate.data;
  return (
    <div className="text-xs text-muted">
      <ErrorNote error={estimate.error} />
      {e ? (
        <p>
          One round is likely about {usd(e.likelyUsd)}, and at most about {usd(e.mostUsd)} if it writes a new chapter several ways and needs every revision ({e.calls} model calls).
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
    note: 'Your direct edits and chat instructions are made as wording changes, then the chapters are proofread for spelling, punctuation, grammar and consistency. No sauce update, candidates or checkers. Anything that changes the story waits for a full merge.',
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
    <Fieldset legend="How the merge runs" note="It runs round after round with the Producer's recommendations, and stops at whichever of these comes first.">
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <fieldset className="sm:col-span-2">
          <legend className="mb-1 font-medium">Kind of merge</legend>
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
        <label className="block">
          <span className="mb-1 block font-medium">Rounds at most</span>
          <input type="number" min={1} max={10} value={value.maxRounds} onChange={(e) => set({ maxRounds: Math.min(10, Math.max(1, Number(e.target.value) || 1)) })} className={field} />
          <span className="mt-0.5 block text-xs text-muted">One round is a single pass.</span>
        </label>
        <label className="block">
          <span className="mb-1 block font-medium">Budget for the whole merge (US$)</span>
          <input type="number" min={0.5} step="0.5" value={value.budgetUsd} onChange={(e) => set({ budgetUsd: Math.max(0.5, Number(e.target.value) || 0.5) })} className={field} />
          {suggestedBudgetUsd !== undefined && suggestedBudgetUsd !== value.budgetUsd && (
            <button type="button" className="mt-0.5 block text-xs text-accent hover:underline" onClick={() => set({ budgetUsd: suggestedBudgetUsd })}>
              Use {usd(suggestedBudgetUsd)}, suggested for {value.maxRounds} round{value.maxRounds === 1 ? '' : 's'}
            </button>
          )}
        </label>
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
        {p.stages ? `Stage ${p.stage} of ${p.stages} · ` : ''}Round {p.round} of at most {p.rounds} · {usd(p.spentUsd)} so far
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
          {estimate.data && <p className="text-xs text-muted">The rest of this round is likely under {usd(estimate.data.likelyUsd)}; finished stages are not paid for again.</p>}
          <CapWarning show={estimate.data?.exceedsCap} />
          <div className="flex justify-end">
            <Button variant="primary" disabled={busy} title={actionWords('resume').detail} onClick={() => onResume({ action: 'resume', ...(takesParameters && changing ? { parameters } : {}) })}>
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

function Approving(props: MergePageProps & { busy: boolean; onAct: (req: MergeActionRequest) => void }) {
  const { record, busy } = props;
  const s = record.summary;
  const [dialog, setDialog] = useState<'accept' | 'merge_again' | null>(null);
  return (
    <div className="space-y-3">
      {s && (
        <>
          <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label="Rounds" value={String(s.rounds)} />
            <Tile label="Cost" value={usd(s.costUsd)} />
            <Tile label="Time" value={duration(s.seconds)} />
            <Tile label="Changes" value={`${s.changes.chapters} chapter${s.changes.chapters === 1 ? '' : 's'}, ${s.changes.sauceFiles} sauce${s.changes.pictures ? `, ${s.changes.pictures} picture${s.changes.pictures === 1 ? '' : 's'}` : ''}`} />
            <Tile label="Decided for you" value={String(s.decisions)} />
            <Tile label="Still recommended" value={String(s.recommendations)} />
            <Tile label="Questions" value={String(s.questions)} tone={s.questions ? 'accent' : undefined} />
            <Tile label="Problems met" value={String(s.errors.length)} />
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
        </>
      )}
      {record.account && (
        <details open className="rounded-md border border-line bg-bg px-3 py-2">
          <summary className="cursor-pointer select-none text-sm font-medium">The Producer's account</summary>
          <div className="prose-chat mt-2 text-sm">
            <Markdown>{record.account}</Markdown>
          </div>
        </details>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {record.actions.some((a) => a.id === 'merge_again') && (
          <Button disabled={busy} title={actionWords('merge_again').detail} onClick={() => setDialog('merge_again')}>
            {actionWords('merge_again').label}
          </Button>
        )}
        {record.actions.some((a) => a.id === 'accept') && (
          <Button variant="primary" disabled={busy} title={actionWords('accept').detail} onClick={() => setDialog('accept')}>
            {actionWords('accept').label}
          </Button>
        )}
      </div>
      {dialog === 'accept' && <AcceptDialog {...props} onClose={() => setDialog(null)} />}
      {dialog === 'merge_again' && <MergeAgainDialog {...props} onClose={() => setDialog(null)} />}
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

/** Accept (spec §10.4): every change is ticked; one the author unticks goes back into the intents, with a note. */
function AcceptDialog({ pid, record, client, busy, onAct, onClose, onOpenFile }: MergePageProps & { busy: boolean; onAct: (req: MergeActionRequest) => void; onClose: () => void }) {
  const [excluded, setExcluded] = useState<Record<string, string>>({});
  const [reading, setReading] = useState<MergeChange | null>(null);
  const estimate = useEstimate(client, { action: 'accept' });
  const next = versionName(record.latestVersion + 1);
  const keeping = record.changes.length - Object.keys(excluded).length;
  return (
    <Dialog
      title={`Accept the merge as ${next}`}
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Not yet</Button>
          <Button variant="primary" disabled={busy || estimate.data?.exceedsCap} onClick={() => onAct({ action: 'accept', excludedChanges: Object.entries(excluded).map(([path, reason]) => ({ path, reason })) })}>
            {record.changes.length && !keeping ? 'Save without any of them' : `Accept and save ${next}`}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="text-muted">Everything is ticked. Untick a change you don't want: it goes back into your intents, with a note that you left it out, for a later merge. Click a name to read it.</p>
        {record.changes.length === 0 ? (
          <p>This merge changes no file{record.summary?.changes.pictures ? ', only pictures' : ''}.</p>
        ) : (
          <ul className="divide-y divide-line rounded-md border border-line">
            {record.changes.map((c) => {
              const out = c.path in excluded;
              return (
                <li key={c.path} className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={`Include ${c.name}`}
                      checked={!out}
                      onChange={(e) => {
                        const nextExcluded = { ...excluded };
                        if (e.target.checked) delete nextExcluded[c.path];
                        else nextExcluded[c.path] = '';
                        setExcluded(nextExcluded);
                      }}
                    />
                    <Badge tone={c.kind === 'draft' ? 'accent' : 'muted'}>{c.kind}</Badge>
                    <button type="button" className={`min-w-0 flex-1 truncate text-left hover:text-accent ${out ? 'line-through opacity-60' : ''}`} title={c.serves.length ? `For: ${c.serves.join('; ')}` : undefined} onClick={() => setReading(c)}>
                      {c.name}
                    </button>
                    {c.status !== 'changed' && <Badge tone={c.status === 'new' ? 'ok' : 'danger'}>{c.status}</Badge>}
                    {c.notes.map((n) => (
                      <Badge key={n}>{n}</Badge>
                    ))}
                  </div>
                  {out && (
                    <input
                      value={excluded[c.path]}
                      onChange={(e) => setExcluded({ ...excluded, [c.path]: e.target.value })}
                      placeholder="Why? (optional; it goes with the intent)"
                      className="mt-1.5 w-full rounded-md border border-line bg-bg px-2 py-1 text-sm outline-none focus:border-accent"
                    />
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {estimate.data && estimate.data.likelyUsd > 0 && <p className="text-muted">Accepting makes the planned pictures first, about {usd(estimate.data.likelyUsd)}, then saves {next}.</p>}
        <CapWarning show={estimate.data?.exceedsCap} />
        <ErrorNote error={estimate.error} />
      </div>
      {reading && <ChangeDialog pid={pid} client={client} change={reading} onOpenFile={onOpenFile} onClose={() => setReading(null)} />}
    </Dialog>
  );
}

/** Merge again (spec §10.4): more rounds on the same intents, with what the author adds. */
function MergeAgainDialog({ record, client, busy, onAct, onClose }: MergePageProps & { busy: boolean; onAct: (req: MergeActionRequest) => void; onClose: () => void }) {
  const [comments, setComments] = useState('');
  const [recommendations, setRecommendations] = useState(!!record.summary?.recommendations);
  const [parameters, setParameters] = useState<MergeParameters>(record.parameters);
  const [guidance, setGuidance] = useState('');
  const estimate = useEstimate(client, { action: 'merge_again', parameters });
  const something = comments.trim() || guidance.trim() || recommendations;
  return (
    <Dialog
      title="Merge again"
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Not now</Button>
          <Button variant="primary" disabled={busy || !something || !estimate.data || estimate.data.exceedsCap} onClick={() => onAct({ action: 'merge_again', comments, recommendations, parameters, guidance })}>
            Merge again{estimate.data ? ` (likely about ${usd(estimate.data.likelyUsd)} a round)` : ''}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-muted">It starts from this result and changes only what you ask. Answer the Producer's questions here too.</p>
        <label className="block">
          <span className="mb-1 block font-medium">What to change, or your answers</span>
          <textarea value={comments} onChange={(e) => setComments(e.target.value)} rows={4} placeholder="In your own words." className="w-full rounded-md border border-line bg-bg p-2 outline-none focus:border-accent" />
        </label>
        {!!record.summary?.recommendations && (
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={recommendations} onChange={(e) => setRecommendations(e.target.checked)} />
            <span>
              Make the Producer's {record.summary.recommendations} recommended change{record.summary.recommendations === 1 ? '' : 's'}
              <span className="block text-xs text-muted">They are listed under "What the Producer still recommends".</span>
            </span>
          </label>
        )}
        <ParametersFields value={parameters} onChange={setParameters} suggestedBudgetUsd={estimate.data?.suggestedBudgetUsd} />
        <GuidanceField value={guidance} onChange={setGuidance} />
        <EstimateLine estimate={estimate} />
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ */
/* The notes                                                           */
/* ------------------------------------------------------------------ */

/** The notes under the summary, a section per kind, each folded under its one-line gist. Any kind renders the same way. */
function Report({ record, onOpenFile }: MergePageProps) {
  if (!record.report.length) return null;
  return (
    <section className="space-y-2" aria-label="The notes">
      <h3 className="px-1 text-sm font-semibold">The notes</h3>
      {record.report.map((s) => (
        <ReportSectionView key={s.kind} section={s} onOpenFile={onOpenFile} />
      ))}
    </section>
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
