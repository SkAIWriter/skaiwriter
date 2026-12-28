import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FilePen } from 'lucide-react';
import { Button, ErrorNote } from '../ui';
import { draftFolder, readUnsaved, useUnsavedPaths, writeUnsaved } from '../../lib/drafts';
import type { MergeClient } from './mergeClient';

const SAUCE = 'assistant/sauce/';

/** An edit typed in this browser that no merge can see yet: a file of the current draft, or sauce. */
export interface UnsavedEdit {
  path: string;
  name: string;
}

/** Text typed over an older version is left out: as an intent it would put that version's words back. */
export function useUnsavedEdits(pid: string, latestVersion: number): UnsavedEdit[] {
  const draft = `${draftFolder(latestVersion)}/`;
  return [...useUnsavedPaths(pid)].flatMap((path) => {
    if (path.startsWith(draft)) return [{ path, name: path.slice(draft.length) }];
    return path.startsWith(SAUCE) ? [{ path, name: `sauce: ${path.slice(SAUCE.length)}` }] : [];
  });
}

/**
 * The author's typing that isn't in the merge, to add as intents (spec §10.4). Until it is saved it
 * is only in this browser, and a new version leaves it behind: Project N lost sight of a rewritten
 * opening that way on 2026-12-28.
 */
export function UnsavedEdits({ pid, edits, client, onChanged, onOpenFile }: { pid: string; edits: UnsavedEdit[]; client: MergeClient; onChanged: () => Promise<unknown> | void; onOpenFile: (path: string) => void }) {
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: async (paths: string[]) => {
      // One at a time: if one fails, the ones before it are in and the rest are still unsaved text.
      for (const path of paths) {
        const text = readUnsaved(pid, path);
        if (text === null) continue;
        await client.saveEdit(path, text);
        await qc.invalidateQueries({ queryKey: ['file', pid, path] });
        // Typed on in another tab meanwhile: that newer text stays unsaved.
        if (readUnsaved(pid, path) === text) writeUnsaved(pid, path, null);
      }
    },
    onSettled: () => onChanged(),
  });
  if (!edits.length) return <ErrorNote error={add.error} />;
  return (
    <section aria-label="Unsaved edits" className="space-y-2 rounded-md border border-warn/40 bg-warn/10 p-3 text-sm">
      <div className="flex items-start gap-3">
        <p className="flex-1">
          <strong>{edits.length === 1 ? '1 file has edits' : `${edits.length} files have edits`} you haven't added.</strong> They are only in this browser, so the merge won't include them unless you add them as intents.
        </p>
        {edits.length > 1 && (
          <Button size="sm" variant="primary" disabled={add.isPending} onClick={() => add.mutate(edits.map((e) => e.path))}>
            Add all {edits.length}
          </Button>
        )}
      </div>
      <ul className="space-y-1">
        {edits.map((e) => (
          <li key={e.path} className="flex items-center gap-2 rounded-md bg-surface px-3 py-1.5">
            <FilePen size={14} className="shrink-0 text-muted" aria-hidden />
            <button type="button" className="flex-1 truncate text-left hover:text-accent hover:underline" title="Open it to read or change the edit first" onClick={() => onOpenFile(e.path)}>
              {e.name}
            </button>
            <Button size="sm" disabled={add.isPending} onClick={() => add.mutate([e.path])}>
              Add as an intent
            </Button>
          </li>
        ))}
      </ul>
      <ErrorNote error={add.error} />
    </section>
  );
}
