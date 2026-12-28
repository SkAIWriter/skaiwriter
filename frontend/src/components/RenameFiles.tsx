import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { nameParts, renamed, renameProblem, sortPaths, versionName } from '@skai/shared';
import { api } from '../api/client';
import { moveUnsavedFiles } from '../lib/drafts';
import { Button, Dialog, ErrorNote } from './ui';

const NOTHING_CHANGED = 'Change a name to rename a file.';

/**
 * Rename the draft's files, all at once, so chapters can trade places (spec §10.9). File names set
 * the order of the book, so each row shows where its file would come.
 */
export function RenameFiles({
  pid,
  version: latest,
  names: current,
  merging,
  requestsWaiting,
  onRenamed,
  onClose,
}: {
  pid: string;
  version: number;
  names: string[];
  merging: boolean;
  /** Chat requests and other notes wait for a merge; they may name chapters by their old numbers. */
  requestsWaiting: boolean;
  /** Where each file of the old version is now. */
  onRenamed: (moves: { from: string; to: string }[]) => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  // As they were when this opened: saving makes a new version, and the page behind moves on to it.
  const [version] = useState(latest);
  const [names] = useState(() => sortPaths(current));
  const [stems, setStems] = useState<Record<string, string>>({});
  const [updateSauce, setUpdateSauce] = useState(true);

  const files = names.map((from) => ({ from, to: newName(from, stems[from]) })).filter((f) => f.from !== f.to);
  const problem = files.length ? renameProblem(names, files) : NOTHING_CHANGED;
  const order = sortPaths(names.map((n) => renamed(n, files)));
  const next = versionName(version + 1);

  const save = useMutation({
    mutationFn: () => api.renameDraft(pid, { version, files, updateSauce }),
    onSuccess: async (saved) => {
      const path = (v: number, name: string) => `output/${versionName(v)}/draft/${name}`;
      const moves = names.map((n) => ({ from: path(version, n), to: path(saved.version, renamed(n, files)) }));
      moveUnsavedFiles(pid, moves);
      onRenamed(moves);
      await qc.invalidateQueries();
    },
  });

  if (save.isSuccess) {
    return (
      <Dialog title="Files renamed" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>OK</Button>}>
        <div className="space-y-2 text-sm">
          <p>Saved as {versionName(save.data.version)}. The text is unchanged, so check any chapter headings that carry a number.</p>
          {updateSauce && <p>A request to update sauce is waiting for your next full merge.</p>}
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog
      title="Rename files"
      wide
      keepOnOutsideClick
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={merging || problem !== null || save.isPending} onClick={() => save.mutate()}>
            Save as {next}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-muted">The names set the order of the book. Only names change: headings and the story itself are yours to check. It&apos;s free, and no agent runs.</p>
        <table className="w-full">
          <thead>
            <tr className="text-left text-xs text-muted">
              <th className="pb-1 font-medium">Now</th>
              <th className="pb-1 font-medium">New name</th>
              <th className="pb-1 text-right font-medium">Place in the book</th>
            </tr>
          </thead>
          <tbody>
            {names.map((name, i) => {
              const { folder, stem, ending } = nameParts(name);
              const place = order.indexOf(renamed(name, files));
              return (
                <tr key={name}>
                  <td className="py-0.5 pr-3 text-muted">{name}</td>
                  <td className="py-0.5">
                    <span className="flex items-center gap-1">
                      {folder && <span className="text-muted">{folder}</span>}
                      <input
                        aria-label={`New name for ${name}`}
                        value={stems[name] ?? stem}
                        onChange={(e) => setStems({ ...stems, [name]: e.target.value })}
                        className={`w-full min-w-0 rounded-md border bg-surface px-2 py-1 ${newName(name, stems[name]) === name ? 'border-line' : 'border-accent'}`}
                      />
                      <span className="text-muted">{ending}</span>
                    </span>
                  </td>
                  <td className={`py-0.5 text-right tabular-nums ${place === i ? 'text-muted' : 'font-medium text-accent'}`}>{place === i ? i + 1 : `${i + 1} → ${place + 1}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={updateSauce} onChange={(e) => setUpdateSauce(e.target.checked)} />
          <span>
            Ask the next full merge to update sauce
            <span className="block text-xs text-muted">Sauce refers to chapters by number and name. Until it is updated, agents may be misled by the old ones.</span>
          </span>
        </label>
        {requestsWaiting && <p className="text-warn">Requests are waiting for a merge. If any names a chapter by its number, it means the old one.</p>}
        {merging ? <p className="text-warn">A merge is in progress. Finish or abandon it, then rename.</p> : problem && <p className={files.length ? 'text-danger' : 'text-muted'}>{problem}</p>}
        <ErrorNote error={save.error} />
      </div>
    </Dialog>
  );
}

function newName(name: string, stem: string | undefined): string {
  const parts = nameParts(name);
  return `${parts.folder}${stem ?? parts.stem}${parts.ending}`;
}
