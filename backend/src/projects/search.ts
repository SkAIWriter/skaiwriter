import { sortPaths, type SearchFile, type SearchGroup, type SearchHit, type SearchResults, type UnsavedTexts } from '@skai/shared';
import { joinPath } from '../storage/types';
import { mapLimit } from '../concurrency';
import { AGENTS_DIR, ASSISTANT_DIR, AUTHOR_DIR, COACHING_DIR, DERIVED_DIR, KEEP_EXACT_DIR, LISTEN_DIR, PREVIOUS_DIR, PDF_PROFILES_DIR, SAUCE_DIR, VERSION_DRAFT, VIEWPOINTS_DIR, versionDir } from './folders';
import { waitingEdits } from './canvas';
import { stampTime, type ProjectStore } from './projectStore';

/*
 * Searching a project (spec §10.12): the exact words, in the text the author can open. The author
 * chooses the words; nothing here decides what the text means, so it works in any language.
 */

const READS_AT_ONCE = 16;
/** Places returned for one file; the rest are only counted. */
const HITS_PER_FILE = 50;
const CONTEXT_CHARS = 70;
const READABLE = /\.(md|txt|ya?ml)$/i;
/** Saves of whole chapters: they repeat the draft, so they are searched only with the older versions. */
const EDITS_DIR = `${AUTHOR_DIR}/edits`;
const OTHER_DIRS = [AGENTS_DIR, COACHING_DIR, KEEP_EXACT_DIR, LISTEN_DIR, PREVIOUS_DIR, PDF_PROFILES_DIR, VIEWPOINTS_DIR, DERIVED_DIR];

const QUOTES: Record<string, string> = { '‘': "'", '’': "'", 'ʼ': "'", '“': '"', '”': '"', '–': '-', '—': '-', '‑': '-' };

/**
 * The text as it is compared: small letters, no accents, plain quotes and dashes, and one space for
 * any run of spaces and line breaks. `at` gives where each of its characters came from.
 */
function fold(text: string): { text: string; at: number[] } {
  let out = '';
  const at: number[] = [];
  let i = 0;
  for (const char of text) {
    const plain = /\s/.test(char) ? ' ' : (QUOTES[char] ?? char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase());
    if (plain !== ' ' || !out.endsWith(' ')) {
      out += plain;
      for (let n = 0; n < plain.length; n++) at.push(i);
    }
    i += char.length;
  }
  at.push(text.length);
  return { text: out, at };
}

/** A text for finding exact words in, ignoring case, accents, quotes, spacing and Markdown emphasis. */
export function plainWords(text: string): string {
  return fold(text.replace(/[*_]/g, '')).text.trim();
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ');

function hitsIn(text: string, words: string): { total: number; hits: SearchHit[] } {
  const folded = fold(text);
  const hits: SearchHit[] = [];
  let total = 0;
  for (let i = folded.text.indexOf(words); i >= 0; i = folded.text.indexOf(words, i + words.length)) {
    total += 1;
    if (hits.length >= HITS_PER_FILE) continue;
    const from = folded.at[i] ?? 0;
    const to = folded.at[i + words.length] ?? text.length;
    const [start, end] = [Math.max(0, from - CONTEXT_CHARS), Math.min(text.length, to + CONTEXT_CHARS)];
    hits.push({
      from,
      before: `${start ? '…' : ''}${oneLine(text.slice(start, from))}`,
      text: text.slice(from, to),
      after: `${oneLine(text.slice(to, end))}${end < text.length ? '…' : ''}`,
    });
  }
  return { total, hits };
}

interface Place {
  path: string;
  group: SearchGroup;
  version: number | null;
}

async function readableIn(store: ProjectStore, dir: string): Promise<string[]> {
  return (await store.exists(dir)) ? (await store.listFiles(dir)).filter((p) => READABLE.test(p)) : [];
}

/** Every file to search, in the order it is shown. The app's working files (runs, traces, snapshots) are left out. */
async function placesOf(store: ProjectStore, older: boolean): Promise<Place[]> {
  const latest = await store.latestVersion();
  const draftOf = async (v: number, group: SearchGroup): Promise<Place[]> => sortPaths(await readableIn(store, joinPath(versionDir(v), VERSION_DRAFT))).map((path) => ({ path, group, version: v }));
  const plain = (paths: string[], group: SearchGroup): Place[] => paths.map((path) => ({ path, group, version: null }));
  // The names start with the time, so the newest comes first.
  const given = (paths: string[]) => paths.sort((a, b) => (b.split('/').pop() ?? '').localeCompare(a.split('/').pop() ?? ''));

  const settings = (await store.exists(ASSISTANT_DIR)) ? (await store.listFiles(ASSISTANT_DIR)).filter((p) => p.split('/').length === 2 && READABLE.test(p)) : [];
  const other = (await Promise.all(OTHER_DIRS.map((d) => readableIn(store, d)))).flat();
  const notes = (await readableIn(store, AUTHOR_DIR)).filter((p) => !p.startsWith(`${EDITS_DIR}/`));
  const places = [...(latest ? await draftOf(latest, 'draft') : []), ...plain(sortPaths(await readableIn(store, SAUCE_DIR)), 'sauce'), ...plain(given(notes), 'notes'), ...plain([...settings, ...sortPaths(other)], 'other')];
  if (!older) return places;
  for (let v = latest - 1; v > 0; v--) places.push(...(await draftOf(v, 'older')));
  places.push(...plain(given(await readableIn(store, EDITS_DIR)), 'older'));
  return places;
}

export async function searchProject(store: ProjectStore, query: string, older: boolean, unsaved: UnsavedTexts = {}): Promise<SearchResults> {
  const words = fold(query.trim()).text;
  if (!words) return { files: [], total: 0 };
  // Searched as the canvas shows it: with the author's unsaved typing, or else the edit that is waiting to merge.
  const waiting = await waitingEdits(store);
  const named = (s: string) => fold(s).text.replace(/[-_]/g, ' ');
  const found = await mapLimit(await placesOf(store, older), READS_AT_ONCE, async ({ path, group, version }): Promise<SearchFile | null> => {
    const file = path.split('/').pop() ?? path;
    const at = stampTime(file);
    const edit = waiting.get(path);
    const text = unsaved[path] ?? ((edit && (await store.readOptional(edit))) || ((await store.readOptional(path)) ?? ''));
    const { total, hits } = hitsIn(text, words);
    // A note's file name is only its first words, which the text already has.
    if (!total && (at || group === 'older' || !named(file).includes(named(query.trim())))) return null;
    return { path, group, name: at ? file.replace(/^[^Z]*Z-/, '').replace(/\.\w+$/, '').replace(/-/g, ' ') : file, at, version, total, hits };
  });
  const files = found.filter((f) => f !== null);
  return { files, total: files.reduce((n, f) => n + f.total, 0) };
}
