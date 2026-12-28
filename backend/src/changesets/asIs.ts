import type { Intent } from '@skai/shared';
import { SAUCE_DIR, VERSION_DRAFT, versionDir } from '../projects/folders';
import type { ProjectStore } from '../projects/projectStore';
import { readProvenance } from './provenance';

/**
 * The intents an as-is merge can save (spec §10.4): the author's own edits of files, and picture
 * changes. A chat request or an upload needs an agent to act on it. So does an edit made before
 * the latest version was saved: it is a whole file, and saving it would undo what changed since.
 */
export async function asIsIntents(store: ProjectStore, intents: Intent[]): Promise<Intent[]> {
  const latest = await store.latestVersion();
  const draft = `${versionDir(latest)}/${VERSION_DRAFT}/`;
  const isSauce = (i: Intent) => i.source === 'canvas' && !!i.path?.startsWith(`${SAUCE_DIR}/`);
  // Sauce has no version in its path, but changes only when a version is saved, so the time tells.
  const saved = intents.some(isSauce) ? await sauceSavedAt(store, latest) : '';
  return intents.filter((i) => {
    if (isSauce(i)) return saved !== null && i.createdAt > saved;
    if (i.source === 'canvas') return !!i.path?.startsWith(draft);
    return i.imagesOnly;
  });
}

/** When sauce last could change: the latest version that did more than rename files. Null when it isn't recorded. */
async function sauceSavedAt(store: ProjectStore, latest: number): Promise<string | null> {
  for (let v = latest; v > 0; v--) {
    const record = await readProvenance(store, v);
    if (!record?.renames.length) return record?.committedAt ?? null;
  }
  return '';
}

/** The author's edits of sauce files, as the whole new text of each; the last edit of a file wins. */
export async function authorSauceEdits(store: ProjectStore, intents: Intent[]): Promise<Map<string, { text: string; intentIds: string[] }>> {
  const prefix = `${SAUCE_DIR}/`;
  const edits = new Map<string, { text: string; intentIds: string[] }>();
  for (const i of intents) {
    if (i.source !== 'canvas' || !i.path?.startsWith(prefix)) continue;
    const rel = i.path.slice(prefix.length);
    edits.set(rel, { text: await store.read(i.authorRef), intentIds: [...(edits.get(rel)?.intentIds ?? []), i.id] });
  }
  return edits;
}
