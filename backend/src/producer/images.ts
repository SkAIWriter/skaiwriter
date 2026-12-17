import { randomBytes } from 'node:crypto';
import { imagesIn, type ImageChoice, type ImageGenerateRequest, type ImageRecord, type ImageStudio } from '@skai/shared';
import { checkSpendCap } from '../agents/runner';
import { addIntents, readPending } from '../changesets/service';
import { readDraft, sortPaths } from '../projects/content';
import { IMAGE_STYLE_FILE, IMAGES_DIR, VERSION_DRAFT, versionDir } from '../projects/folders';
import { attemptBytes, EXT, ImageError, ImageNotFoundError, listImages, MIME_JPG, readImage, readImageOptional, shownAttempt, writeImage } from '../projects/pictures';
import { currentJob } from '../projects/jobs';
import type { ProjectStore } from '../projects/projectStore';
import { imageModel, imageModels, type ImageModel, type ImageRequest, type ImageResult, type ReferenceImage } from '../providers/image';
import { ProviderNotConfiguredError } from '../providers/llm/types';
import { joinPath } from '../storage/types';
import { loadPrices, priceFor } from '../trace/prices';
import { costSummary, recordImage } from '../trace/tracer';

/**
 * Said to the image model with every prompt that has references, so it treats them as
 * earlier pictures of the same book. Fixed wording, never derived from the story.
 */
const REFERENCES_NOTE =
  'The attached pictures are earlier illustrations from the same book. Keep every character who appears in them looking the same, and match their art style.';

export async function readStyle(store: ProjectStore): Promise<string> {
  return ((await store.readOptional(IMAGE_STYLE_FILE)) ?? '').trim();
}

/** The art style is the author's words: kept in author/ and saved for every later prompt. */
export async function saveStyle(store: ProjectStore, style: string): Promise<string> {
  const text = style.trim();
  await store.recordAuthorInput('images', 'art-style', text);
  await store.writeAssistant(IMAGE_STYLE_FILE, text ? `${text}\n` : '');
  return text;
}

/** About what one picture costs, before it is made; `large` is the model's print size, when it has one. */
export function perImageUsd(model: ImageModel, large = false): number | null {
  const price = priceFor(loadPrices(), model.provider, model.model);
  return (large && model.paintsLarge ? price?.perLargeImage : undefined) ?? price?.perImage ?? null;
}

/**
 * Call an image model and trace the call, paid or failed. Callers check the spend cap first,
 * with their own estimate. A running job's cancel stops the call.
 */
export async function paintPicture(store: ProjectStore, model: ImageModel, req: Omit<ImageRequest, 'signal'>): Promise<ImageResult> {
  const startMs = Date.now();
  const traced = { provider: model.provider, model: model.model, references: req.references.length };
  let result: ImageResult;
  try {
    result = await model.generate({ ...req, signal: currentJob()?.signal });
  } catch (err) {
    await recordImage(store, { ...traced, tokens: { textIn: 0, imageIn: 0, textOut: 0, imageOut: 0 }, startMs, endMs: Date.now(), error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
  await recordImage(store, { ...traced, tokens: result.usage, startMs, endMs: Date.now() });
  return result;
}

export async function imageStudio(store: ProjectStore): Promise<ImageStudio> {
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  const models = imageModels();
  return {
    style: await readStyle(store),
    models: models.map((m) => ({ id: `${m.provider}/${m.model}`, label: m.label, note: m.note, estimateUsd: perImageUsd(m), maxReferences: m.maxReferences })),
    defaultModel: models[0] ? `${models[0].provider}/${models[0].model}` : null,
    images: (await listImages(store)).map((r) => ({ id: r.id, caption: r.caption, chosen: r.chosen, attempts: r.attempts.length })),
    spentUsd: spent.totalUsd,
    capUsd: meta.budget.capUsd,
  };
}

export function newId(caption: string): string {
  const base = caption
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  // Captions in other scripts slug to nothing; the random part keeps every id unique anyway.
  return `${base || 'picture'}-${randomBytes(2).toString('hex')}`;
}

/**
 * Make one picture: a new record (with its caption) or another attempt on an existing one.
 * A picture a merge planned already has its id (`plannedId`), so its record is made under it.
 */
export async function generateImage(store: ProjectStore, req: ImageGenerateRequest, plannedId?: string): Promise<ImageRecord> {
  const model = imageModel(req.model);
  if (!model) throw new ProviderNotConfiguredError(`The image model ${req.model} needs its key, set with the key icon (top right).`);
  const prompt = req.prompt.trim();
  if (!prompt) throw new ImageError('Describe the picture first.');

  await checkSpendCap(store, perImageUsd(model) ?? 0, 'This picture');

  const fresh = (id: (caption: string) => string): ImageRecord => {
    const caption = (req.caption ?? '').trim();
    if (!caption) throw new ImageError('Give the new picture a short caption.');
    return { id: id(caption), caption, createdAt: new Date().toISOString(), attempts: [], chosen: null };
  };
  let record: ImageRecord;
  if (plannedId) record = (await readImageOptional(store, plannedId)) ?? fresh(() => plannedId);
  else if (req.id) record = await readImage(store, req.id);
  else record = fresh(newId);

  const references: ReferenceImage[] = [];
  const sent: string[] = [];
  for (const refId of [...new Set(req.references)].slice(0, model.maxReferences)) {
    const ref = refId === record.id ? record : await readImage(store, refId);
    const shown = shownAttempt(ref);
    if (!shown) continue;
    const { data, mime } = await attemptBytes(store, ref, shown.n);
    references.push({ data, mime });
    sent.push(refId);
  }

  const style = await readStyle(store);
  const fullPrompt = [style ? `Art style for every picture in this book: ${style}` : '', references.length ? REFERENCES_NOTE : '', prompt].filter(Boolean).join('\n\n');
  const authorRef = await store.recordAuthorInput('images', record.caption, `# ${record.caption}\n\n${prompt}\n`);

  const result = await paintPicture(store, model, { prompt: fullPrompt, shape: req.shape, references });

  const n = (record.attempts.at(-1)?.n ?? 0) + 1;
  const file = `a${n}.${EXT[result.mime] ?? 'png'}`;
  await store.writeAssistantBytes(joinPath(IMAGES_DIR, record.id, file), result.data);
  record.attempts.push({
    n,
    prompt,
    style,
    model: `${model.provider}/${model.model}`,
    shape: req.shape,
    references: sent,
    file,
    mime: result.mime === MIME_JPG ? MIME_JPG : result.mime,
    at: new Date().toISOString(),
    authorRef,
    note: result.note,
  });
  // A new picture shows its first attempt until the author chooses.
  record.chosen ??= n;
  await writeImage(store, record);
  return record;
}

/** The latest version's draft files that show this picture, and whether the pending proposal shows it. */
async function placedIn(store: ProjectStore, id: string): Promise<{ paths: string[]; proposed: boolean }> {
  const { version, files } = await readDraft(store);
  const paths = Object.entries(files)
    .filter(([, text]) => imagesIn(text).some((i) => i.id === id))
    .map(([rel]) => joinPath(versionDir(version), VERSION_DRAFT, rel));
  const cs = await readPending(store);
  return { paths: sortPaths(paths), proposed: cs?.proposal?.images.some((i) => i.id === id) ?? false };
}

/**
 * The author picks which attempt to use. A picture already in the draft (or in a
 * proposal) changes only through the change-set, so the choice becomes an intent there.
 */
export async function chooseImage(store: ProjectStore, id: string, attempt: number): Promise<ImageChoice> {
  const record = await readImage(store, id);
  if (!record.attempts.some((a) => a.n === attempt)) throw new ImageNotFoundError(`Picture "${id}" has no attempt ${attempt}`);
  if (record.chosen === attempt) return { record, intentId: null };
  record.chosen = attempt;
  await writeImage(store, record);

  const placed = await placedIn(store, id);
  if (!placed.paths.length && !placed.proposed) return { record, intentId: null };
  const authorRef = await store.recordAuthorInput('images', record.caption, `Use attempt ${attempt} for the picture "${record.caption}" (images/${id}).\n`);
  const [intent] = await addIntents(store, [
    {
      source: 'image',
      summary: `Use picture ${attempt} for “${record.caption}”`,
      detail: 'The author chose a different attempt for a picture already in the draft. Nothing in the text changes.',
      verbatim: [],
      path: placed.paths[0],
      authorRef,
      imagesOnly: true,
    },
  ]);
  return { record, intentId: intent?.id ?? null };
}

