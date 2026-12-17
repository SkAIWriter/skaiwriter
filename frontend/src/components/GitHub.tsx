import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { BookOpen, Cloud, CloudDownload, CloudUpload, ExternalLink, Loader2 } from 'lucide-react';
import { SHARE_LICENCES, type GitHubSaveResult, type GitHubSaveState, type ShareLicenceId } from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, Dialog, ErrorNote, TextField } from './ui';

/** Emphasis only: what each state means and says is decided on the backend. */
export const GITHUB_TONE: Record<GitHubSaveState, 'muted' | 'accent' | 'warn' | 'danger' | 'ok'> = {
  'local-only': 'warn',
  behind: 'warn',
  unreachable: 'danger',
  'signed-out': 'warn',
  newer: 'accent',
  saved: 'ok',
  unavailable: 'muted',
};

function ago(iso: string | null): string {
  if (!iso) return '';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} days ago`;
}

const statusKey = (pid: string) => ['github', pid];

/** The top bar's word on where the project stands against GitHub; a click opens saving. */
export function GitHubFlag({ pid, onOpen }: { pid: string; onOpen: () => void }) {
  // GitHub itself is asked at most every few minutes on the backend; this only refreshes the local part.
  const status = useQuery({ queryKey: statusKey(pid), queryFn: () => api.gitHubStatus(pid), refetchInterval: 60_000 });
  const s = status.data;
  if (!s || s.state === 'unavailable') return null;
  const tone = GITHUB_TONE[s.state];
  const label = s.state === 'saved' ? `Saved to GitHub ${ago(s.savedAt)}` : s.message;
  const color = { ok: 'text-muted', warn: 'text-warn', danger: 'text-danger', accent: 'text-accent', muted: 'text-muted' }[tone];
  return (
    <button type="button" onClick={onOpen} className={`flex max-w-[18rem] items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs hover:bg-sunken ${color}`} title={`${s.message}. Click to save to GitHub.`}>
      <Cloud size={13} className="shrink-0" />
      <span className="truncate">{label}</span>
    </button>
  );
}

/** Save to GitHub: sign in once, choose where the first time, then one click per save. */
export function GitHubDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const qc = useQueryClient();
  const account = useQuery({ queryKey: ['github-account'], queryFn: api.gitHubAccount, refetchInterval: (q) => (q.state.data?.pending ? 3000 : false) });
  const status = useQuery({ queryKey: statusKey(pid), queryFn: () => api.gitHubStatus(pid) });
  const signedIn = account.data?.signedIn ?? false;
  const signIn = useMutation({ mutationFn: api.gitHubSignIn, onSuccess: (a) => qc.setQueryData(['github-account'], a) });
  const cancel = useMutation({ mutationFn: api.gitHubCancelSignIn, onSuccess: (a) => qc.setQueryData(['github-account'], a) });
  const signOut = useMutation({
    mutationFn: api.gitHubSignOut,
    onSuccess: async (a) => {
      qc.setQueryData(['github-account'], a);
      await qc.invalidateQueries({ queryKey: statusKey(pid) });
    },
  });

  // The sign-in finishes on GitHub's page; once it has, this project's state can be read with it.
  useEffect(() => {
    if (signedIn) void qc.invalidateQueries({ queryKey: statusKey(pid) });
  }, [signedIn, pid, qc]);

  const s = status.data;
  const pending = account.data?.pending ?? null;
  return (
    <Dialog title={s?.state === 'newer' ? 'Newer version on GitHub' : 'Save to GitHub'} onClose={onClose} wide keepOnOutsideClick>
      <div className="space-y-4 text-sm">
        <p className="text-muted">
          If you want a backup of this project on GitHub, or want to work on it from another computer, get connected to GitHub here. Nothing is sent until you click Save. Snapshots, audio, picture attempts and PDF builds stay on this computer.
        </p>
        {s && (
          <div className="flex items-center gap-2">
            <Badge tone={GITHUB_TONE[s.state]}>{s.state === 'saved' ? `Saved ${ago(s.savedAt)}` : s.message}</Badge>
            {s.repoUrl && (
              <a href={s.repoUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs text-accent hover:underline">
                {s.repoUrl.replace(/^https?:\/\//, '')} <ExternalLink size={11} />
              </a>
            )}
          </div>
        )}

        {s?.state === 'newer' ? (
          <GetLatest pid={pid} localWork={s.localWork} canGetLatest={s.canGetLatest} reason={s.cannotGetLatestReason} onDone={onClose} />
        ) : account.isLoading ? (
          <Loader2 size={16} className="animate-spin text-muted" />
        ) : !signedIn ? (
          <SignIn pending={pending} error={account.data?.error ?? null} starting={signIn.isPending} onStart={() => signIn.mutate()} onCancel={() => cancel.mutate()} />
        ) : (
          s && <SaveForm pid={pid} state={s.state} suggestedRepoName={s.suggestedRepoName} login={account.data?.login ?? ''} canSave={s.canSave} cannotSaveReason={s.cannotSaveReason} changedFiles={s.changedFiles} />
        )}
        <ErrorNote error={signIn.error ?? status.error ?? account.error} />
        {signedIn && (
          <p className="text-xs text-muted">
            Signed in to GitHub as <span className="font-medium text-ink">{account.data?.login}</span>.{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => signOut.mutate()}>
              Sign out
            </button>
          </p>
        )}
      </div>
    </Dialog>
  );
}

function SignIn({ pending, error, starting, onStart, onCancel }: { pending: { userCode: string; verificationUri: string } | null; error: string | null; starting: boolean; onStart: () => void; onCancel: () => void }) {
  if (!pending) {
    return (
      <div className="space-y-2">
        {error && <p className="text-warn">{error}</p>}
        <p>
          Sign in to GitHub once on this computer. No GitHub account yet? <a href="https://github.com/signup" target="_blank" rel="noreferrer" className="text-accent hover:underline">Make one free</a>, then come back.
        </p>
        <Button variant="primary" disabled={starting} onClick={onStart}>
          <Cloud size={15} /> Sign in to GitHub
        </Button>
      </div>
    );
  }
  const step = (n: number, body: ReactNode) => (
    <li className="flex gap-3">
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-accent text-sm font-semibold text-surface">{n}</span>
      <div className="min-w-0 flex-1 pt-0.5 text-base">{body}</div>
    </li>
  );
  return (
    <div className="space-y-3 rounded-md border border-line bg-sunken p-4">
      <ol className="space-y-4">
        {step(
          1,
          <>
            Write down this code:
            <p className="mt-1 select-all font-mono text-3xl tracking-widest">{pending.userCode}</p>
          </>,
        )}
        {step(
          2,
          <Button variant="primary" onClick={() => window.open(pending.verificationUri, '_blank', 'noopener')}>
            Click to open GitHub <ExternalLink size={13} />
          </Button>,
        )}
        {step(3, 'Fill in the code on the page that opens, and approve.')}
        {step(
          4,
          <span className="flex items-center gap-2">
            Come back here. If you complete the access process, this screen will advance. <Loader2 size={14} className="animate-spin text-muted" />
          </span>,
        )}
      </ol>
      <Button size="sm" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

function SaveForm({
  pid,
  state,
  suggestedRepoName,
  login,
  canSave,
  cannotSaveReason,
  changedFiles,
}: {
  pid: string;
  state: GitHubSaveState;
  suggestedRepoName: string;
  login: string;
  canSave: boolean;
  cannotSaveReason: string | null;
  changedFiles: number;
}) {
  const qc = useQueryClient();
  const first = state === 'local-only';
  const owners = useQuery({ queryKey: ['github-owners'], queryFn: api.gitHubOwners, enabled: first });
  const [owner, setOwner] = useState('');
  const [repoName, setRepoName] = useState(suggestedRepoName);
  const [isPrivate, setIsPrivate] = useState(true);
  const [licence, setLicence] = useState<ShareLicenceId | ''>('');
  const [result, setResult] = useState<GitHubSaveResult | null>(null);
  const save = useMutation({
    mutationFn: () => api.saveToGitHub(pid, first ? { owner: owner || login, repoName: repoName.trim(), isPrivate, licence: isPrivate ? null : licence || null } : null),
    onSuccess: async (r) => {
      setResult(r);
      qc.setQueryData(statusKey(pid), r.status);
      await qc.invalidateQueries({ queryKey: ['workspace'] });
    },
  });

  return (
    <div className="space-y-3">
      {first && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Owner</span>
            <select value={owner || login} onChange={(e) => setOwner(e.target.value)} className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm">
              {(owners.data ?? [{ login, kind: 'user' as const }]).map((o) => (
                <option key={o.login} value={o.login}>
                  {o.login}
                  {o.kind === 'org' ? ' (organization)' : ''}
                </option>
              ))}
            </select>
          </label>
          <TextField label="Repository name" value={repoName} onChange={setRepoName} hint="Letters, digits, “.”, “-” or “_”" />
          <label className="flex items-center gap-2 sm:col-span-2">
            <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} />
            Private: only you, and people you invite on GitHub, can see it
          </label>
          {!isPrivate && (
            <label className="block sm:col-span-2">
              <span className="mb-1 block text-xs font-medium text-muted">Licence: what others may do with it</span>
              <select value={licence} onChange={(e) => setLicence(e.target.value as ShareLicenceId | '')} className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm">
                <option value="">None: all rights reserved, people may only look</option>
                {SHARE_LICENCES.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.label}: {l.summary.toLowerCase()}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {!first && state !== 'saved' && changedFiles > 0 && <p className="text-muted">{changedFiles === 1 ? '1 file has' : `${changedFiles} files have`} changed since the last save.</p>}
      {state === 'saved' ? (
        // Nothing to send: a Save button here only raises the question of what it would do.
        <p className="text-muted">Everything in this project is on GitHub. Make some changes, and you can save again here.</p>
      ) : (
        <>
          {cannotSaveReason && <p className="text-warn">{cannotSaveReason}</p>}
          <Button variant="primary" disabled={!canSave || save.isPending || (first && !repoName.trim())} onClick={() => save.mutate()}>
            {save.isPending ? <Loader2 size={15} className="animate-spin" /> : <CloudUpload size={15} />}
            {first ? 'Make the repository and save' : 'Save to GitHub'}
          </Button>
        </>
      )}
      <ErrorNote error={save.error} />
      {result && (
        <div className="text-xs text-muted">
          {result.committed ? 'Saved.' : 'Nothing had changed since the last save.'}
          {result.skipped.length > 0 && (
            <p className="mt-1 text-warn">
              Left out, too large for GitHub (over 100 MB): {result.skipped.join(', ')}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Open a project saved on GitHub as a new project here: an example, one of the user's repositories, or any address. */
export function OpenFromGitHubDialog({ parent = '', onClose }: { parent?: string; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [url, setUrl] = useState('');
  const account = useQuery({ queryKey: ['github-account'], queryFn: api.gitHubAccount });
  const repos = useQuery({ queryKey: ['github-repos'], queryFn: api.gitHubRepos, enabled: account.data?.signedIn ?? false });
  const open = useMutation({
    mutationFn: (address: string) => api.openFromGitHub(address, parent),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      await qc.invalidateQueries({ queryKey: ['github-examples'] });
      onClose();
      navigate(`/p/${res.pid}`);
    },
  });
  return (
    <Dialog
      title="Open from GitHub"
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!url.trim() || open.isPending} onClick={() => open.mutate(url)}>
            {open.isPending ? <Loader2 size={15} className="animate-spin" /> : <CloudDownload size={15} />} Open
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-muted">Brings a project saved on GitHub here as a new project, with its whole history: your own from another computer, or anyone's public one. A large project can take a few minutes.</p>
        <TextField label="GitHub address" value={url} onChange={setUrl} placeholder="https://github.com/SkAIWriter/circle-pond" autoFocus />
        {repos.data && repos.data.length > 0 && (
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Or one of yours</span>
            <select value="" onChange={(e) => setUrl(e.target.value)} className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm">
              <option value="">Choose a repository…</option>
              {repos.data.map((r) => (
                <option key={r.fullName} value={r.url}>
                  {r.fullName}
                  {r.isPrivate ? ' (private)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {open.isPending && (
          <p className="flex items-center gap-1.5 text-muted">
            <Loader2 size={13} className="animate-spin" /> Getting it from GitHub…
          </p>
        )}
        <ErrorNote error={open.error} />
      </div>
    </Dialog>
  );
}

/** The example projects, offered to anyone who wants to see SkAIWriter's work before starting their own. */
export function ExampleProjects() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const examples = useQuery({ queryKey: ['github-examples'], queryFn: api.gitHubExamples });
  const open = useMutation({
    mutationFn: (url: string) => api.openFromGitHub(url),
    onSuccess: async (res) => {
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      await qc.invalidateQueries({ queryKey: ['github-examples'] });
      navigate(`/p/${res.pid}`);
    },
  });
  // One already opened here is in the project list; listing it again only repeats it.
  const toOpen = examples.data?.filter((e) => !e.openedAs) ?? [];
  if (!toOpen.length) return null;
  return (
    <section className="mt-8">
      <h2 className="text-sm font-semibold">Examples</h2>
      <p className="mt-1 text-xs text-muted">Real projects made with SkAIWriter, opened from GitHub. Look around, or merge a change of your own to see how it works.</p>
      <div className="mt-3 space-y-2">
        {toOpen.map((e) => (
          <div key={e.url} className="flex items-center gap-3 rounded-lg border border-line bg-surface p-3">
            <BookOpen size={16} className="shrink-0 text-accent" />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">{e.name}</div>
              <div className="text-xs text-muted">{e.description}</div>
            </div>
            <Button size="sm" disabled={open.isPending} onClick={() => open.mutate(e.url)}>
              {open.isPending && open.variables === e.url ? <Loader2 size={13} className="animate-spin" /> : <CloudDownload size={13} />} Open
            </Button>
          </div>
        ))}
      </div>
      <ErrorNote error={open.error} />
    </section>
  );
}

/** Get the latest from GitHub. When this computer has work of its own, taking GitHub's version keeps that work in a snapshot. */
function GetLatest({ pid, localWork, canGetLatest, reason, onDone }: { pid: string; localWork: boolean; canGetLatest: boolean; reason: string | null; onDone: () => void }) {
  const qc = useQueryClient();
  const get = useMutation({
    mutationFn: () => api.getLatestFromGitHub(pid, localWork),
    onSuccess: async (r) => {
      qc.setQueryData(statusKey(pid), r.status);
      // Every file may have changed: the draft, the sauce, the chat, the merge.
      await qc.invalidateQueries();
      if (!r.snapshot) onDone();
    },
  });
  if (get.data?.snapshot) {
    return (
      <div className="space-y-2">
        <p>Done: this project is now GitHub's latest version.</p>
        <p className="text-muted">
          This computer's own work is kept in the snapshot <span className="font-mono text-ink">{get.data.snapshot}</span> (Project › Snapshots).
        </p>
        <Button onClick={onDone}>Close</Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p>This project was saved to GitHub from another computer since this one last had it. Get the latest before you go on, so the two don't drift apart.</p>
      {localWork && (
        <p className="rounded-md border border-warn/40 bg-warn/10 p-3 text-warn">
          This computer also has work that isn't on GitHub. Combining the two isn't built yet. Getting the latest makes this project GitHub's version, and keeps this computer's work in a snapshot you can go back to.
        </p>
      )}
      {reason && <p className="text-warn">{reason}</p>}
      <div className="flex gap-2">
        <Button variant="primary" disabled={!canGetLatest || get.isPending} onClick={() => get.mutate()}>
          {get.isPending ? <Loader2 size={15} className="animate-spin" /> : <CloudDownload size={15} />}
          {localWork ? "Take GitHub's version (keep mine in a snapshot)" : 'Get the latest'}
        </Button>
        <Button onClick={onDone}>Not now</Button>
      </div>
      <ErrorNote error={get.error} />
    </div>
  );
}

/** Shown where the author adds to the project (chat, uploads) while GitHub has a newer version. */
export function NewerOnGitHubReminder({ pid, onGetLatest }: { pid: string; onGetLatest: () => void }) {
  const status = useQuery({ queryKey: statusKey(pid), queryFn: () => api.gitHubStatus(pid), refetchInterval: 60_000 });
  if (status.data?.state !== 'newer') return null;
  return (
    <div className="mb-2 flex items-center gap-2 rounded-md border border-accent/40 bg-accent/10 px-3 py-2 text-xs">
      <span className="flex-1">There's a newer version of this project on GitHub. You should probably get it before adding anything.</span>
      <Button size="sm" onClick={onGetLatest}>
        Get the latest
      </Button>
    </div>
  );
}

/** On opening a project, ask GitHub at once (not the few-minutes-old answer) and say so when it has a newer version. */
export function useNewerOnOpen(pid: string, onNewer: () => void): void {
  const qc = useQueryClient();
  // The latest callback, so the check runs once per project opened, not on every render.
  const callback = useRef(onNewer);
  callback.current = onNewer;
  useEffect(() => {
    let live = true;
    api
      .gitHubStatus(pid, true)
      .then((s) => {
        if (!live) return;
        qc.setQueryData(statusKey(pid), s);
        if (s.state === 'newer') callback.current();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [pid, qc]);
}
