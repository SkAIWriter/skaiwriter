import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { BookPlus, FileArchive, BookImage, BookOpen, Tablet, Camera, Cloud, Copy, FileCheck, FileDown, Headphones, History, Loader2, Save, Sparkles } from 'lucide-react';
import type { AuthorshipReport, ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { BookAudioDialog } from './ReadAloud';
import { PdfBuildsDialog } from './PdfBuilds';
import { CoverDialog } from './Covers';
import { SequelDialog } from './SequelDialog';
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
export type OutputKind = Exclude<OutputDialog, null> | 'authorship' | 'zip';

/**
 * The Publish windows, for the Publish menu and the project's home page: `open` opens one (the
 * authorship report is made at once and opened as a file, and the zip downloads), after naming any
 * files the author excluded from publication; `windows` must be rendered.
 */
export function useOutputs({ pid, project, onOpenFile, onAskProducer }: { pid: string; project: ProjectState; onOpenFile: (path: string) => void; onAskProducer: (text: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<OutputDialog>(null);
  const [warned, setWarned] = useState<OutputKind | null>(null);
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
  const start = (kind: OutputKind) => {
    if (kind === 'authorship') authorship.mutate();
    else if (kind === 'zip') downloadPublished(pid);
    else setOpen(kind);
  };
  const windows = (
    <>
      {warned && (
        <ExcludedNotice
          files={project.excludedFiles}
          kind={warned}
          onClose={() => setWarned(null)}
          onContinue={() => {
            setWarned(null);
            start(warned);
          }}
        />
      )}
      {authorship.error && (
        <div className="fixed bottom-4 left-1/2 z-50 -translate-x-1/2">
          <ErrorNote error={authorship.error} />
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
  return {
    open: (kind: OutputKind) => (project.excludedFiles.length ? setWarned(kind) : start(kind)),
    making: authorship.isPending,
    windows,
  };
}

/** Before anything is published: the files the author excluded, so none is missed by accident (spec §10.8). */
function ExcludedNotice({ files, kind, onContinue, onClose }: { files: string[]; kind: OutputKind; onContinue: () => void; onClose: () => void }) {
  return (
    <Dialog
      title="Some files are excluded"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" onClick={onContinue}>
            Continue
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <p className="font-medium">The following files are excluded from publication:</p>
        <ul className="list-disc pl-5">
          {files.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
        {kind === 'authorship' && <p className="text-muted">The authorship report still counts them: it covers everything in the version, and is written once, when the version is saved.</p>}
        {kind === 'zip' && <p className="text-muted">A PDF or audiobook you made before you last changed what is included is left out of the zip until you make it again. The authorship report still counts every file.</p>}
        <p className="text-muted">To include a file, open it and tick “Included in Publication”.</p>
      </div>
    </Dialog>
  );
}

/** Download the zip of everything made from the latest version (free: it asks no model). */
function downloadPublished(pid: string): void {
  const a = document.createElement('a');
  a.href = api.publishZipUrl(pid);
  a.download = '';
  a.click();
}

export function PublishMenu(props: { pid: string; project: ProjectState; onOpenFile: (path: string) => void; onAskProducer: (text: string) => void }) {
  const outputs = useOutputs(props);
  const noVersion = props.project.latestVersion === 0 ? 'Accept a first version to use this' : null;
  return (
    <>
      <Menu
        label="Publish"
        icon={<FileDown size={14} />}
        items={[
          { label: 'PDF builds…', description: 'Your PDF profiles: build one, view it, tell the designer what to change', icon: <BookOpen size={15} />, onSelect: () => outputs.open('pdf') },
          { label: 'Cover…', description: 'The printed wraparound cover at its exact size: art, words, versions', icon: <BookImage size={15} />, onSelect: () => outputs.open('cover') },
          { label: 'Ebook (EPUB)…', description: 'A reflowable ebook for Kindle (KDP) and other stores. Free.', icon: <Tablet size={15} />, disabledReason: noVersion, onSelect: () => outputs.open('ebook') },
          { label: 'Listen to the whole book', description: 'One audio file, read in the background. Shows the cost first.', icon: <Headphones size={15} />, disabledReason: noVersion, onSelect: () => outputs.open('book-audio') },
          'divider',
          { label: 'Authorship report', description: 'What you provided, which models and sources were used. Free.', icon: <FileCheck size={15} />, disabledReason: noVersion, onSelect: () => outputs.open('authorship') },
          { label: 'Derive…', description: 'A blurb, synopsis or pitch from this version, saved once', icon: <Sparkles size={15} />, disabledReason: noVersion, onSelect: () => outputs.open('derive') },
          'divider',
          { label: 'Download everything (zip)', description: 'The draft and everything made from this version, in one file. Free.', icon: <FileArchive size={15} />, disabledReason: noVersion, onSelect: () => outputs.open('zip') },
        ]}
      />
      {outputs.making && <Loader2 size={14} className="animate-spin text-accent" aria-label="Working" />}
      {outputs.windows}
    </>
  );
}

/** Keeping the project: snapshots, a clone, a copy on GitHub. */
export function SaveMenu({ pid, project, onGitHub }: { pid: string; project: ProjectState; onGitHub: () => void }) {
  const [open, setOpen] = useState<'snapshots' | 'clone' | 'sequel' | null>(null);
  return (
    <>
      <Menu
        title="Save"
        icon={<Save size={15} />}
        items={[
          { label: 'Snapshots', description: 'Save the whole project, or go back to a saved state', icon: <History size={15} />, onSelect: () => setOpen('snapshots') },
          { label: 'Clone', description: 'A copy to try another direction', icon: <Copy size={15} />, onSelect: () => setOpen('clone') },
          {
            label: 'Start a sequel…',
            description: 'A new project that begins where this book ends',
            icon: <BookPlus size={15} />,
            disabledReason: project.meta.sequel?.settingUp ? 'Finish setting up this sequel first' : project.latestVersion === 0 ? 'Accept a first version to use this' : null,
            onSelect: () => setOpen('sequel'),
          },
          { label: 'Save to GitHub…', description: 'A copy of the whole project on GitHub, saved when you click', icon: <Cloud size={15} />, onSelect: onGitHub },
        ]}
      />
      {open === 'snapshots' && <SnapshotsDialog pid={pid} project={project} onClose={() => setOpen(null)} />}
      {open === 'sequel' && <SequelDialog pid={pid} version={project.latestVersion} onClose={() => setOpen(null)} />}
      {open === 'clone' && <CloneDialog pid={pid} onClose={() => setOpen(null)} />}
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
