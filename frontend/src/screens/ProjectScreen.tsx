import { useCallback, useEffect, useMemo, useState, type ComponentProps, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { AlertTriangle, Bot, House, Settings, ChevronDown, ChevronRight, Eye, GitPullRequestArrow, Loader2, MessageSquare } from 'lucide-react';
import { versionName, type ProjectFileNode, type ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { TopBar } from '../components/TopBar';
import { FileTree } from '../components/FileTree';
import { FileEditor } from '../components/FileEditor';
import { MergePage } from '../components/merge/MergePage';
import { mergeClient } from '../components/merge/mergeClient';
import { ChatDrawer, type ChatPrefill } from '../components/ChatDrawer';
import { ProjectSettings } from '../components/ProjectSettings';
import { PublishMenu, SaveMenu } from '../components/ProjectActions';
import { AgentsPanel } from '../components/AgentsPanel';
import { JobsMenu } from '../components/Jobs';
import { GitHubDialog, GitHubFlag, useNewerOnOpen } from '../components/GitHub';
import { currentPathOf, draftFolder, useUnsavedPaths } from '../lib/drafts';
import { useMergeSaved, useRefreshOnChange } from '../lib/followChanges';
import { RenameFiles } from '../components/RenameFiles';
import { ViewpointDialog } from '../components/ViewpointDialog';
import { Badge, Button, Dialog, ErrorNote, usd } from '../components/ui';
import { useRememberedFlag, useRememberedNumber } from '../lib/remembered';
import { ResizeHandle } from '../components/ResizeHandle';
import { SearchButton, SearchDialog, type SearchState } from '../components/SearchDialog';
import type { FindTarget } from '../lib/findText';
import { SequelSetup } from '../components/SequelSetup';
import { ProjectHome } from '../components/ProjectHome';

const MERGE_VIEW = '::merge';
const AGENTS_VIEW = '::agents';
/** The project's home page, where it opens. */
const HOME_VIEW = '::home';
/** Until the project and its files have loaded, and the first view is chosen. */
const CHOOSING = '::choosing';
/** How often the project (and its merge) is read: often while a merge runs, and still now and then when none does, so the page always reflects the merge. */
const RUNNING_POLL_MS = 1500;
const IDLE_POLL_MS = 5000;
/** The Producer chat's width: the default, and the narrowest it can be dragged to. */
const CHAT_WIDTH = 380;
const CHAT_MIN_WIDTH = 300;

function firstFile(nodes: ProjectFileNode[], path: string): string | null {
  for (const n of nodes) {
    if (n.path === path) {
      if (n.kind === 'file') return n.path;
      const files = n.children.filter((c) => c.kind === 'file');
      // A draft opens at its first chapter; a run or archive folder at its latest file.
      return (n.path.endsWith('/draft') ? files[0] : files.at(-1))?.path ?? null;
    }
    if (path.startsWith(`${n.path}/`)) return firstFile(n.children, path);
  }
  return null;
}

export function ProjectScreen() {
  const { pid = '' } = useParams();
  const [view, setView] = useState<string>(CHOOSING);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [gitHubOpen, setGitHubOpen] = useState(false);
  useNewerOnOpen(pid, () => setGitHubOpen(true));
  const [viewpointOpen, setViewpointOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const [searched, setSearched] = useState<SearchState>({ words: '', older: false });
  const [found, setFound] = useState<(FindTarget & { path: string }) | null>(null);
  const client = useMemo(() => mergeClient(pid), [pid]);

  const project = useQuery({
    queryKey: ['project', pid],
    queryFn: () => api.project(pid),
    refetchInterval: (q) => (q.state.data?.merge.state === 'running' ? RUNNING_POLL_MS : IDLE_POLL_MS),
  });
  const tree = useQuery({ queryKey: ['tree', pid], queryFn: () => api.tree(pid) });
  // A new version (an accepted merge) adds files the tree has not loaded yet.
  useRefreshOnChange(project.data?.latestVersion, tree.refetch);
  // What the finished merge says it saved, until the author has read it.
  const [saved, setSaved] = useState<{ pid: string; notice: string } | null>(null);
  useMergeSaved(pid, project.data?.merge, (m) =>
    // A poll can land after the version is saved and before the engine has written its notice.
    setSaved({ pid, notice: m.notice || `Saved as ${versionName(m.latestVersion)}.` }),
  );
  const closeSaved = () => {
    setSaved(null);
    setView(HOME_VIEW);
  };

  const pendingPaths = useMemo(
    () => new Set((project.data?.changeSet?.intents ?? []).filter((i) => !i.dropped && i.path).map((i) => i.path ?? '')),
    [project.data],
  );

  const unsavedPaths = useUnsavedPaths(pid);
  const inCurrent = currentPathOf(view, project.data?.latestVersion ?? 0);
  const [chatOpen, setChatOpen] = useRememberedFlag('skai:chat-open', true);
  const [chatWidth, setChatWidth] = useRememberedNumber('skai:chat-width', CHAT_WIDTH);
  const [chatPrefill, setChatPrefill] = useState<ChatPrefill | null>(null);
  const askProducer = (text: string) => {
    setChatOpen(true);
    setChatPrefill((p) => ({ text, seq: (p?.seq ?? 0) + 1 }));
  };

  // The tab title says when a long merge needs the author, so they can wait elsewhere.
  const merge = project.data?.merge;
  const tabTitle = project.data ? `${merge?.state === 'running' ? 'Merging… · ' : merge?.needsAuthor ? 'Needs you · ' : ''}${project.data.id.split('/').pop()} · SkAIWriter` : 'SkAIWriter';
  useEffect(() => {
    document.title = tabTitle;
    return () => {
      document.title = 'SkAIWriter';
    };
  }, [tabTitle]);

  // Opening a project shows its home page; with no draft yet, the Producer opens beside it.
  useEffect(() => {
    setView(CHOOSING);
    setSearched({ words: '', older: false });
    setFound(null);
  }, [pid]);
  const version = project.data?.latestVersion;
  useEffect(() => {
    if (view !== CHOOSING || version === undefined) return;
    setView(HOME_VIEW);
    if (!version) setChatOpen(true);
  }, [view, version, setChatOpen]);

  const openFile = (path: string) => {
    const target = tree.data ? firstFile(tree.data, path) : null;
    setView(target ?? path);
  };

  // A failed poll keeps the last good screen (review fault 5); only a project that never loaded shows the error.
  if (project.error && !project.data) {
    return (
      <div className="p-8">
        <ErrorNote error={project.error} />
        <Link to="/" className="mt-4 inline-block text-sm text-accent">
          Back to projects
        </Link>
      </div>
    );
  }
  const p = project.data;
  // A sequel's home page is its setup, and the chat waits, until the author finishes it (spec §10.13).
  const settingUp = p?.meta.sequel?.settingUp ?? false;
  // The project's own name, never the working title: a copy keeps the title, so two projects looked alike.
  const name = p?.id.split('/').pop() ?? '…';
  const workingTitle = p?.meta.fields.workingTitle?.trim();
  const title = workingTitle && workingTitle !== name ? `${name} (working title: ${workingTitle})` : name;

  return (
    <div className="flex h-full flex-col">
      <TopBar
        end={
          <>
            {p && p.missingFields.length > 0 && (
              <Button size="sm" variant="ghost" className="text-warn" onClick={() => setSettingsOpen(true)} title={`Needed before any prose: ${p.missingFields.map((f) => f.label).join(', ')}`}>
                <AlertTriangle size={14} /> Needs {p.missingFields.length} field{p.missingFields.length > 1 ? 's' : ''}
              </Button>
            )}
            {p && <SearchButton onOpen={openSearch} />}
            <JobsMenu pid={pid} onOpenFile={openFile} />
            {p && <GitHubFlag pid={pid} onOpen={() => setGitHubOpen(true)} />}
            {p && <CostMeter project={p} onOpen={() => setSettingsOpen(true)} />}
            {p && <PublishMenu pid={pid} project={p} onOpenFile={openFile} onAskProducer={askProducer} />}
            {p && <SaveMenu pid={pid} project={p} onGitHub={() => setGitHubOpen(true)} />}
            {p && (
              <Button size="sm" variant="ghost" title="Project settings" aria-label="Project settings" onClick={() => setSettingsOpen(true)}>
                <Settings size={15} />
              </Button>
            )}
          </>
        }
      >
        <Link to="/" className="shrink-0 text-sm text-muted hover:text-ink">
          / Projects
        </Link>
        <span className="truncate text-sm font-medium" title={title}>
          / {name}
        </span>
        {p && <Badge>{p.latestVersion ? `v${String(p.latestVersion).padStart(4, '0')}` : 'no version yet'}</Badge>}
      </TopBar>

      <div className="flex min-h-0 flex-1">
        <nav className="flex w-60 shrink-0 flex-col overflow-y-auto border-r border-line bg-surface">
          <div className="space-y-0.5 p-2">
            <NavItem icon={<House size={15} />} label="Home" active={view === HOME_VIEW} onSelect={() => setView(HOME_VIEW)} />
            {p && <MergeNav project={p} active={view === MERGE_VIEW} onSelect={() => setView(MERGE_VIEW)} />}
            <NavItem icon={<Bot size={15} />} label="Agents" active={view === AGENTS_VIEW} onSelect={() => setView(AGENTS_VIEW)} />
            <NavItem icon={<Eye size={15} />} label="Ask a character" hint="Interview a character from their own point of view" onSelect={() => setViewpointOpen(true)} />
          </div>
          {tree.data && <ProjectFiles tree={tree.data} version={p?.latestVersion ?? 0} selected={view} pendingPaths={pendingPaths} unsavedPaths={unsavedPaths} onSelect={setView} onRename={() => setRenameOpen(true)} />}
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto">
          {project.error && p && <p className="border-b border-line bg-sunken px-4 py-1.5 text-xs text-muted">Lost touch with the SkAIWriter server; retrying. What you see may be out of date.</p>}
          {p && view === MERGE_VIEW && (
            <MergePage
              pid={pid}
              record={p.merge}
              client={client}
              onChanged={async () => {
                await project.refetch();
                await tree.refetch();
              }}
              onOpenFile={openFile}
              onAskProducer={askProducer}
            />
          )}
          {view === AGENTS_VIEW && <AgentsPanel pid={pid} onOpenFile={openFile} />}
          {p && view === HOME_VIEW && settingUp && <SequelSetup pid={pid} onDone={() => { setChatOpen(true); void project.refetch(); void tree.refetch(); }} />}
          {p && view === HOME_VIEW && !settingUp && (
            <ProjectHome
              pid={pid}
              project={p}
              chatOpen={chatOpen}
              onOpenChat={() => setChatOpen(true)}
              onOpenMerge={() => setView(MERGE_VIEW)}
              onOpenFile={openFile}
              onAskProducer={askProducer}
            />
          )}
          {!view.startsWith('::') && <FileEditor pid={pid} path={view} find={found?.path === view ? found : undefined} current={inCurrent && tree.data && findNode(tree.data, inCurrent) ? inCurrent : null} onOpenMerge={() => setView(MERGE_VIEW)} onOpenFile={openFile} />}
        </main>
        {settingUp ? null : chatOpen ? (
          <>
          <ResizeHandle
            label="Producer chat width"
            width={chatWidth}
            onWidth={setChatWidth}
            min={CHAT_MIN_WIDTH}
            // The files list (240px) and the editor keep room of their own.
            max={() => window.innerWidth - 240 - 360}
            initial={CHAT_WIDTH}
          />
          <div className="shrink-0" style={{ width: chatWidth }}>
            <ChatDrawer pid={pid} prefill={chatPrefill} onOpenMerge={() => setView(MERGE_VIEW)} onHide={() => setChatOpen(false)} onGetLatest={() => setGitHubOpen(true)} />
          </div>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setChatOpen(true)}
            title="Show the Producer chat"
            className="flex w-10 shrink-0 flex-col items-center gap-2 border-l border-line bg-surface pt-3 text-muted hover:text-ink"
          >
            <MessageSquare size={16} />
            <span className="text-xs [writing-mode:vertical-rl]">Producer</span>
          </button>
        )}
      </div>

      {saved?.pid === pid && (
        <Dialog
          title="Success"
          onClose={closeSaved}
          footer={
            <Button variant="primary" onClick={closeSaved}>
              OK
            </Button>
          }
        >
          <p className="text-sm">Your merge is complete. {saved.notice}</p>
        </Dialog>
      )}
      {searchOpen && (
        <SearchDialog
          pid={pid}
          state={searched}
          onChange={setSearched}
          onOpenHit={(path, hit) => {
            setFound((f) => (hit ? { path, from: hit.from, text: hit.text, seq: (f?.seq ?? 0) + 1 } : null));
            setView(path);
            setSearchOpen(false);
          }}
          onClose={() => setSearchOpen(false)}
        />
      )}
      {settingsOpen && p && <ProjectSettings pid={pid} project={p} onClose={() => setSettingsOpen(false)} />}
      {gitHubOpen && <GitHubDialog pid={pid} onClose={() => setGitHubOpen(false)} />}
      {renameOpen && p && tree.data && (
        <RenameFiles
          pid={pid}
          version={p.latestVersion}
          names={draftNames(tree.data, p.latestVersion)}
          merging={p.merge.state !== 'not_merging' && p.merge.state !== 'configuring'}
          requestsWaiting={(p.changeSet?.intents ?? []).some((i) => !i.dropped && i.source !== 'canvas')}
          onRenamed={(moves) => {
            const to = moves.find((m) => m.from === view)?.to;
            if (to) setView(to);
          }}
          onClose={() => setRenameOpen(false)}
        />
      )}
      {viewpointOpen && (
        <ViewpointDialog
          pid={pid}
          onClose={() => setViewpointOpen(false)}
          onOpenFile={(path) => {
            setViewpointOpen(false);
            void tree.refetch().then(() => openFile(path));
          }}
        />
      )}
    </div>
  );
}

function CostMeter({ project, onOpen }: { project: ProjectState; onOpen: () => void }) {
  const c = project.cost;
  const unpriced = Object.values(c.byModel).some((m) => m.unpriced);
  const tone = c.overCap ? 'text-danger' : c.overAlert ? 'text-warn' : 'text-muted';
  const breakdown = Object.entries(c.byModel)
    .map(([model, m]) => `${model}: ${m.calls} calls, ${usd(m.usd)}${m.unpriced ? ' (unpriced)' : ''}`)
    .join('\n');
  return (
    <button type="button" onClick={onOpen} className={`whitespace-nowrap rounded-md px-2 py-1 text-xs tabular-nums hover:bg-sunken ${tone}`} title={`${breakdown || 'No model calls yet'}\n\nClick to change the spending cap.`}>
      {usd(c.totalUsd)} / {usd(c.capUsd)}
      {unpriced && ' +?'}
    </button>
  );
}

function NavItem({ icon, label, hint, active = false, badge, onSelect }: { icon: ReactNode; label: string; hint?: string; active?: boolean; badge?: ReactNode; onSelect: () => void }) {
  return (
    <button
      type="button"
      title={hint}
      onClick={onSelect}
      className={`flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm ${active ? 'bg-accent/15 font-medium text-ink' : 'text-muted hover:bg-sunken hover:text-ink'}`}
    >
      {icon}
      <span className="flex-1 truncate">{label}</span>
      {badge}
    </button>
  );
}

/** "Merge your changes" is where work turns into a version, so its state shows at a glance, and it is marked when it needs the author. */
function MergeNav({ project, active, onSelect }: { project: ProjectState; active: boolean; onSelect: () => void }) {
  const m = project.merge;
  let badge: ReactNode = null;
  if (m.state === 'running') badge = <Loader2 size={13} className="animate-spin text-accent" aria-label="Merging" />;
  else if (m.needsAuthor) badge = <Badge tone="accent">needs you</Badge>;
  else if (m.state === 'paused') badge = <Badge>paused</Badge>;
  else if (m.waitingIntentIds.length) badge = <Badge>{m.waitingIntentIds.length}</Badge>;
  return <NavItem icon={<GitPullRequestArrow size={15} />} label="Merge your changes" active={active} badge={badge} onSelect={onSelect} />;
}

/** A per-browser layout preference; storage may be unavailable, so it always has a default. */
function findNode(nodes: ProjectFileNode[], path: string): ProjectFileNode | null {
  for (const n of nodes) {
    if (n.path === path) return n;
    if (path.startsWith(`${n.path}/`)) return findNode(n.children, path);
  }
  return null;
}

/** The names of a version's draft files, within its draft folder. */
function draftNames(tree: ProjectFileNode[], version: number): string[] {
  const root = draftFolder(version);
  const files = (n: ProjectFileNode): string[] => (n.kind === 'file' ? [n.path.slice(root.length + 1)] : n.children.flatMap(files));
  const draft = findNode(tree, root);
  return draft ? files(draft) : [];
}

const ALL_FILES_KEY = 'skai:all-files-open';

/**
 * The story first: the current draft and sauce, where the author works. Everything else
 * (agents, the author's own records, older versions, the trace) is under All files.
 */
function ProjectFiles({ tree, version, onRename, ...rest }: { tree: ProjectFileNode[]; version: number; onRename: () => void } & Omit<ComponentProps<typeof FileTree>, 'nodes'>) {
  const [allOpen, setAllOpen] = useRememberedFlag(ALL_FILES_KEY, false);
  const toggle = () => setAllOpen(!allOpen);
  const draft = version ? findNode(tree, draftFolder(version)) : null;
  const sauce = findNode(tree, 'assistant/sauce');
  return (
    <div className="flex-1 border-t border-line">
      <Section
        title="Draft"
        note={version ? versionName(version) : undefined}
        action={
          draft?.children.length ? (
            <button type="button" onClick={onRename} title="Rename or reorder the draft's files" className="font-normal normal-case tracking-normal hover:text-ink">
              Rename files
            </button>
          ) : undefined
        }
      >
        {draft?.children.length ? <FileTree nodes={draft.children} {...rest} /> : <p className="px-3 py-1 text-xs text-muted">No draft yet. It appears here when you accept a merge that writes prose.</p>}
      </Section>
      <Section title="Sauce">
        {sauce?.children.length ? <FileTree nodes={sauce.children} {...rest} /> : <p className="px-3 py-1 text-xs text-muted">Characters, places, timeline and plan appear here after the first merge.</p>}
      </Section>
      <button type="button" onClick={toggle} className="flex w-full items-center gap-1 px-3 pb-1 pt-4 text-xs font-semibold uppercase tracking-wide text-muted hover:text-ink">
        {allOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />} All files
      </button>
      {allOpen && <FileTree nodes={tree} {...rest} />}
    </div>
  );
}

function Section({ title, note, action, children }: { title: string; note?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline gap-1.5 px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-wide text-muted">
        {title}
        {note && <span className="font-normal normal-case tracking-normal">{note}</span>}
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {children}
    </div>
  );
}
