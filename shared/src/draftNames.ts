import { z } from 'zod';

/** One draft file's new name. Names are within the draft folder. */
export const FileRenameSchema = z.object({ from: z.string().min(1), to: z.string().min(1) });
export type FileRename = z.infer<typeof FileRenameSchema>;

export const RenameDraftRequestSchema = z.object({
  /** The version the author was looking at; a newer one has other files. */
  version: z.number().int().positive(),
  /** Only the files whose names change. */
  files: z.array(FileRenameSchema),
  /** Leave a request for the next full merge to bring sauce's chapter numbers and names up to date. */
  updateSauce: z.boolean(),
});
export type RenameDraftRequest = z.infer<typeof RenameDraftRequestSchema>;

/** Natural sort, so chapter-2.md comes before chapter-10.md. It is the order of the book. */
export function sortPaths(paths: string[]): string[] {
  return [...paths].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

/** A name's folder, its own part, and its ending: "part-1/", "chapter-05", ".md". Only the middle can change. */
export function nameParts(name: string): { folder: string; stem: string; ending: string } {
  const slash = name.lastIndexOf('/') + 1;
  const file = name.slice(slash);
  const dot = file.lastIndexOf('.');
  const cut = dot > 0 ? dot : file.length;
  return { folder: name.slice(0, slash), stem: file.slice(0, cut), ending: file.slice(cut) };
}

/** Characters some computer won't have in a file name; a project can be opened on another one from GitHub. */
const NOT_IN_A_NAME = /[/\\:*?"<>|\p{Cc}]/u;
const MAX_NAME = 120;
/** Mac and Windows folders treat Chapter.md and chapter.md as one file. */
const sameName = (name: string) => name.normalize('NFC').toLowerCase();

export function renamed(name: string, files: FileRename[]): string {
  return files.find((f) => f.from === name)?.to ?? name;
}

/** Why these renames can't be made, for the author to read; null when they can. */
export function renameProblem(current: string[], files: FileRename[]): string | null {
  if (!files.length) return 'No names have changed.';
  if (new Set(files.map((f) => f.from)).size !== files.length) return 'A file was given two new names.';
  for (const { from, to } of files) {
    if (!current.includes(from)) return `There is no ${from} in this draft.`;
    const was = nameParts(from);
    if (!to.startsWith(was.folder) || !to.endsWith(was.ending)) return `${from} must stay in its folder and keep its ending, ${was.ending}.`;
    const stem = to.slice(was.folder.length, to.length - was.ending.length);
    if (!stem.trim()) return `${from} needs a name.`;
    if (stem !== stem.trim() || stem.startsWith('.') || stem.endsWith('.')) return `“${stem}” can't start or end with a space or a full stop.`;
    if (NOT_IN_A_NAME.test(stem)) return `“${stem}” has a character that can't be in a file name: / \\ : * ? " < > |`;
    if (stem.length > MAX_NAME) return `“${stem.slice(0, 30)}…” is too long for a file name.`;
  }
  const seen = new Map<string, string>();
  for (const name of current.map((n) => renamed(n, files))) {
    if (seen.has(sameName(name))) return `Two files would be named ${name}.`;
    seen.set(sameName(name), name);
  }
  return null;
}
