import { useQuery } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import type { EnsembleReport, MergeChange } from '@skai/shared';
import { Dialog, ErrorNote } from '../ui';
import { DiffView } from '../DiffView';
import { ReadAloud } from '../ReadAloud';
import type { MergeClient } from './mergeClient';

/** One proposed change, read in a dialog: what changed, how it was composed, and read aloud. Its text is fetched when opened. */
export function ChangeDialog({ pid, mergeId, client, change, onOpenFile, onClose }: { pid: string; mergeId: string; client: MergeClient; change: MergeChange; onOpenFile: (path: string) => void; onClose: () => void }) {
  const text = useQuery({ queryKey: ['merge-change', pid, mergeId, change.path], queryFn: () => client.change(change.path) });
  const full = text.data?.change;
  return (
    <Dialog title={`${change.kind === 'draft' ? 'Draft' : 'Sauce'} · ${change.name}${change.status === 'new' ? ' (new)' : ''}`} onClose={onClose} size="huge">
      <ErrorNote error={text.error} />
      {full && full.rewritesVerbatim.length > 0 && (
        <div className="mb-3 rounded-md bg-warn/5 px-3 py-2 text-xs text-warn">
          This rewrites text you typed verbatim: {full.rewritesVerbatim.map((v) => `“${v}”`).join(', ')}. Your original stays in author/.
        </div>
      )}
      {text.data?.ensemble && <EnsembleNote ensemble={text.data.ensemble} onOpenFile={onOpenFile} />}
      {full && change.kind === 'draft' && full.after && (
        <div className="mb-2 flex justify-end">
          <ReadAloud pid={pid} text={full.after} label="Listen to the new version" name={`${change.name}-proposed`} />
        </div>
      )}
      {full ? <DiffView before={full.before} after={full.after} pid={pid} /> : !text.error && <p className="p-4 text-sm text-muted">Loading…</p>}
    </Dialog>
  );
}

/** How a composed chapter was made: each candidate, what the checkers found in it, and what the Composer took. */
function EnsembleNote({ ensemble, onOpenFile }: { ensemble: EnsembleReport; onOpenFile: (path: string) => void }) {
  return (
    <details className="border-b border-line bg-sunken px-4 py-2 text-sm">
      <summary className="cursor-pointer select-none text-xs text-muted hover:text-ink">
        How it was composed: {ensemble.candidates.length} drafts, combined by {ensemble.composer}
      </summary>
      <p className="mt-2 text-xs text-muted">Read any candidate to compare. To use parts of one instead, reject the change and say which.</p>
      <ul className="mt-2 space-y-1">
        {ensemble.candidates.map((c) => (
          <li key={c.agent} className="flex flex-wrap items-baseline gap-x-2">
            <button type="button" className="font-medium hover:text-accent" onClick={() => onOpenFile(c.file)}>
              {c.agent}
            </button>
            <span className="text-xs text-muted">
              {c.model} · {c.findings} finding{c.findings === 1 ? '' : 's'}
            </span>
            <span className="text-xs">used: {c.used || 'not said'}</span>
          </li>
        ))}
      </ul>
      {ensemble.skipped.length > 0 && <p className="mt-1 text-xs text-muted">Skipped: {ensemble.skipped.join('; ')}</p>}
      {ensemble.notes && (
        <details className="mb-1 mt-2 text-xs text-muted">
          <summary className="cursor-pointer select-none hover:text-ink">The Composer's notes</summary>
          <div className="prose-chat mt-1">
            <Markdown>{ensemble.notes}</Markdown>
          </div>
        </details>
      )}
    </details>
  );
}
