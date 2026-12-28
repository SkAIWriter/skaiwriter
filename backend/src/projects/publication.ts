import type { ProjectMeta } from '@skai/shared';
import { joinPath, StorageNotFoundError } from '../storage/types';
import { draftPath, readDraft, sortPaths, type FileMap } from './content';
import { VERSION_DRAFT, versionDir } from './folders';
import type { ProjectStore } from './projectStore';

/**
 * Which draft files are published (spec §10.8). A draft can hold files that are not the book, such
 * as a scratchpad, and everything in the folder used to be printed. The author's choice is kept in
 * the project by file name, so it carries over to every later version. Anything made for readers
 * reads the draft through `readPublished`; the agents still read all of it.
 */

/** Said when the author has excluded every file, so there is no book to make. */
export const NOTHING_PUBLISHED = 'Every file of the draft is excluded from publication. Include at least one, then try again.';

/** The names of a version's draft files the author excluded, in book order. */
export async function excludedFiles(store: ProjectStore, meta: ProjectMeta, version: number): Promise<string[]> {
  if (!version || !meta.notPublished.length) return [];
  const root = joinPath(versionDir(version), VERSION_DRAFT);
  const names = (await store.listFiles(root)).map((p) => p.slice(root.length + 1));
  return sortPaths(names.filter((n) => meta.notPublished.includes(n)));
}

/** The draft as readers get it: without the excluded files, whose names are given. */
export async function readPublished(store: ProjectStore, version?: number): Promise<{ version: number; files: FileMap; excluded: string[] }> {
  const draft = await readDraft(store, version);
  const excluded = await excludedFiles(store, await store.readMeta(), draft.version);
  return { version: draft.version, files: Object.fromEntries(Object.entries(draft.files).filter(([name]) => !excluded.includes(name))), excluded };
}

/** Whether a file is published; null for anything but a file of the latest draft, which is what gets published. */
export async function inPublication(store: ProjectStore, path: string): Promise<boolean | null> {
  const root = draftPath(await store.latestVersion(), '');
  const prefix = root.endsWith('/') ? root : `${root}/`;
  if (!path.startsWith(prefix)) return null;
  return !(await store.readMeta()).notPublished.includes(path.slice(prefix.length));
}

/** The author includes or excludes one file of the latest draft. */
export async function setInPublication(store: ProjectStore, path: string, included: boolean): Promise<void> {
  if ((await inPublication(store, path)) === null || !(await store.exists(path))) throw new StorageNotFoundError('Only a file of the latest draft can be included in publication');
  const name = path.split('/').slice(3).join('/');
  await store.recordAuthorInput('fields', 'publication', `${JSON.stringify({ file: name, includedInPublication: included }, null, 2)}\n`, 'json');
  // Read after the input is saved, and written at once, so another setting saved meanwhile is kept.
  const meta = await store.readMeta();
  const others = meta.notPublished.filter((n) => n !== name);
  await store.writeMeta({ ...meta, notPublished: included ? others : sortPaths([...others, name]) });
}
