import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { BookOpen, ChevronDown, ChevronRight, CloudDownload, Folder, FolderPlus, Plus } from 'lucide-react';
import type { ProjectFields, WorkspaceNode } from '@skai/shared';
import { encodeProjectId } from '@skai/shared';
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
      <main className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-8">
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
        <div className="mt-6 rounded-lg border border-line bg-surface p-2">
          {tree.data?.length === 0 && <p className="p-4 text-sm text-muted">No projects yet. Add one to begin.</p>}
          {tree.data?.map((n) => <TreeNode key={n.path} node={n} depth={0} onAdd={setPending} />)}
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

function TreeNode({ node, depth, onAdd }: { node: WorkspaceNode; depth: number; onAdd: (p: Pending) => void }) {
  const [open, setOpen] = useState(true);
  const indent = { paddingLeft: `${depth * 18 + 8}px` };

  if (node.kind === 'project') {
    return (
      <Link to={`/p/${encodeProjectId(node.path)}`} style={indent} className="flex items-center gap-2 rounded-md py-2 pr-2 text-sm hover:bg-sunken">
        <BookOpen size={16} className="text-accent" />
        <span className="font-medium">{node.name}</span>
        {node.summary && (
          <span className="ml-auto flex items-center gap-2 text-xs text-muted">
            {node.summary.format && <span>{node.summary.format}</span>}
            <span>{node.summary.latestVersion ? `v${String(node.summary.latestVersion).padStart(4, '0')}` : 'no version yet'}</span>
            {node.summary.pending > 0 && <Badge tone="accent">{node.summary.pending} pending</Badge>}
            {node.summary.github.state !== 'unavailable' && <Badge tone={GITHUB_TONE[node.summary.github.state]}>{node.summary.github.message}</Badge>}
          </span>
        )}
      </Link>
    );
  }
  return (
    <div>
      <div style={indent} className="group flex items-center gap-1 rounded-md py-1.5 pr-2 text-sm hover:bg-sunken">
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
      {open && node.children.map((c) => <TreeNode key={c.path} node={c} depth={depth + 1} onAdd={onAdd} />)}
    </div>
  );
}
