import { useState } from 'react';
import { ChevronDown, ChevronRight, FileText, Folder } from 'lucide-react';
import type { ProjectFileNode } from '@skai/shared';

/** Folders that start closed: they fill up fast and are rarely what the author wants first. */
const COLLAPSED = new Set(['trace', 'author', 'snapshots', 'output', 'assistant/agents', 'assistant/runs', 'assistant/changesets', 'assistant/chat', 'assistant/audio', 'assistant/coaching', 'assistant/regression', 'assistant/previous', 'assistant/sequel']);

export function FileTree({
  nodes,
  selected,
  pendingPaths,
  unsavedPaths,
  onSelect,
}: {
  nodes: ProjectFileNode[];
  selected: string | null;
  pendingPaths: Set<string>;
  /** Files with unsaved typing in this browser. */
  unsavedPaths: Set<string>;
  onSelect: (path: string) => void;
}) {
  return (
    <div className="py-1 text-[13px]">
      {nodes.map((n) => (
        <Node key={n.path} node={n} depth={0} selected={selected} pendingPaths={pendingPaths} unsavedPaths={unsavedPaths} onSelect={onSelect} />
      ))}
    </div>
  );
}

function Node({
  node,
  depth,
  selected,
  pendingPaths,
  unsavedPaths,
  onSelect,
}: {
  node: ProjectFileNode;
  depth: number;
  selected: string | null;
  pendingPaths: Set<string>;
  /** Files with unsaved typing in this browser. */
  unsavedPaths: Set<string>;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = useState(!COLLAPSED.has(node.path));
  const indent = { paddingLeft: `${depth * 12 + 8}px` };

  if (node.kind === 'file') {
    const active = selected === node.path;
    return (
      <button
        type="button"
        style={indent}
        onClick={() => onSelect(node.path)}
        className={`flex w-full items-center gap-1.5 truncate py-1 pr-2 text-left ${active ? 'bg-accent/15 text-ink' : 'text-muted hover:bg-sunken hover:text-ink'}`}
        title={node.path}
      >
        <FileText size={13} className="shrink-0" />
        <span className="truncate">{node.name}</span>
        {unsavedPaths.has(node.path) && <span className="ml-auto h-1.5 w-1.5 shrink-0 rounded-full bg-warn" title="Unsaved changes" />}
        {pendingPaths.has(node.path) && (
          <span className={`${unsavedPaths.has(node.path) ? '' : 'ml-auto '}h-1.5 w-1.5 shrink-0 rounded-full bg-accent`} title="Has an intent waiting to merge" />
        )}
      </button>
    );
  }
  return (
    <div>
      <button type="button" style={indent} onClick={() => setOpen(!open)} className="flex w-full items-center gap-1 py-1 pr-2 text-left text-ink hover:bg-sunken">
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        <Folder size={13} className="text-muted" />
        <span className="truncate">{node.name}</span>
      </button>
      {open &&
        node.children.map((c) => (
          <Node key={c.path} node={c} depth={depth + 1} selected={selected} pendingPaths={pendingPaths} unsavedPaths={unsavedPaths} onSelect={onSelect} />
        ))}
    </div>
  );
}
