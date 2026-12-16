import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { BookImage, BookOpen, Tablet, Camera, Cloud, Copy, FileCheck, FileDown, Headphones, History, Loader2, PenLine, Settings, Sparkles } from 'lucide-react';
import { moveUnsaved } from '../lib/drafts';
import type { AuthorshipReport, ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { BookAudioDialog } from './ReadAloud';
import { PdfBuildsDialog } from './PdfBuilds';
import { CoverDialog } from './Covers';
import { EbookDialog } from './Ebook';
import { GitHubDialog } from './GitHub';
import { Button, CapWarning, Dialog, ErrorNote, Menu, TextField, usd } from './ui';

/** Snapshot names start with an ISO-like stamp; show it as a readable date. */
function describeSnapshot(name: string): { when: string; label: string } {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-\d+Z-(.*)$/.exec(name);
  if (!m) return { when: '', label: name };
  return { when: new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`).toLocaleString(), label: (m[5] ?? '').replace(/-/g, ' ') };
}

type OutputDialog = 'derive' | 'book-audio' | 'pdf' | 'cover' | 'ebook' | null;

/** Everything made from the latest version: PDFs, the whole book read aloud, the authorship report, derivatives. */
export function OutputMenu({ pid, project, onOpenFile, onAskProducer }: { pid: string; project: ProjectState; onOpenFile: (path: string) => void; onAskProducer: (text: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<OutputDialog>(null);
  const [report, setReport] = useState<AuthorshipReport | null>(null);
  const authorship = useMutation({
    mutationFn: () => api.authorship(pid),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['tree', pid] });
      onOpenFile(res.path);
      // Rebuilt older records are noted in the report itself; only broken hashes need the author's attention at once.
      if (res.integrityProblems.length) setReport(res);
    },
  });
  const v = project.latestVersion;
  const noVersion = v === 0 ? 'Accept a first version to use this' : null;
  const error = authorship.error;

  return (
    <>
      <Menu
        label="Output"
        icon={<FileDown size={14} />}
        items={[
          { label: 'PDF builds…', description: 'Your PDF profiles: build one, view it, tell the designer what to change', icon: <BookOpen size={15} />, onSelect: () => setOpen('pdf') },
          { label: 'Cover…', description: 'The printed wraparound cover at its exact size: art, words, versions', icon: <BookImage size={15} />, onSelect: () => setOpen('cover') },
          { label: 'Ebook (EPUB)…', description: 'A reflowable ebook for Kindle (KDP) and other stores. Free.', icon: <Tablet size={15} />, disabledReason: noVersion, onSelect: () => setOpen('ebook') },
          { label: 'Listen to the whole book', description: 'One audio file, read in the background. Shows the cost first.', icon: <Headphones size={15} />, disabledReason: noVersion, onSelect: () => setOpen('book-audio') },
          'divider',
          { label: 'Authorship report', description: 'What you provided, which models and sources were used. Free.', icon: <FileCheck size={15} />, disabledReason: noVersion, onSelect: () => authorship.mutate() },
          { label: 'Derive…', description: 'A blurb, synopsis or pitch from this version, saved once', icon: <Sparkles size={15} />, disabledReason: noVersion, onSelect: () => setOpen('derive') },
        ]}
      />
      {authorship.isPending && <Loader2 size={14} className="animate-spin text-accent" aria-label="Working" />}
      {error && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
          <ErrorNote error={error} />
        </div>
      )}
      {report && <AuthorshipNotice report={report} onClose={() => setReport(null)} />}
      {open === 'cover' && <CoverDialog pid={pid} onClose={() => setOpen(null)} />}
      {open === 'ebook' && <EbookDialog pid={pid} onClose={() => setOpen(null)} />}
      {open === 'book-audio' && <BookAudioDialog pid={pid} onClose={() => setOpen(null)} />}
      {open === 'pdf' && (
        <PdfBuildsDialog
          pid={pid}
          onClose={() => setOpen(null)}
          onAskProducer={(text) => {
            setOpen(null);
            onAskProducer(text);
          }}
        />
      )}
      {open === 'derive' && (
        <DeriveDialog
          pid={pid}
          version={v}
          onClose={() => setOpen(null)}
          onDone={(path) => {
            setOpen(null);
            onOpenFile(path);
          }}
        />
      )}
    </>
  );
}

/** The project itself: its name, fields and budget, snapshots, and cloning. */
export function ProjectMenu({ pid, project, onSettings, onGitHub }: { pid: string; project: ProjectState; onSettings: () => void; onGitHub: () => void }) {
  const [open, setOpen] = useState<'rename' | 'snapshots' | 'clone' | null>(null);
  return (
    <>
      <Menu
        title="Project"
        icon={<Settings size={15} />}
        items={[
          { label: 'Rename…', description: 'The project’s name in the project list and the top bar', icon: <PenLine size={15} />, onSelect: () => setOpen('rename') },
          { label: 'Settings', description: 'Required fields and the spending cap', icon: <Settings size={15} />, onSelect: onSettings },
          { label: 'Snapshots', description: 'Save the whole project, or go back to a saved state', icon: <History size={15} />, onSelect: () => setOpen('snapshots') },
          { label: 'Clone', description: 'A copy to try another direction', icon: <Copy size={15} />, onSelect: () => setOpen('clone') },
          { label: 'Save to GitHub…', description: 'A copy of the whole project on GitHub, saved when you click', icon: <Cloud size={15} />, onSelect: onGitHub },
        ]}
      />
      {open === 'snapshots' && <SnapshotsDialog pid={pid} project={project} onClose={() => setOpen(null)} />}
      {open === 'clone' && <CloneDialog pid={pid} onClose={() => setOpen(null)} />}
      {open === 'rename' && <RenameDialog pid={pid} current={project.id.split('/').pop() ?? ''} workingTitle={project.meta.fields.workingTitle?.trim() ?? ''} onClose={() => setOpen(null)} />}
    </>
  );
}

/** Shown when the report needs a caveat: rebuilt older records, or files that no longer match their hashes. */
function AuthorshipNotice({ report, onClose }: { report: AuthorshipReport; onClose: () => void }) {
  return (
    <Dialog title={`Authorship report, v${report.version}`} onClose={onClose}>
      {report.reconstructed.length > 0 && (
        <p className="text-sm text-muted">
          Versions {report.reconstructed.map((v) => `v${v}`).join(', ')} were accepted before provenance was recorded, so their records were rebuilt from the change-sets, run files
          and trace. Web pages consulted but not cited, and the delegations in force, are missing for them. Every version from now on is recorded in full when you accept it.
        </p>
      )}
      {report.integrityProblems.length > 0 && (
        <div className="mt-3 text-sm">
          <p className="font-medium text-danger">These records no longer match the files:</p>
          <ul className="mt-1 list-disc pl-5">
            {report.integrityProblems.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="mt-4 flex justify-end">
        <Button variant="primary" onClick={onClose}>
          OK
        </Button>
      </div>
    </Dialog>
  );
}

function SnapshotsDialog({ pid, project, onClose }: { pid: string; project: ProjectState; onClose: () => void }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['snapshots', pid], queryFn: () => api.snapshots(pid) });
  const [label, setLabel] = useState('');
  const [confirming, setConfirming] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => api.saveSnapshot(pid, label),
    onSuccess: async () => {
      setLabel('');
      await qc.invalidateQueries({ queryKey: ['snapshots', pid] });
      await qc.invalidateQueries({ queryKey: ['tree', pid] });
    },
  });
  const restore = useMutation({
    mutationFn: (name: string) => api.restoreSnapshot(pid, name),
    onSuccess: async () => {
      setConfirming(null);
      await qc.invalidateQueries();
      onClose();
    },
  });

  return (
    <Dialog title="Snapshots" wide onClose={onClose}>
      <p className="text-sm text-muted">
        A snapshot saves the whole project. Restoring one first saves the current state as a snapshot, so a restore never loses work.
        Your own input in author/ and the cost trace are histories, so they stay as they are.
      </p>
      <div className="mt-4 flex items-end gap-2">
        <div className="flex-1">
          <TextField label="Label (optional)" value={label} onChange={setLabel} placeholder="e.g. before the big rewrite" />
        </div>
        <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate()}>
          <Camera size={15} /> Save snapshot
        </Button>
      </div>
      <div className="mt-3">
        <ErrorNote error={list.error ?? save.error ?? restore.error} />
      </div>
      <ul className="mt-4 divide-y divide-line rounded-md border border-line">
        {list.data?.length === 0 && <li className="px-3 py-3 text-sm text-muted">No snapshots yet.</li>}
        {list.data?.map((name) => {
          const d = describeSnapshot(name);
          return (
            <li key={name} className="flex items-center gap-3 px-3 py-2 text-sm">
              <div className="flex-1">
                <div>{d.label}</div>
                <div className="text-xs text-muted">{d.when}</div>
              </div>
              {confirming === name ? (
                <>
                  <span className="text-xs text-warn">Restore this?</span>
                  <Button size="sm" onClick={() => setConfirming(null)}>
                    No
                  </Button>
                  <Button size="sm" variant="primary" disabled={restore.isPending || project.merge.state === 'running'} title={project.merge.state === 'running' ? 'Wait for the merge to stop running' : undefined} onClick={() => restore.mutate(name)}>
                    Yes, restore
                  </Button>
                </>
              ) : (
                <Button size="sm" onClick={() => setConfirming(name)}>
                  Restore
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}

function RenameDialog({ pid, current, workingTitle, onClose }: { pid: string; current: string; workingTitle: string; onClose: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [name, setName] = useState(current);
  // Offered ticked when the title went with the old name, so the two don't drift apart unnoticed.
  const [alsoTitle, setAlsoTitle] = useState(!workingTitle || workingTitle === current);
  const titleWouldChange = name.trim() !== workingTitle;
  const rename = useMutation({
    mutationFn: () => api.rename(pid, name, alsoTitle && titleWouldChange),
    onSuccess: async (res) => {
      moveUnsaved(pid, res.pid);
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      await qc.invalidateQueries({ queryKey: ['project', res.pid] });
      onClose();
      navigate(`/p/${res.pid}`, { replace: true });
    },
  });
  const unchanged = !name.trim() || name.trim() === current;
  return (
    <Dialog
      title="Rename this project"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={unchanged || rename.isPending} onClick={() => rename.mutate()}>
            Rename
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">Renames the project’s folder. Versions, history and costs stay as they are.</p>
      <TextField label="Name" value={name} onChange={setName} autoFocus />
      {titleWouldChange && (
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={alsoTitle} onChange={(e) => setAlsoTitle(e.target.checked)} />
          {workingTitle ? `Also change the working title (now “${workingTitle}”)` : 'Also use it as the working title'}
        </label>
      )}
      <p className="mt-1 text-xs text-muted">The working title is what the book, its cover and the agents use. You can also change it in Settings.</p>
      <div className="mt-3">
        <ErrorNote error={rename.error} />
      </div>
    </Dialog>
  );
}

function CloneDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const clone = useMutation({
    mutationFn: () => api.clone(pid, name),
    onSuccess: (res) => {
      onClose();
      navigate(`/p/${res.pid}`);
    },
  });
  return (
    <Dialog
      title="Clone this project"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={clone.isPending} onClick={() => clone.mutate()}>
            Clone
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">
        The clone carries the draft, sauce, your input, and every agent with its coaching. It starts with an empty cost trace.
      </p>
      <TextField label="Name of the clone" value={name} onChange={setName} placeholder="Leave blank for “(clone)”" autoFocus />
      <div className="mt-3">
        <ErrorNote error={clone.error} />
      </div>
    </Dialog>
  );
}

const DERIVATIVE_KINDS = ['blurb', 'publisher summary', 'podcast introduction', 'synopsis', 'query letter', 'cliff notes', 'press kit summary'];

function DeriveDialog({ pid, version, onClose, onDone }: { pid: string; version: number; onClose: () => void; onDone: (path: string) => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState('blurb');
  const [instructions, setInstructions] = useState('');
  const estimate = useQuery({ queryKey: ['derive-estimate', pid, version], queryFn: () => api.estimateDerivative(pid), gcTime: 0 });
  const derive = useMutation({
    mutationFn: () => api.derive(pid, kind, instructions),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['tree', pid] });
      await qc.invalidateQueries({ queryKey: ['project', pid] });
      onDone(res.path);
    },
  });
  const e = estimate.data;
  return (
    <Dialog
      title="Derive a one-off composition"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!kind.trim() || !e || e.exceedsCap || derive.isPending} onClick={() => derive.mutate()}>
            {derive.isPending ? 'Writing…' : e ? `Make it (about ${usd(e.usd)})` : 'Estimating…'}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted">
        Generate a one-off composition using the current project state (sauce and v{String(version).padStart(4, '0')} of the draft). The
        result will be saved in output/derived/ and never updated by later changes. Use this for blurbs or publisher summaries,
        podcast introductions, etc.
      </p>
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-muted">What to make</span>
        <input
          list="derivative-kinds"
          value={kind}
          onChange={(ev) => setKind(ev.target.value)}
          className="h-9 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent"
        />
        <datalist id="derivative-kinds">
          {DERIVATIVE_KINDS.map((k) => <option key={k} value={k} />)}
        </datalist>
      </label>
      <textarea
        value={instructions}
        onChange={(ev) => setInstructions(ev.target.value)}
        rows={3}
        placeholder="Optional: length, tone, audience…"
        className="mt-3 w-full rounded-md border border-line bg-bg p-3 text-sm outline-none focus:border-accent"
      />
      <CapWarning show={e?.exceedsCap} />
      <ErrorNote error={estimate.error ?? derive.error} />
    </Dialog>
  );
}
