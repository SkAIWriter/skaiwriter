import type { Finding } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { readFolder, renderFiles, sortPaths, type FileMap } from '../projects/content';
import { BOOKS_FILE, PREVIOUS_DIR, PREVIOUS_ENDING, PREVIOUS_IDEAS, PREVIOUS_LEFT_OUT, PREVIOUS_RULES } from '../projects/folders';
import { scanFacts } from '../sauce/provenance';
import { joinPath } from '../storage/types';
import { z } from 'zod';
import { chapterSummaries, renderDraftIndex, summariesWritten } from './summaries';
import { ChangeSetError } from './service';

/*
 * The book a sequel follows (spec §10.13). The sequel holds its own copy, under
 * assistant/previous/. Agents read it and nothing writes to it after the project is made: they
 * write only sauce and draft, through change-sets.
 */

const BooksSchema = z.object({
  books: z.array(z.object({ folder: z.string(), title: z.string() })),
  /** Unpublished files that came along as the author's notes: where each is kept in author/. */
  notes: z.array(z.object({ name: z.string(), ref: z.string() })),
});
export type Books = z.infer<typeof BooksSchema>;

export async function previousBooks(store: ProjectStore): Promise<Books> {
  const raw = await store.readOptional(BOOKS_FILE);
  return raw === null ? { books: [], notes: [] } : BooksSchema.parse(JSON.parse(raw));
}

/** How agents name an earlier chapter: previous/book-1/chapter-01.md. No draft file may start this way. */
const PREFIX = 'previous/';
export const isPreviousChapter = (path: string) => path.startsWith(PREFIX);

/** Every chapter of every earlier book, first book first. */
export async function previousChapters(store: ProjectStore): Promise<FileMap> {
  const out: FileMap = {};
  for (const b of (await previousBooks(store)).books) {
    const files = await readFolder(store, joinPath(PREVIOUS_DIR, b.folder));
    for (const name of sortPaths(Object.keys(files))) out[`${PREFIX}${b.folder}/${name}`] = files[name] ?? '';
  }
  return out;
}

/** The chapters in full, for work that judges against the book itself. */
export async function previousBookInFull(store: ProjectStore): Promise<string> {
  const { books } = await previousBooks(store);
  const chapters = await previousChapters(store);
  return books
    .map((b) => renderFiles(`The previous book: ${b.title}`, Object.fromEntries(Object.entries(chapters).filter(([p]) => p.startsWith(`${PREFIX}${b.folder}/`)))))
    .join('\n\n');
}

const RULE = [
  'This work is a sequel. The previous book is finished and cannot change.',
  '- What it says is settled. Facts tagged `previous` in sauce come from it: never change or remove one; add new facts beside them.',
  '- Start from its ending, below. Anything after it is new, and the author steers it.',
  '- If the author asks for something the previous book contradicts, raise a question that names the passage; do not settle it silently. If text one of us wrote contradicts it, the new text is wrong.',
  '- Do not retell it. A reader has read it, and a new reader needs only what the scene needs.',
].join('\n');

/** What every merge and chat turn is told about the previous book; empty when the project is not a sequel. The same bytes every time, for the prompt cache. */
export async function previousMaterial(store: ProjectStore, run: { traceId: string; runPath?: string }): Promise<string> {
  const chapters = await previousChapters(store);
  return render(store, chapters, await chapterSummaries(store, chapters, run));
}

/** The same for an estimate, with the summaries there are: it asks no model. */
export async function previousMaterialNow(store: ProjectStore): Promise<string> {
  const chapters = await previousChapters(store);
  return render(store, chapters, await summariesWritten(store, chapters));
}

async function render(store: ProjectStore, chapters: FileMap, summaries: FileMap): Promise<string> {
  if (!Object.keys(chapters).length) return '';
  const { books } = await previousBooks(store);
  const ending = (await store.readOptional(PREVIOUS_ENDING)) ?? '';
  const rules = (await store.readOptional(PREVIOUS_RULES)) ?? '';
  return [
    `## The previous book${books.length > 1 ? 's' : ''}: ${books.map((b) => b.title).join(', then ')}\n\n${RULE}`,
    ending && `## Where it ends (approved by the author)\n\n${ending.trim()}`,
    rules && `## The author's instructions about carrying it over\n\nThey hold for everything you write.\n\n${rules.trim()}`,
    renderDraftIndex('The previous book, chapter by chapter', chapters, summaries),
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Papers the Producer can open while the author steers: ideas that were never used, what was left out, and the author's notes. */
export async function previousPapers(store: ProjectStore): Promise<FileMap> {
  const out: FileMap = {};
  for (const path of [PREVIOUS_IDEAS, PREVIOUS_LEFT_OUT, ...(await previousBooks(store)).notes.map((n) => n.ref)]) {
    const text = await store.readOptional(path);
    if (text?.trim()) out[path] = text;
  }
  return out;
}

/** A sequel's chat and merges wait until its setup is finished. */
export async function requireSetUp(store: ProjectStore): Promise<void> {
  if ((await store.readMeta()).sequel?.settingUp) throw new ChangeSetError('Finish setting up the sequel first: it is on the project’s home page.');
}

const BACK_HEADING = '## From the previous book';

/**
 * Put back `previous` facts a write dropped or reworded. `authorSauce` is the author's own edited
 * text of a sauce file: a fact they took out themselves stays out. Changes `after` in place.
 */
export function keepPreviousFacts(before: FileMap, after: FileMap, authorSauce: FileMap): Finding[] {
  const lines = (files: FileMap) => Object.entries(files).flatMap(([file, text]) => scanFacts(file, text).filter((f) => f.provenance?.status === 'previous'));
  const now = new Set(lines(after).map((f) => f.text));
  const gone = lines(before).filter((f) => !now.has(f.text) && (authorSauce[f.file] === undefined || authorSauce[f.file]?.includes(f.text)));
  const findings: Finding[] = [];
  for (const file of new Set(gone.map((f) => f.file))) {
    const back = gone.filter((f) => f.file === file);
    const text = (after[file] ?? '').trimEnd();
    after[file] = `${text}${text ? '\n\n' : ''}${text.includes(BACK_HEADING) ? '' : `${BACK_HEADING}\n\n`}${back.map((f) => `- ${f.text}`).join('\n')}\n`;
    findings.push({
      agent: 'continuity',
      severity: 'info',
      text: `A change to sauce ${file} dropped or reworded ${back.length === 1 ? 'a fact' : `${back.length} facts`} from the previous book. SkAIWriter put ${back.length === 1 ? 'it' : 'them'} back. To remove one, edit the file yourself.`,
      resolved: true,
      escalated: false,
    });
  }
  return findings;
}
