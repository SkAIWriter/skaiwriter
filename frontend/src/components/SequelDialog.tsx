import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { versionName } from '@skai/shared';
import { api } from '../api/client';
import { readUnsaved } from '../lib/drafts';
import { useUnsavedEdits } from './merge/UnsavedEdits';
import { Button, Dialog, ErrorNote, TextField } from './ui';

/** Add or remove one entry. */
function toggled(set: ReadonlySet<string>, item: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(item)) next.add(item);
  return next;
}

/** Save › Start a sequel (spec §10.13): what comes along, then a new project that stands alone. Free: it asks no model. */
export function SequelDialog({ pid, version, onClose }: { pid: string; version: number; onClose: () => void }) {
  const navigate = useNavigate();
  const plan = useQuery({ queryKey: ['sequel-plan', pid], queryFn: () => api.sequelPlan(pid), gcTime: 0 });
  const [typed, setTyped] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<ReadonlySet<string>>(new Set());
  const unsaved = useUnsavedEdits(pid, version);
  const [without, setWithout] = useState<ReadonlySet<string>>(new Set());
  const name = typed ?? plan.data?.suggestedName ?? '';
  const start = useMutation({
    mutationFn: () =>
      api.startSequel(pid, {
        name,
        permissions: [...permissions],
        unsaved: unsaved.filter((e) => !without.has(e.path)).flatMap((e) => {
          const content = readUnsaved(pid, e.path);
          return content === null ? [] : [{ path: e.path, content }];
        }),
      }),
    onSuccess: (res) => {
      onClose();
      navigate(`/p/${res.pid}`);
    },
  });
  const p = plan.data;
  return (
    <Dialog
      title="Start a sequel"
      wide
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!p || !name.trim() || start.isPending} onClick={() => start.mutate()}>
            {start.isPending ? 'Starting…' : 'Start the sequel'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        <p className="text-muted">A new project that begins where this book ends. It stands alone: nothing you change here afterwards reaches it, and this project is not changed. Starting it is free.</p>
        <TextField label="Name of the sequel" value={name} onChange={setTyped} autoFocus />
        {p && (
          <>
            <section>
              <h3 className="font-medium">The book it follows</h3>
              <p className="mt-1 text-muted">
                {p.book.length} {p.book.length === 1 ? 'file' : 'files'} of {versionName(p.version)}
                {p.edited.length > 0 && `, with your edits waiting to merge in ${p.edited.join(', ')}`}.
                {p.notes.length > 0 && ` ${p.notes.join(', ')} ${p.notes.length === 1 ? 'is' : 'are'} not in the publication, so ${p.notes.length === 1 ? 'it comes' : 'they come'} along as your notes, not as things that happened.`}
              </p>
            </section>
            {unsaved.length > 0 && (
              <fieldset className="rounded-md border border-warn/40 bg-warn/10 p-3">
                <legend className="sr-only">Typing you haven’t added</legend>
                <p>You have typing you never added as an intent. Include it in the book?</p>
                {unsaved.map((e) => (
                  <label key={e.path} className="mt-1 flex items-center gap-2">
                    <input type="checkbox" checked={!without.has(e.path)} onChange={() => setWithout((x) => toggled(x, e.path))} />
                    {e.name}
                  </label>
                ))}
              </fieldset>
            )}
            {(p.requests.length > 0 || p.mergeOpen) && (
              <section className="rounded-md border border-warn/40 bg-warn/10 p-3">
                {p.mergeOpen && <p>A merge is open. What it proposes is not part of the book until you accept it.</p>}
                {p.requests.length > 0 && (
                  <>
                    <p>These requests are not text yet, so they stay behind. Merge them first if the book needs them:</p>
                    <ul className="mt-1 list-disc pl-5">
                      {p.requests.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </>
                )}
              </section>
            )}
            {p.permissions.length > 0 && (
              <fieldset>
                <legend className="font-medium">What the Producer may still decide on its own</legend>
                <p className="text-muted">You gave these permissions for this book. Tick the ones that hold for the sequel.</p>
                {p.permissions.map((r) => (
                  <label key={r} className="mt-1 flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={permissions.has(r)} onChange={() => setPermissions((x) => toggled(x, r))} />
                    {r}
                  </label>
                ))}
              </fieldset>
            )}
            <p className="text-muted">Your agents and their coaching, art style and pronunciation notes come along. Old versions, the chat, merges, audio, covers and costs stay behind. Next, agents check every fact in sauce against the book before it is let in; you see that cost first.</p>
          </>
        )}
        <ErrorNote error={plan.error ?? start.error} />
      </div>
    </Dialog>
  );
}
