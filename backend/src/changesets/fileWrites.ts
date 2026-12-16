import { z } from 'zod';
import type { FileMap } from '../projects/content';

/**
 * How a writer changes a file: exact-passage edits for a change to part of it, or the whole
 * file for a new one or a rewrite. Returning whole files made output grow with the book: a
 * Project N rework (2026-12-04) asked for ten small fixes and was cut off at 64K output tokens,
 * twice, rewriting whole sauce files. Find-and-replace is the format strong models edit best
 * with (Aider's edit benchmarks; Diff-XYZ, 2025), and Claude is trained on it (the text editor
 * tool's str_replace). Matching is exact text, never a reading of the words, so it works in
 * any language.
 */

export const EditOut = z.object({
  find: z.string().describe('A passage copied exactly, character for character, from the file as it stands now. Long enough to occur only once in the file.'),
  replace: z.string().describe('What the passage becomes. Empty to delete the passage.'),
});

/** The fields of one file write; each schema adds its path and any fields of its own. */
export const FILE_WRITE_FIELDS = {
  edits: z.array(EditOut).describe('For a change to part of an existing file: each change as an exact passage and its replacement, applied in order. Empty when you give content.'),
  content: z.string().describe('Only for a new file, or when you rewrite most of a file: the whole new file. Empty when you give edits.'),
  remove: z.boolean().describe('True to delete the file; then give no edits and no content.'),
};

export interface FileWrite {
  path: string;
  edits: { find: string; replace: string }[];
  content: string;
  remove: boolean;
}

/** How to write files, for every brief that asks for file writes. */
export const WRITE_RULE =
  'How to return a file you change: when you change parts of an existing file, give edits, each an exact passage copied from the file as it stands now and its replacement, and leave content empty. Give the whole file as content only for a new file, or when you rewrite most of it. Never return a file you do not change, and never repeat unchanged text. This replaces any older instruction to return files in full.';

export interface EditFailure {
  path: string;
  /** 1-based, in the order the writer gave its edits. */
  edit: number;
  find: string;
  reason: string;
}

function occurrences(text: string, find: string): number {
  let n = 0;
  for (let i = text.indexOf(find); i >= 0; i = text.indexOf(find, i + find.length)) n += 1;
  return n;
}

/**
 * Apply one write to a file's current text. `text` is the new text, null to delete the file,
 * or undefined when nothing changed. An edit that doesn't match exactly once is skipped and
 * reported; the others still apply.
 */
export function applyWrite(current: string | undefined, write: FileWrite): { text: string | null | undefined; failures: EditFailure[] } {
  if (write.remove) return { text: current === undefined ? undefined : null, failures: [] };
  if (!write.edits.length) return { text: write.content && write.content !== current ? write.content : undefined, failures: [] };
  const failures: EditFailure[] = [];
  const fail = (edit: number, find: string, reason: string) => failures.push({ path: write.path, edit, find, reason });
  if (current === undefined) {
    write.edits.forEach((e, i) => fail(i + 1, e.find, 'the file does not exist yet, so give its whole content instead'));
    return { text: undefined, failures };
  }
  let text = current;
  write.edits.forEach((e, i) => {
    if (!e.find) return fail(i + 1, e.find, 'the passage is empty');
    const n = occurrences(text, e.find);
    if (n === 0) return fail(i + 1, e.find, 'the passage is not in the file as it stands now');
    if (n > 1) return fail(i + 1, e.find, `the passage occurs ${n} times; include more of the text around it so it occurs once`);
    text = text.replace(e.find, () => e.replace);
  });
  return { text: text === current ? undefined : text, failures };
}

/**
 * Apply writes to a set of files. When edits fail, `retry` is asked once for corrected writes
 * (given the failures and the files as they stand now); what still fails is returned so the
 * run can report it. Returns the paths that changed, with the writes that changed them.
 */
export async function applyWrites<W extends FileWrite>(
  files: FileMap,
  writes: W[],
  retry?: (failures: EditFailure[], current: FileMap) => Promise<W[]>,
): Promise<{ changed: Map<string, W[]>; failures: EditFailure[] }> {
  const changed = new Map<string, W[]>();
  const apply = (batch: W[]) => {
    const failures: EditFailure[] = [];
    for (const w of batch) {
      const result = applyWrite(files[w.path], w);
      failures.push(...result.failures);
      if (result.text === undefined) continue;
      if (result.text === null) delete files[w.path];
      else files[w.path] = result.text;
      changed.set(w.path, [...(changed.get(w.path) ?? []), w]);
    }
    return failures;
  };
  let failures = apply(writes);
  if (failures.length && retry) {
    const paths = [...new Set(failures.map((f) => f.path))];
    const current = Object.fromEntries(paths.filter((p) => p in files).map((p) => [p, files[p] ?? '']));
    failures = apply(await retry(failures, current));
  }
  return { changed, failures };
}

/** The failed edits, for the writer's second try. */
export function renderFailures(failures: EditFailure[]): string {
  return failures.map((f) => `- ${f.path}, edit ${f.edit}: ${f.reason}. The passage you gave:\n\n\`\`\`\n${f.find}\n\`\`\``).join('\n');
}
