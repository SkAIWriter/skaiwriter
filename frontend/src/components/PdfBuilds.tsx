import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, Download, ExternalLink, Loader2, MessageSquare, Pencil, Plus, Send, Trash2 } from 'lucide-react';
import type { CostEstimate, PdfBuild, PdfProfile, PdfRound } from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, CapWarning, Dialog, ErrorNote, TextField, usd } from './ui';

const POLL_MS = 2000;

function TextArea({ label, value, onChange, rows = 8, placeholder }: { label: string; value: string; onChange: (v: string) => void; rows?: number; placeholder?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <textarea
        value={value}
        rows={rows}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
      />
    </label>
  );
}

/** A link that looks like a button, for opening and downloading the PDF. */
const LINK_BUTTON = 'inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-xs font-medium text-accent hover:bg-bg';

const cost = (e: CostEstimate | undefined) => (e ? `up to ${usd(e.usd)}` : '');

/** What the author takes to the Producer: what the designer raised, ready to add to and send. */
function producerMessage(build: PdfBuild, round: PdfRound): string {
  const list = (items: string[]) => items.map((i) => `- ${i}`).join('\n');
  return [
    `The designer's review of the "${build.profileName}" PDF (v${String(build.version).padStart(4, '0')}) raised this.`,
    round.forAuthor.length ? `For me to decide:\n${list(round.forAuthor)}` : '',
    round.matches ? '' : `Still wrong after ${build.rounds.length} round${build.rounds.length === 1 ? '' : 's'}:\n${list(round.problems)}`,
    'Help me decide what to change.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** What the printer did on its own (fitting type, sharing text over pages, blank pages), folded away. */
function PrinterNotes({ summary, items }: { summary: (n: number) => string; items: string[] }) {
  if (!items.length) return null;
  return (
    <details className="mt-2 text-xs text-muted">
      <summary className="cursor-pointer">{summary(items.length)}</summary>
      <ul className="mt-1 list-disc pl-5">
        {items.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
    </details>
  );
}

/** Publish › PDF builds: the profiles, each one's build of the latest version, and notes to the designer (spec §10.3). */
export function PdfBuildsDialog({ pid, onClose, onAskProducer }: { pid: string; onClose: () => void; onAskProducer: (text: string) => void }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<PdfProfile | 'new' | null>(null);
  const state = useQuery({
    queryKey: ['pdf-builds', pid],
    queryFn: () => api.pdfBuilds(pid),
    refetchInterval: (q) => (Object.values(q.state.data?.builds ?? {}).some((b) => b.status === 'running') ? POLL_MS : false),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['pdf-builds', pid] });
  const s = state.data;

  return (
    <Dialog title="PDF builds" onClose={onClose} wide>
      {!s ? (
        state.error ? <ErrorNote error={state.error} /> : <Loader2 size={16} className="animate-spin text-accent" />
      ) : editing ? (
        <ProfileEditor pid={pid} profile={editing === 'new' ? null : editing} onDone={() => { setEditing(null); void refresh(); }} />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-muted">
            Each profile describes a PDF in your words. Building one has the designer lay out v{String(s.version).padStart(4, '0')}, print it, look at the pages and fix what doesn&rsquo;t match, then gives you the PDF.
          </p>
          {s.blocked && <p className="text-sm text-warn">{s.blocked}</p>}
          {s.profiles.map((p) => (
            <ProfileCard key={p.slug} pid={pid} profile={p} build={s.builds[p.slug]} outdated={s.outdated.includes(p.slug)} estimate={s.estimates[p.slug]} blocked={s.blocked} onEdit={() => setEditing(p)} onChanged={refresh} onAskProducer={onAskProducer} />
          ))}
          <Button onClick={() => setEditing('new')}>
            <Plus size={14} /> New profile
          </Button>
        </div>
      )}
    </Dialog>
  );
}

function ProfileCard({ pid, profile, build, outdated, estimate, blocked, onEdit, onChanged, onAskProducer }: { pid: string; profile: PdfProfile; build: PdfBuild | undefined; outdated: boolean; estimate: CostEstimate | undefined; blocked: string | null; onEdit: () => void; onChanged: () => Promise<void>; onAskProducer: (text: string) => void }) {
  const [note, setNote] = useState('');
  const [remember, setRemember] = useState(true);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const run = useMutation({
    mutationFn: (withNote: string) => api.runPdfBuild(pid, profile.slug, withNote, withNote ? remember : false),
    onSuccess: async () => {
      setNote('');
      await onChanged();
    },
  });
  const remove = useMutation({ mutationFn: () => api.deletePdfProfile(pid, profile.slug), onSuccess: onChanged });
  const busy = build?.status === 'running' || run.isPending;
  const last = build?.rounds.at(-1);
  const needsAuthor = Boolean(last && (last.forAuthor.length || !last.matches));
  const designBox = useRef<HTMLDivElement>(null);
  const designInput = useRef<HTMLTextAreaElement>(null);

  return (
    <section className="rounded-md border border-line p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">{profile.name}</h3>
          <p className="mt-1 line-clamp-3 whitespace-pre-line text-xs text-muted">{profile.description}</p>
        </div>
        <div className="flex shrink-0 gap-1">
          <Button size="sm" variant="ghost" onClick={onEdit} title="Edit this profile">
            <Pencil size={13} />
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)} title="Delete this profile">
            <Trash2 size={13} />
          </Button>
        </div>
      </div>
      {confirmDelete && (
        <div className="mt-2 flex items-center gap-2 text-xs">
          <span>Delete “{profile.name}”? Its PDFs stay in the version folders.</span>
          <Button size="sm" variant="danger" onClick={() => remove.mutate()}>
            Delete
          </Button>
          <Button size="sm" onClick={() => setConfirmDelete(false)}>
            Keep
          </Button>
        </div>
      )}

      <div className="mt-3 space-y-2 text-sm">
        {build?.status === 'running' && (
          <p className="flex items-center gap-2 text-muted">
            <Loader2 size={14} className="animate-spin text-accent" /> Building… {build.rounds.length ? `round ${build.rounds.length} done` : ''} (details in Tasks)
          </p>
        )}
        {build?.status === 'failed' && <p className="text-danger">{build.error}</p>}
        {last && build && (
          <div className="rounded-md bg-sunken p-3">
            <h4 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
              {outdated ? 'PDF is out of date' : 'PDF is complete'}
              {last.matches && !last.forAuthor.length && <Badge tone="ok">Matches the profile</Badge>}
            </h4>
            <p className="mt-0.5 text-xs text-muted">
              {last.pages} pages{last.sheets ? ` on ${last.sheets} sheet${last.sheets === 1 ? '' : 's'}, two pages a side` : ''} · {build.rounds.length} round{build.rounds.length === 1 ? '' : 's'} of layout and review
            </p>
            {outdated && <p className="mt-2 text-xs text-warn">The files included in publication have changed since this PDF was made. Update it below before you publish.</p>}
            {last.understood && (
              <p className="mt-2 text-xs">
                <span className="font-medium">What the designer understood:</span> <span className="text-muted">{last.understood}</span>
              </p>
            )}
            {last.leftOut.length > 0 && (
              <p className="mt-1 text-xs">
                <span className="font-medium">Left out, as you asked:</span> <span className="text-muted">{last.leftOut.join(', ')}</span>
              </p>
            )}
            {last.howToPrint && (
              <p className="mt-1 text-xs">
                <span className="font-medium">How to print it:</span> <span className="text-muted">{last.howToPrint}</span>
              </p>
            )}
            <div className="mt-2 flex flex-wrap gap-2">
              <a className={LINK_BUTTON} href={api.pdfBuildUrl(pid, build.version, profile.slug)} target="_blank" rel="noopener noreferrer">
                <ExternalLink size={13} /> View the PDF
              </a>
              <a className={LINK_BUTTON} href={api.pdfBuildUrl(pid, build.version, profile.slug, true)} download>
                <Download size={13} /> Download the PDF
              </a>
            </div>
            <PrinterNotes summary={(n) => `Type made smaller to fit in ${n} place${n === 1 ? '' : 's'}`} items={last.fitted} />
            <PrinterNotes summary={(n) => `Pages the printer arranged: ${n}`} items={last.arranged} />
          </div>
        )}

        {build && last && needsAuthor && !busy && (
          <div className="rounded-md border border-warn/40 p-3">
            <h4 className="text-sm font-semibold">{last.matches ? 'The designer needs you to decide something' : 'The review still found problems'}</h4>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button size="sm" onClick={() => onAskProducer(producerMessage(build, last))} title="Closes this and opens the Producer chat with the problems ready to send; nothing is sent until you do">
                <MessageSquare size={13} /> Exit and work with the Producer to change the content
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  designBox.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                  designInput.current?.focus();
                }}
              >
                <ArrowDown size={13} /> Scroll down to change the design
              </Button>
            </div>
            {last.forAuthor.length > 0 && (
              <div className="mt-3 text-xs">
                <p className="font-medium">For you to decide</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-muted">
                  {last.forAuthor.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            {!last.matches && (
              <div className="mt-3 text-xs">
                <p className="font-medium">Still wrong after {build.rounds.length} rounds</p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-muted">
                  {last.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {build && build.authorNotes.length > 0 && <p className="text-xs text-muted">Your notes for this build: {build.authorNotes.map((n) => `“${n.text}”`).join(', ')}</p>}

        {!last && !busy && (
          <Button variant="primary" size="sm" disabled={Boolean(blocked)} title={blocked ?? undefined} onClick={() => run.mutate('')}>
            Build PDF ({cost(estimate)})
          </Button>
        )}
        {last && !busy && (
          <div ref={designBox} className="space-y-2 border-t border-line pt-3">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted">Tell the designer what to change</span>
              <div className="relative">
                <textarea
                  ref={designInput}
                  value={note}
                  rows={3}
                  placeholder="e.g. Let's capitalize chapter titles"
                  onChange={(e) => setNote(e.target.value)}
                  className="w-full rounded-md border border-line bg-bg px-3 py-2 pb-10 text-sm outline-none focus:border-accent"
                />
                <Button variant="primary" size="sm" className="absolute bottom-2.5 right-2" disabled={!note.trim() || Boolean(blocked)} onClick={() => run.mutate(note)}>
                  <Send size={13} /> Send ({cost(estimate)})
                </Button>
              </div>
            </label>
            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /> Also keep this in the profile, for later builds
            </label>
            <Button size="sm" disabled={Boolean(blocked)} title="Lay out the latest version again with the profile as it is now, and review it" onClick={() => run.mutate('')}>
              Update the PDF with my design changes ({cost(estimate)})
            </Button>
          </div>
        )}
        <CapWarning show={estimate?.exceedsCap} />
        <ErrorNote error={run.error ?? remove.error} />
      </div>
    </section>
  );
}

function ProfileEditor({ pid, profile, onDone }: { pid: string; profile: PdfProfile | null; onDone: () => void }) {
  const [name, setName] = useState(profile?.name ?? '');
  const [description, setDescription] = useState(profile?.description ?? '');
  const save = useMutation({
    mutationFn: () => (profile ? api.savePdfProfile(pid, profile.slug, name, description) : api.createPdfProfile(pid, name, description)),
    onSuccess: onDone,
  });
  return (
    <div className="space-y-3">
      <TextField label="Name" value={name} onChange={setName} placeholder="e.g. Children's book" autoFocus />
      <TextArea
        label="How the PDF should look, in your words"
        value={description}
        onChange={setDescription}
        rows={12}
        placeholder="e.g. Pictures vertically centred on each page, the text opposite, also vertically centred. No paragraph indent."
      />
      <ErrorNote error={save.error} />
      <div className="flex justify-end gap-2">
        <Button onClick={onDone}>Cancel</Button>
        <Button variant="primary" disabled={!name.trim() || save.isPending} onClick={() => save.mutate()}>
          Save profile
        </Button>
      </div>
    </div>
  );
}
