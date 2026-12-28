import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { passagesOf, rebuild, type CanvasFile, type MergePassage } from '@skai/shared';
import { api } from '../api/client';
import { readUnsaved, writeUnsaved } from '../lib/drafts';
import { Badge, Button, Dialog, ErrorNote } from './ui';
import { PassageInContext } from './DiffView';

/** Unchanged text shown either side of a difference: enough to place it, with many in one list. */
const CONTEXT_CHARS = 160;

const linesOf = (text: string) => text.split('\n').filter((l) => l.trim());

/**
 * Whether a difference comes from typing over the older version that was never added as an intent,
 * not from what later versions changed: a line typed there, or one of its lines taken out.
 */
function typedHere(p: MergePassage & { kind: 'change' }, saved: Set<string>, typed: Set<string>): boolean {
  return linesOf(p.after).some((l) => !saved.has(l)) || linesOf(p.before).some((l) => saved.has(l) && !typed.has(l));
}

interface Props {
  pid: string;
  /** The older document: its version, its text as saved, and as it stands in this browser. */
  from: string;
  saved: string;
  text: string;
  /** The same document in the current version. */
  to: string;
  current: string;
  onClose: () => void;
  onOpenFile: (path: string) => void;
}

/**
 * Take text from an older version into the current one (spec §10.10). What the author picks goes
 * into the current document as unsaved typing, exactly as if they had typed it there; adding it as
 * an intent stays their step.
 */
export function BringForward(props: Props) {
  const file = useQuery({ queryKey: ['file', props.pid, props.current], queryFn: () => api.file(props.pid, props.current) });
  if (file.data) return <Compare {...props} file={file.data} />;
  return (
    <Dialog title={`Compare with ${props.to}`} onClose={props.onClose}>
      {file.error ? <ErrorNote error={file.error} /> : <p className="text-sm text-muted">Loading…</p>}
    </Dialog>
  );
}

function Compare({ pid, from, saved, text, to, current, file, onClose, onOpenFile }: Props & { file: CanvasFile }) {
  const qc = useQueryClient();
  const base = file.pendingEdit ?? file.content;
  // Fixed while the dialog is open: the passages the author ticks must stay the ones applied.
  const [now] = useState(() => readUnsaved(pid, current) ?? base);
  const passages = useMemo(() => passagesOf({ before: now, after: text }), [now, text]);
  const mine = useMemo(() => {
    const [a, b] = [new Set(linesOf(saved)), new Set(linesOf(text))];
    return new Set(passages.flatMap((p) => (p.kind === 'change' && typedHere(p, a, b) ? [p.n] : [])));
  }, [passages, saved, text]);
  const [picked, setPicked] = useState<ReadonlySet<number>>(new Set());
  const [applied, setApplied] = useState(0);
  const [error, setError] = useState<Error | null>(null);
  const changes = passages.flatMap((p, at) => (p.kind === 'change' ? [{ at, n: p.n }] : []));
  const name = current.split('/draft/')[1] ?? current;

  const apply = () => {
    if ((readUnsaved(pid, current) ?? base) !== now) {
      setError(new Error(`${name} in ${to} was changed while this was open. Close this and compare again.`));
      return;
    }
    const next = rebuild(passages, new Set(changes.map((c) => c.n).filter((n) => !picked.has(n))));
    writeUnsaved(pid, current, next === base ? null : next);
    if (readUnsaved(pid, current) !== (next === base ? null : next)) {
      setError(new Error('This browser could not keep the text, so nothing was applied.'));
      return;
    }
    void qc.invalidateQueries({ queryKey: ['file', pid, current] });
    setApplied(picked.size);
  };

  if (applied) {
    return (
      <Dialog
        title={`Applied to ${to}`}
        onClose={onClose}
        footer={
          <>
            <Button onClick={onClose}>Stay here</Button>
            <Button variant="primary" onClick={() => onOpenFile(current)}>
              Open {name} in {to}
            </Button>
          </>
        }
      >
        <p className="text-sm">
          {applied === 1 ? '1 difference is' : `${applied} differences are`} now unsaved text in {name} of {to}. Open it and choose <strong>Add as an intent</strong> to keep {applied === 1 ? 'it' : 'them'}.
        </p>
      </Dialog>
    );
  }
  return (
    <Dialog
      title={`${name}: ${from} compared with ${to}`}
      size="huge"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!picked.size} onClick={apply}>
            Apply {picked.size || ''} to {to}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <ErrorNote error={error} />
        {changes.length === 0 ? (
          <p className="text-sm">The two are the same.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p className="min-w-64 flex-1">
                Tick what you want from {from}. <ins className="bg-added no-underline">Green</ins> goes into {to}, and <del className="bg-removed">red</del> comes out of it. The rest of {to} stays as it is.
              </p>
              {mine.size > 0 && (
                <Button size="sm" onClick={() => setPicked(new Set([...picked, ...mine]))}>
                  Tick my unsaved edits ({mine.size})
                </Button>
              )}
              {picked.size > 0 && (
                <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>
                  Clear
                </Button>
              )}
            </div>
            <ul className="space-y-3">
              {changes.map((c, i) => (
                <li key={c.n} className={`rounded-md border p-3 ${picked.has(c.n) ? 'border-accent' : 'border-line'}`}>
                  <label className="mb-2 flex items-center gap-2 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={picked.has(c.n)}
                      onChange={(e) => setPicked(new Set(e.target.checked ? [...picked, c.n] : [...picked].filter((n) => n !== c.n)))}
                    />
                    Difference {i + 1} of {changes.length}
                    {mine.has(c.n) && <Badge tone="warn">your unsaved edit</Badge>}
                  </label>
                  <PassageInContext passages={passages} at={c.at} context={CONTEXT_CHARS} />
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Dialog>
  );
}
