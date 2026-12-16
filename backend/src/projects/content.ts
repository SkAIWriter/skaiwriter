import { joinPath } from '../storage/types';
import { AUTHORIZATIONS_FILE, SAUCE_DIR, VERSION_DRAFT, versionDir } from './folders';
import type { ProjectStore } from './projectStore';

/** Files keyed by a path relative to their root folder. */
export type FileMap = Record<string, string>;

export async function readFolder(store: ProjectStore, root: string): Promise<FileMap> {
  const files: FileMap = {};
  for (const path of await store.listFiles(root)) {
    files[path.slice(root.length + 1)] = await store.read(path);
  }
  return files;
}

/** Live sauce: assistant/sauce/, keyed relative to it. */
export function readSauce(store: ProjectStore): Promise<FileMap> {
  return readFolder(store, SAUCE_DIR);
}

/** The draft of the latest version, keyed relative to its draft/ folder. */
export async function readDraft(store: ProjectStore, version?: number): Promise<{ version: number; files: FileMap }> {
  const v = version ?? (await store.latestVersion());
  if (v === 0) return { version: 0, files: {} };
  return { version: v, files: await readFolder(store, joinPath(versionDir(v), VERSION_DRAFT)) };
}

export function draftPath(version: number, rel: string): string {
  return joinPath(versionDir(version), VERSION_DRAFT, rel);
}

export function saucePath(rel: string): string {
  return joinPath(SAUCE_DIR, rel);
}

/** A new project's authorizations file: an explanation, then one rule per line. */
export const AUTHORIZATIONS_TEMPLATE = `# Standing authorizations

What the Producer may decide on its own during a merge run, without asking.
Everything it decides is still only a proposal: you review and approve every
change-set before it is committed.

Write one rule per line. The Producer adds rules here only when you tell it to.

`;

export async function readAuthorizations(store: ProjectStore): Promise<string> {
  return (await store.readOptional(AUTHORIZATIONS_FILE)) ?? '';
}

/** The rules alone, without the file's heading and explanation, one per entry. */
export function authorizationRules(text: string): string[] {
  const boilerplate = new Set(AUTHORIZATIONS_TEMPLATE.split('\n').map((l) => l.trim()));
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !boilerplate.has(l))
    .map((l) => l.replace(/^[-*]\s+/, ''));
}

/** Render a set of files as a Markdown block for an agent brief. */
export function renderFiles(title: string, files: FileMap): string {
  const names = Object.keys(files).sort();
  if (!names.length) return `## ${title}\n\n(none yet)`;
  return `## ${title}\n\n${names.map((n) => `### ${n}\n\n${files[n]}`).join('\n\n')}`;
}

/** Natural sort, so chapter-2.md comes before chapter-10.md. */
export function sortPaths(paths: string[]): string[] {
  return [...paths].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}
