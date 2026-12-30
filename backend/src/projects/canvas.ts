import { diffWords } from 'diff';
import { normalizePath } from '../storage/types';
import { addIntents, readPending } from '../changesets/service';
import { differsOnlyInImages, wordCount, type CanvasFile } from '@skai/shared';
import { canvasEditMode, FolderRuleError, type ProjectStore } from './projectStore';
import { SAUCE_DIR } from './folders';
import { inPublication } from './publication';

/** Files with a canvas edit waiting to merge, and where the edited text is. The canvas shows that text, not the saved file. */
export async function waitingEdits(store: ProjectStore): Promise<Map<string, string>> {
  const waiting = (await readPending(store))?.intents.filter((i) => i.source === 'canvas' && i.path && !i.dropped) ?? [];
  // The first for a file wins, as in the canvas.
  return new Map(waiting.reverse().map((i) => [i.path ?? '', i.authorRef]));
}

export async function readCanvasFile(store: ProjectStore, path: string): Promise<CanvasFile> {
  const p = normalizePath(path);
  const content = await store.read(p);
  const ref = (await waitingEdits(store)).get(p);
  const pendingEdit = ref ? await store.readOptional(ref) : null;
  return { path: p, content, editMode: canvasEditMode(p), pendingEdit, inPublication: await inPublication(store, p) };
}

/** Runs of words the author typed, at least this long, count as their own wording. */
const MIN_TYPED_WORDS = 3;

/** The text the author added in an edit: their own words, which the Voice benchmark and the Drafter respect. */
export function typedText(before: string, after: string): string[] {
  return diffWords(before, after)
    .filter((part) => part.added)
    .map((part) => part.value.trim())
    .filter((v) => wordCount(v) >= MIN_TYPED_WORDS);
}

export type CanvasSaveResult = { kind: 'intent'; intentId: string } | { kind: 'saved' };

/**
 * A canvas save. Sauce and draft edits become intents; the file itself stays
 * as it is until the change-set is committed. Agent definitions and standing
 * authorizations are saved directly. Every edit is kept in author/edits/.
 */
export async function saveCanvasFile(store: ProjectStore, path: string, content: string): Promise<CanvasSaveResult> {
  const p = normalizePath(path);
  const mode = canvasEditMode(p);
  if (mode === 'read-only') throw new FolderRuleError(`${p} is read-only in the canvas`);

  const name = p.split('/').pop() ?? 'file';
  const ext = name.includes('.') ? (name.split('.').pop() ?? 'md') : 'md';
  const authorRef = await store.recordAuthorInput('edits', name.replace(/\.[^.]+$/, ''), content, ext);

  if (mode === 'direct') {
    await store.writeAssistant(p, content);
    return { kind: 'saved' };
  }

  const isSauce = p.startsWith(`${SAUCE_DIR}/`);
  const original = await store.read(p);
  const file = p.split('/').slice(isSauce ? 2 : 3).join('/');
  // Placing, moving or removing pictures changes no words, so it needs no writer (spec §10.2).
  const imagesOnly = !isSauce && differsOnlyInImages(original, content);
  const [intent] = await addIntents(store, [
    {
      source: 'canvas',
      summary: imagesOnly ? `Pictures placed or moved: ${file}` : `Direct edit to ${isSauce ? 'sauce' : 'the draft'}: ${file}`,
      detail: imagesOnly
        ? 'The author placed, moved or removed pictures in this file. The words are unchanged.'
        : 'The author edited this file directly in the canvas. Take the edited version as what they want, and ripple its consequences through sauce and the draft.',
      verbatim: isSauce || imagesOnly ? [] : typedText(original, content),
      path: p,
      authorRef,
      imagesOnly,
    },
  ]);
  if (!intent) throw new Error('Canvas edit produced no intent');
  return { kind: 'intent', intentId: intent.id };
}

export async function uploadText(store: ProjectStore, filename: string, content: string, note: string): Promise<string> {
  const ext = /\.(md|txt)$/i.exec(filename)?.[1]?.toLowerCase() ?? 'txt';
  const authorRef = await store.recordAuthorInput('uploads', filename.replace(/\.[^.]+$/, ''), content, ext);
  const [intent] = await addIntents(store, [
    {
      source: 'upload',
      summary: `Integrate uploaded text: ${filename}`,
      detail: note.trim() || 'The author wrote this offline and wants it integrated into the work.',
      verbatim: [],
      authorRef,
    },
  ]);
  if (!intent) throw new Error('Upload produced no intent');
  return intent.id;
}
