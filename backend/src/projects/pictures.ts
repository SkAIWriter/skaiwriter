import { createHash } from 'node:crypto';
import { IMAGE_ID, ImageRecordSchema, imagesIn, type ImageRecord, type ProposalImage } from '@skai/shared';
import { sortPaths, type FileMap } from './content';
import { IMAGE_RECORD, IMAGES_DIR, VERSION_IMAGES, versionDir } from './folders';
import type { ProjectStore } from './projectStore';
import { joinPath, StorageNotFoundError } from '../storage/types';

/**
 * Picture records and the pictures a version holds (spec §10.2). Making and choosing
 * pictures is in producer/images.ts; this part is what the change-set code needs.
 */
export class ImageError extends Error {}
export class ImageNotFoundError extends Error {}

export const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
const MIME: Record<string, string> = Object.fromEntries(Object.entries(EXT).map(([m, e]) => [e, m]));
export const MIME_JPG = 'image/jpeg';

export function recordPath(id: string): string {
  return joinPath(IMAGES_DIR, id, IMAGE_RECORD);
}

function checkId(id: string): string {
  if (!IMAGE_ID.test(id)) throw new ImageNotFoundError(`No picture "${id}"`);
  return id;
}

export async function readImage(store: ProjectStore, id: string): Promise<ImageRecord> {
  const raw = await store.readOptional(recordPath(checkId(id)));
  if (raw === null) throw new ImageNotFoundError(`No picture "${id}"`);
  return ImageRecordSchema.parse(JSON.parse(raw));
}

export async function readImageOptional(store: ProjectStore, id: string): Promise<ImageRecord | null> {
  return IMAGE_ID.test(id) ? readImage(store, id).catch((err: unknown) => (err instanceof ImageNotFoundError ? null : Promise.reject(err))) : null;
}

export async function writeImage(store: ProjectStore, record: ImageRecord): Promise<void> {
  await store.writeAssistant(recordPath(record.id), `${JSON.stringify(record, null, 2)}\n`);
}

export async function listImages(store: ProjectStore): Promise<ImageRecord[]> {
  const out: ImageRecord[] = [];
  for (const entry of await store.list(IMAGES_DIR)) {
    if (entry.kind !== 'dir') continue;
    const record = await readImageOptional(store, entry.name);
    if (record) out.push(record);
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** The attempt a record shows: the chosen one, or the newest before the author chooses. */
export function shownAttempt(record: ImageRecord) {
  return record.attempts.find((a) => a.n === record.chosen) ?? record.attempts.at(-1) ?? null;
}

export async function attemptBytes(store: ProjectStore, record: ImageRecord, n: number): Promise<{ data: Uint8Array; mime: string; path: string }> {
  const attempt = record.attempts.find((a) => a.n === n);
  if (!attempt) throw new ImageNotFoundError(`Picture "${record.id}" has no attempt ${n}`);
  const path = joinPath(IMAGES_DIR, record.id, attempt.file);
  return { data: await store.readBytes(path), mime: attempt.mime, path };
}

export async function readAttempt(store: ProjectStore, id: string, n: number): Promise<{ data: Uint8Array; mime: string }> {
  return attemptBytes(store, await readImage(store, id), n);
}

/** A version's copy of a picture, or null when that version has none. */
async function versionPicture(store: ProjectStore, version: number, id: string): Promise<{ data: Uint8Array; mime: string; path: string } | null> {
  const dir = joinPath(versionDir(version), VERSION_IMAGES);
  const file = (await store.list(dir)).find((e) => e.kind === 'file' && e.name.replace(/\.[^.]+$/, '') === id);
  if (!file) return null;
  const path = joinPath(dir, file.name);
  return { data: await store.readBytes(path), mime: MIME[file.name.split('.').pop() ?? ''] ?? 'image/png', path };
}

/**
 * The picture to show for an id: a committed version's own copy when one is asked for and
 * it has one, otherwise the picture as it stands now (the chosen attempt).
 */
export async function readPicture(store: ProjectStore, id: string, version?: number): Promise<{ data: Uint8Array; mime: string }> {
  checkId(id);
  if (version) {
    const committed = await versionPicture(store, version, id);
    if (committed) return committed;
  }
  const record = await readImage(store, id);
  const shown = shownAttempt(record);
  if (!shown) throw new ImageNotFoundError(`Picture "${id}" has no attempts yet`);
  return attemptBytes(store, record, shown.n);
}

/** Every picture a version's draft shows, read for the PDF. Missing ones are left out. */
export async function versionPictures(store: ProjectStore, version: number, draft: FileMap): Promise<Map<string, { data: Uint8Array; mime: string }>> {
  const out = new Map<string, { data: Uint8Array; mime: string }>();
  for (const text of Object.values(draft)) {
    for (const { id } of imagesIn(text)) {
      if (out.has(id)) continue;
      const picture = await versionPicture(store, version, id);
      if (picture) out.set(id, picture);
    }
  }
  return out;
}

function sha(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * The pictures a proposal puts in its version: every one the proposed draft shows, at the
 * attempt chosen now. Pictures with no record or no attempt are returned as missing.
 */
export async function proposalImages(store: ProjectStore, draft: FileMap, baseVersion: number): Promise<{ images: ProposalImage[]; missing: { id: string; caption: string }[] }> {
  const images: ProposalImage[] = [];
  const missing: { id: string; caption: string }[] = [];
  const seen = new Set<string>();
  for (const rel of sortPaths(Object.keys(draft))) {
    for (const placed of imagesIn(draft[rel] ?? '')) {
      if (seen.has(placed.id)) continue;
      seen.add(placed.id);
      const record = await readImageOptional(store, placed.id);
      const shown = record && shownAttempt(record);
      if (!record || !shown) {
        missing.push(placed);
        continue;
      }
      const picture = await attemptBytes(store, record, shown.n);
      const before = baseVersion ? await versionPicture(store, baseVersion, placed.id) : null;
      images.push({ id: placed.id, caption: record.caption, attempt: shown.n, source: picture.path, changed: !before || sha(before.data) !== sha(picture.data) });
    }
  }
  return { images, missing };
}

/** The pictures a version shows, as files for its images/ folder (written with the version, all at once). */
export async function versionImageFiles(store: ProjectStore, images: ProposalImage[]): Promise<Record<string, Uint8Array>> {
  const files: Record<string, Uint8Array> = {};
  for (const image of images) {
    let data: Uint8Array;
    try {
      data = await store.readBytes(image.source);
    } catch (err) {
      if (err instanceof StorageNotFoundError) continue;
      throw err;
    }
    const ext = image.source.split('.').pop() ?? 'png';
    files[joinPath(VERSION_IMAGES, `${image.id}.${ext}`)] = data;
  }
  return files;
}
