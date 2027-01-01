import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { SEARCH_GROUPS, versionName, type SearchFile, type SearchGroup, type SearchHit } from '@skai/shared';
import { api } from '../api/client';
import { unsavedTexts } from '../lib/drafts';
import { Badge, Button, Dialog, ErrorNote } from './ui';

const GROUP_TITLES: Record<SearchGroup, string> = {
  draft: 'Draft',
  sauce: 'Sauce',
  notes: 'What you said and uploaded',
  other: 'Other project files',
  older: 'Older versions and saved edits',
};
/** Typing settles for this long before a search is sent. */
const SETTLE_MS = 250;
/** Places listed for a file before "Show more". */
const SHOWN = 4;

/** What the author last searched for, kept while the project is open so the results are there to come back to. */
export interface SearchState {
  words: string;
  older: boolean;
}

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

/** The Search button, which also opens on ⌘K (Ctrl+K). */
export function SearchButton({ onOpen }: { onOpen: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(MAC ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return;
      e.preventDefault();
      onOpen();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onOpen]);
  return (
    <Button size="sm" variant="ghost" title={`Search this project (${MAC ? '⌘K' : 'Ctrl+K'})`} onClick={onOpen}>
      <Search size={14} /> Search
    </Button>
  );
}

/** Search the whole project; each result is a link that opens the file at those words (spec §10.12). */
export function SearchDialog({ pid, state, onChange, onOpenHit, onClose }: { pid: string; state: SearchState; onChange: (s: SearchState) => void; onOpenHit: (path: string, hit: SearchHit | null) => void; onClose: () => void }) {
  const { words, older } = state;
  const [asked, setAsked] = useState(words.trim());
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current?.select();
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setAsked(words.trim()), SETTLE_MS);
    return () => clearTimeout(t);
  }, [words]);
  const search = useQuery({
    queryKey: ['search', pid, asked, older],
    queryFn: () => api.search(pid, asked, older, unsavedTexts(pid)),
    enabled: asked !== '',
    placeholderData: keepPreviousData,
    // Always from the files as they are now: an edit or a merge may have changed them.
    staleTime: 0,
  });
  const found = asked ? search.data : undefined;

  return (
    <Dialog title="Search this project" wide onClose={onClose}>
      <input
        ref={input}
        autoFocus
        type="search"
        aria-label="Words to find"
        placeholder="Words to find"
        maxLength={200}
        value={words}
        onChange={(e) => onChange({ ...state, words: e.target.value })}
        className="h-10 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent"
      />
      <label className="mt-2 flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" checked={older} onChange={(e) => onChange({ ...state, older: e.target.checked })} />
        Also search older versions and saved edits
      </label>
      <div className="mt-3">
        <ErrorNote error={search.error} />
      </div>
      <p role="status" className="text-xs text-muted">
        {!asked
          ? 'Finds the exact words, ignoring capitals, accents and spacing. Your unsaved typing is searched too.'
          : !found
            ? search.isFetching && 'Searching…'
            : found.files.length
              ? `${found.total.toLocaleString()} ${found.total === 1 ? 'place' : 'places'} in ${found.files.length.toLocaleString()} ${found.files.length === 1 ? 'file' : 'files'}`
              : `Nothing found for “${asked}”.${older ? '' : ' Older versions were not searched.'}`}
      </p>
      {found &&
        SEARCH_GROUPS.map((group) => {
          const files = found.files.filter((f) => f.group === group);
          if (!files.length) return null;
          return (
            <section key={group} className="mt-5">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{GROUP_TITLES[group]}</h3>
              <ul className="mt-1 space-y-3">
                {files.map((f) => (
                  <FoundFile key={f.path} file={f} onOpen={(hit) => onOpenHit(f.path, hit)} />
                ))}
              </ul>
            </section>
          );
        })}
    </Dialog>
  );
}

function FoundFile({ file, onOpen }: { file: SearchFile; onOpen: (hit: SearchHit | null) => void }) {
  const [all, setAll] = useState(false);
  const hits = all ? file.hits : file.hits.slice(0, SHOWN);
  const uncounted = file.total - file.hits.length;
  return (
    <li>
      <div className="flex items-center gap-2 text-sm">
        <button type="button" title={file.path} onClick={() => onOpen(file.hits[0] ?? null)} className="truncate text-left font-medium text-accent hover:underline">
          {file.name}
        </button>
        {file.group === 'older' && file.version && <Badge>{versionName(file.version)}</Badge>}
        {file.at && <span className="shrink-0 text-xs text-muted">{new Date(file.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}</span>}
      </div>
      <ul>
        {hits.map((h) => (
          <li key={h.from}>
            <button type="button" onClick={() => onOpen(h)} className="w-full rounded px-2 py-1 text-left text-sm text-muted hover:bg-sunken hover:text-ink">
              {h.before}
              <mark className="rounded bg-accent/20 px-0.5 font-medium text-ink">{h.text}</mark>
              {h.after}
            </button>
          </li>
        ))}
      </ul>
      {!all && file.hits.length > SHOWN && (
        <button type="button" onClick={() => setAll(true)} className="px-2 text-xs text-accent hover:underline">
          Show {file.hits.length - SHOWN} more
        </button>
      )}
      {all && uncounted > 0 && <p className="px-2 text-xs text-muted">And {uncounted.toLocaleString()} more in this file.</p>}
    </li>
  );
}
