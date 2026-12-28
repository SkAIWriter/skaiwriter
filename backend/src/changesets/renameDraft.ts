import { randomUUID } from 'node:crypto';
import { renamed, renameProblem, type ChangeSet, type FileRename, type Intent, type RenameDraftRequest } from '@skai/shared';
import { renameInLayouts } from '../build/profiles';
import { draftPath, readDraft, sortPaths } from '../projects/content';
import { VERSION_IMAGES, versionDir } from '../projects/folders';
import type { ProjectStore } from '../projects/projectStore';
import { joinPath } from '../storage/types';
import { addIntents, ChangeSetError, DRAFT_PREFIX, readPending, saveVersion, withPending, writePending } from './service';

/**
 * Rename files of the latest draft (spec §10.9). File names set the order of the book, so this is
 * also how chapters are reordered. No agent runs: the same text is saved as the next version under
 * the new names, and what the project keeps by file name follows. All the renames are made at
 * once, so two chapters can swap names.
 */
export async function renameDraftFiles(store: ProjectStore, req: RenameDraftRequest): Promise<number> {
  return withPending(store, async () => {
    const pending = await readPending(store);
    if (pending?.merge) throw new ChangeSetError('A merge is in progress and works with the names as they are. Finish or abandon it, then rename.');
    const { version, files: draft } = await readDraft(store);
    if (version !== req.version) throw new ChangeSetError('A newer version was saved since you opened this. Close it and open it again.');
    const files = req.files.filter((f) => f.from !== f.to);
    const names = Object.keys(draft);
    const problem = renameProblem(names, files);
    if (problem) throw new ChangeSetError(problem);

    const list = files.map((f) => `- ${f.from} → ${f.to}`).join('\n');
    const authorRef = await store.recordAuthorInput('fields', 'rename-files', `Files of the draft renamed:\n\n${list}\n`);
    const at = new Date().toISOString();
    const next = version + 1;
    const cs: ChangeSet = { id: randomUUID(), createdAt: at, updatedAt: at, baseVersion: version, intents: [], comments: [], rejected: [], notice: '', renames: { authorRef, files } };
    // The pictures are the version's own, not whichever attempt is chosen now: nothing but names changes.
    await saveVersion(store, cs, Object.fromEntries(Object.entries(draft).map(([name, text]) => [renamed(name, files), text])), await picturesOf(store, version));

    const meta = await store.readMeta();
    await store.writeMeta({ ...meta, notPublished: sortPaths(renameInList(meta.notPublished, names, files)) });
    await renameInLayouts(store, (list) => renameInList(list, names, files));
    if (pending) {
      pending.baseVersion = next;
      pending.intents = pending.intents.map((i) => followed(i, version, files));
      await writePending(store, pending);
    }
    if (req.updateSauce) {
      await addIntents(store, [
        {
          source: 'chat',
          summary: `Update sauce for ${files.length} renamed draft file${files.length === 1 ? '' : 's'}`,
          detail: `The author renamed draft files, which can change the order of the book. In ${versionDir(next)} these names changed, all at once:\n\n${list}\n\nBring sauce up to date with the new names, numbers and order wherever it refers to these files or chapters. Several can trade places, so work from each chapter's old number to its new one, and never change a reference twice. Do not change the story or the draft: the author looks after the chapters' headings and text. If the new order contradicts the timeline or the plot, report it as a finding. Requests the author made before this one use the old names. If there are several requests like this one, apply them in version order.`,
          verbatim: [],
          authorRef,
        },
      ]);
    }
    return next;
  });
}

/** A list kept by file name, after the renames. A leftover name of a file long gone must not catch a file that now takes that name. */
function renameInList(list: string[], names: string[], files: FileRename[]): string[] {
  const taken = new Set(files.map((f) => f.to));
  return [...new Set(list.filter((n) => names.includes(n) || !taken.has(n)).map((n) => (names.includes(n) ? renamed(n, files) : n)))];
}

/** A waiting intent about a file of the renamed draft, now about the same file in the new version. */
function followed(intent: Intent, version: number, files: FileRename[]): Intent {
  const out = { ...intent };
  const root = `${draftPath(version, '')}/`;
  if (intent.path?.startsWith(root)) {
    const from = intent.path.slice(root.length);
    out.path = draftPath(version + 1, renamed(from, files));
    // A canvas edit is named by its file: "Direct edit to the draft: chapter-05.md".
    if (intent.source === 'canvas' && intent.summary.endsWith(`: ${from}`)) out.summary = `${intent.summary.slice(0, -from.length)}${renamed(from, files)}`;
  }
  // A spoken note's passage is the same one: the text did not change.
  if (intent.anchor?.version === version && intent.anchor.path.startsWith(DRAFT_PREFIX)) {
    out.anchor = { ...intent.anchor, version: version + 1, path: `${DRAFT_PREFIX}${renamed(intent.anchor.path.slice(DRAFT_PREFIX.length), files)}` };
  }
  return out;
}

async function picturesOf(store: ProjectStore, version: number): Promise<Record<string, Uint8Array>> {
  const root = joinPath(versionDir(version), VERSION_IMAGES);
  if (!(await store.exists(root))) return {};
  return Object.fromEntries(await Promise.all((await store.listFiles(root)).map(async (p) => [joinPath(VERSION_IMAGES, p.slice(root.length + 1)), await store.readBytes(p)] as const)));
}
