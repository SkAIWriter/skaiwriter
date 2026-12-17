import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { BookOpen, ChevronDown, ChevronRight, CloudDownload, Folder, FolderPlus, Plus } from 'lucide-react';
import type { ProjectFields, WorkspaceNode } from '@skai/shared';
import { encodeProjectId } from '@skai/shared';
import { ago } from '../lib/time';
import { api } from '../api/client';
import { TopBar } from '../components/TopBar';
import { HomeFooter } from '../components/About';
import { FieldsForm } from '../components/FieldsForm';
import { ExampleProjects, GITHUB_TONE, OpenFromGitHubDialog } from '../components/GitHub';
import { Badge, Button, Dialog, ErrorNote, TextField } from '../components/ui';

type Pending = { kind: 'folder' | 'project'; parent: string } | null;

export function ChooserScreen() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const tree = useQuery({ queryKey: ['workspace'], queryFn: api.workspace });
  const [pending, setPending] = useState<Pending>(null);
  const [opening, setOpening] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [fields, setFields] = useState<ProjectFields>({});

  const close = () => {
    setPending(null);
    setFolderName('');
    setFields({});
  };

  const createFolder = useMutation({
    mutationFn: () => api.createFolder(pending?.parent ?? '', folderName),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['workspace'] });
      close();
    },
  });
  const createProject = useMutation({
    mutationFn: () => api.createProject(pending?.parent ?? '', fields),
    onSuccess: (res) => navigate(`/p/${res.pid}`),
  });

  return (
    <div className="flex h-full flex-col">
      <TopBar>
        <span className="text-sm text-muted">/ Projects</span>
      </TopBar>
      <main className="mx-auto w-full max-w-3xl flex-1 overflow-y-auto px-4 py-8">
        <div className="flex items-center justify-between">
          <h1 className="text-xl font-semibold">Projects</h1>
          <div className="flex gap-2">
            <Button onClick={() => setOpening(true)}>
              <CloudDownload size={16} /> Open from GitHub
            </Button>
            <Button onClick={() => setPending({ kind: 'folder', parent: '' })}>
              <FolderPlus size={16} /> Add folder
            </Button>
            <Button variant="primary" onClick={() => setPending({ kind: 'project', parent: '' })}>
              <Plus size={16} /> Add project
            </Button>
          </div>
        </div>
        <ErrorNote error={tree.error} />
        <div className="mt-6">
          {tree.data?.length === 0 && <p className="rounded-lg border border-line bg-surface p-4 text-sm text-muted">No projects yet. Add one to begin.</p>}
          {tree.data && <Nodes nodes={tree.data} onAdd={setPending} />}
        </div>
        <ExampleProjects />
        <HomeFooter />
        {opening && <OpenFromGitHubDialog onClose={() => setOpening(false)} />}
      </main>

      {pending?.kind === 'folder' && (
        <Dialog
          title={pending.parent ? `New folder in ${pending.parent}` : 'New folder'}
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Cancel</Button>
              <Button variant="primary" disabled={!folderName.trim() || createFolder.isPending} onClick={() => createFolder.mutate()}>
                Create
              </Button>
            </>
          }
        >
          <TextField label="Folder name" value={folderName} onChange={setFolderName} autoFocus />
          <div className="mt-3">
            <ErrorNote error={createFolder.error} />
          </div>
        </Dialog>
      )}

      {pending?.kind === 'project' && (
        <Dialog
          title={pending.parent ? `New project in ${pending.parent}` : 'New project'}
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Cancel</Button>
              <Button variant="primary" disabled={createProject.isPending} onClick={() => createProject.mutate()}>
                Create project
              </Button>
            </>
          }
        >
          <p className="mb-4 text-sm text-muted">
            Every field can be left blank. The Producer will ask for what it needs before it writes any prose.
          </p>
          <FieldsForm fields={fields} onChange={setFields} />
          <div className="mt-3">
            <ErrorNote error={createProject.error} />
          </div>
        </Dialog>
      )}
    </div>
  );
}

/** Projects as cards in a grid; folders as sections holding their own. */
function Nodes({ nodes, onAdd }: { nodes: WorkspaceNode[]; onAdd: (p: Pending) => void }) {
  const projects = nodes.filter((n) => n.kind === 'project');
  const folders = nodes.filter((n) => n.kind === 'folder');
  return (
    <div className="space-y-4">
      {projects.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {projects.map((n) => (
            <ProjectCard key={n.path} node={n} />
          ))}
        </div>
      )}
      {folders.map((n) => (
        <FolderSection key={n.path} node={n} onAdd={onAdd} />
      ))}
    </div>
  );
}

function ProjectCard({ node }: { node: WorkspaceNode }) {
  const s = node.summary;
  const showTitle = s?.workingTitle && s.workingTitle.trim().toLowerCase() !== node.name.trim().toLowerCase();
  const worked = s ? ago(s.lastWorkedAt) : '';
  return (
    <Link
      to={`/p/${encodeProjectId(node.path)}`}
      className="flex flex-col rounded-lg border border-line bg-surface p-4 transition hover:border-accent/60 hover:shadow-sm"
    >
      <div className="flex items-start gap-2">
        <BookOpen size={18} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0">
          <div className="font-medium leading-snug">{node.name}</div>
          {showTitle && <div className="truncate text-xs italic text-muted">{s.workingTitle}</div>}
        </div>
      </div>
      {s?.format && <p className="mt-2 line-clamp-2 text-xs text-muted">{s.format}</p>}
      {s && (
        <div className="mt-auto pt-3">
          <div className="text-xs text-muted">
            {s.latestVersion ? `Version ${s.latestVersion}` : 'No version yet'}
            {worked && ` · last worked on ${worked}`}
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {s.pending > 0 && <Badge tone="accent">{s.pending === 1 ? '1 change waiting' : `${s.pending} changes waiting`}</Badge>}
            {s.github.state !== 'unavailable' && <Badge tone={GITHUB_TONE[s.github.state]}>{s.github.message}</Badge>}
          </div>
        </div>
      )}
    </Link>
  );
}

function FolderSection({ node, onAdd }: { node: WorkspaceNode; onAdd: (p: Pending) => void }) {
  const [open, setOpen] = useState(true);
  return (
    <section>
      <div className="group flex items-center gap-1 py-1 text-sm">
        <button type="button" className="flex flex-1 items-center gap-1.5 text-left" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Folder size={16} className="text-muted" />
          <span className="font-medium">{node.name}</span>
        </button>
        <div className="flex gap-1 opacity-0 group-hover:opacity-100">
          <Button size="sm" variant="ghost" onClick={() => onAdd({ kind: 'folder', parent: node.path })}>
            <FolderPlus size={14} /> Folder
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onAdd({ kind: 'project', parent: node.path })}>
            <Plus size={14} /> Project
          </Button>
        </div>
      </div>
      {open && (
        <div className="ml-2 mt-2 border-l border-line pl-4">
          {node.children.length ? <Nodes nodes={node.children} onAdd={onAdd} /> : <p className="text-xs text-muted">Empty folder</p>}
        </div>
      )}
    </section>
  );
}
