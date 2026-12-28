import { createHash } from 'node:crypto';
import { versionName, withoutImages, type BackgroundJob, type SpeechEstimate, type SpeechVoices } from '@skai/shared';
import { latestJob, runningJob, startJob } from '../projects/jobs';
import { createLogger } from '../logger';
import { sortPaths } from '../projects/content';
import { excludedFiles, NOTHING_PUBLISHED, readPublished } from '../projects/publication';
import type { ProjectStore } from '../projects/projectStore';
import { AUDIO_DIR } from '../projects/folders';
import { ttsProvider, type PronunciationHint, type TtsProvider } from '../providers/tts';
import { mp3Silence } from '../providers/tts/mp3';
import { mapLimit } from '../concurrency';
import { readPronunciation } from '../projects/pronunciation';
import { ProviderNotConfiguredError } from '../providers/llm/types';
import { costSummary, recordSpeech } from '../trace/tracer';
import { checkSpendCap } from '../agents/runner';
import { StorageNotFoundError } from '../storage/types';
import { loadPrices, priceFor } from '../trace/prices';

/** Default chunk size; each provider sets its own limit. Long text goes in paragraph-aligned chunks. */
const CHUNK_CHARS = 4000;
/** Chunks spoken at once: faster for a long text, within what speech services allow. */
const PARALLEL_CHUNKS = 4;
/** Each chunk of a long text, cached on its own. */
const PARTS_DIR = `${AUDIO_DIR}/parts`;
const log = createLogger('Speech');

function requireTts(): TtsProvider {
  const provider = ttsProvider();
  if (!provider) throw new ProviderNotConfiguredError('Read-aloud needs an OpenAI or ElevenLabs key, set with the key icon (top right).');
  return provider;
}

/** Read-aloud reads prose, not Markdown markup. */
export function speakableText(markdown: string): string {
  // Pictures are not read aloud.
  return withoutImages(markdown)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]+/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function chunkText(text: string, max = CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const para of text.split(/\n\n+/)) {
    const pieces = para.length > max ? para.match(new RegExp(`[^]{1,${max}}(?=\\s|$)`, 'g')) ?? [para] : [para];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 2 > max) {
        chunks.push(current);
        current = '';
      }
      current = current ? `${current}\n\n${piece}` : piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

/** The hints a service can use; only those change its audio, so only those are in the cache key. */
async function usableHints(store: ProjectStore, provider: TtsProvider): Promise<PronunciationHint[]> {
  if (provider.pronunciation === 'none') return [];
  const hints = await readPronunciation(store);
  return provider.pronunciation === 'cases' ? hints.filter((h) => h.term && h.sayAs) : hints;
}

/** Audio depends on the voice, the model, the author's pronunciation notes and the text. */
function audioKey(voice: string, model: string, hints: PronunciationHint[], text: string): string {
  return createHash('sha256').update(`${voice}\0${model}\0${JSON.stringify(hints)}\0${text}`).digest('hex').slice(0, 24);
}

/** A readable file name for the tree, e.g. "chapter-01-marin-b3058b6f2b87a7d5be67e1b7.mp3". */
function slug(name: string): string {
  return name.replace(/\.(md|txt)$/, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

/**
 * Audio is cached by a hash of voice, model and text. The name in front only helps the
 * author find it, so the cache matches on the hash whatever the file was called.
 */
async function findCached(store: ProjectStore, key: string): Promise<string | null> {
  if (!(await store.exists(AUDIO_DIR))) return null;
  return (await store.listFiles(AUDIO_DIR)).find((f) => !f.startsWith(`${PARTS_DIR}/`) && f.endsWith(`${key}.mp3`)) ?? null;
}

/** A pause this long goes between sections (the chapters of a book). */
export const SECTION_PAUSE_SECONDS = 3;

/** One text, or several sections read in order with a pause between them. */
export type SpeechText = string | string[];

function sectionsOf(raw: SpeechText): string[] {
  return (Array.isArray(raw) ? raw : [raw]).map(speakableText).filter(Boolean);
}

/** The key covers the section breaks too, since they are part of the audio. One section keys as plain text. */
function sectionsKey(voice: string, model: string, hints: PronunciationHint[], sections: string[]): string {
  return audioKey(voice, model, hints, sections.length > 1 ? `${SECTION_PAUSE_SECONDS}\0${sections.join('\0\0')}` : (sections[0] ?? ''));
}

export async function estimateSpeech(store: ProjectStore, raw: SpeechText, voice?: string): Promise<SpeechEstimate> {
  const provider = requireTts();
  const sections = sectionsOf(raw);
  const characters = sections.reduce((n, t) => n + t.length, 0);
  const price = priceFor(loadPrices(), provider.id, provider.model);
  const usd = price?.perThousandChars !== undefined ? (characters / 1000) * price.perThousandChars : null;
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  const hints = await usableHints(store, provider);
  const all = (await readPronunciation(store)).length;
  return {
    provider: provider.label,
    characters,
    usd,
    pronunciationUsed: hints.length,
    pronunciationIgnored: all - hints.length,
    cached: (await findCached(store, sectionsKey(voice ?? provider.voice, provider.model, hints, sections))) !== null,
    exceedsCap: spent.totalUsd + (usd ?? 0) > meta.budget.capUsd,
  };
}

export interface SpeakOptions {
  voice?: string;
  /** Names the saved file, e.g. the chapter's file name. */
  name?: string;
  onProgress?: (done: number, total: number) => void;
  /** Stops before the next chunk; chunks already made stay cached. */
  signal?: AbortSignal;
}

/** How many requests a text takes; a job shows progress against it. */
export function chunkCount(raw: SpeechText, provider: TtsProvider): number {
  return sectionsOf(raw).reduce((n, t) => n + chunkText(t, provider.maxChars).length, 0);
}

function join(parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    joined.set(p, offset);
    offset += p.length;
  }
  return joined;
}

/**
 * Speak text the author chose to hear. Never called without the author's click (spec §10).
 * Long text goes in chunks, several at a time; each chunk is cached on its own, so a
 * failure partway through never pays twice for the same text. Sections are chunked on
 * their own and joined with a pause, so no chunk runs across a chapter break.
 */
export async function speak(store: ProjectStore, raw: SpeechText, opts: SpeakOptions = {}): Promise<{ audio: Uint8Array; path: string }> {
  const provider = requireTts();
  const sections = sectionsOf(raw);
  const chosen = opts.voice ?? provider.voice;
  const hints = await usableHints(store, provider);
  const key = sectionsKey(chosen, provider.model, hints, sections);
  const cached = await findCached(store, key);
  if (cached) return { audio: await store.readBytes(cached), path: cached };
  const label = opts.name ? slug(opts.name) : '';
  const path = `${AUDIO_DIR}/${label ? `${label}-` : ''}${slug(chosen)}-${key}.mp3`;

  const chunks = sections.flatMap((text, section) => chunkText(text, provider.maxChars).map((chunk) => ({ section, chunk })));
  const partPath = (chunk: string) => `${PARTS_DIR}/${audioKey(chosen, provider.model, hints, chunk)}.mp3`;
  // The spend cap holds for speech too: what isn't cached yet must fit under it, and each chunk
  // checks again, since chunks run in parallel (review fault 7: the cap was used for the estimate only).
  let todoChars = 0;
  for (const c of chunks) if (chunks.length === 1 || !(await store.exists(partPath(c.chunk)))) todoChars += c.chunk.length;
  const perThousand = priceFor(loadPrices(), provider.id, provider.model)?.perThousandChars ?? 0;
  await checkSpendCap(store, (todoChars / 1000) * perThousand, 'Reading this aloud');
  const speakChunk = async (chunk: string): Promise<Uint8Array> => {
    if (chunks.length > 1 && (await store.exists(partPath(chunk)))) return store.readBytes(partPath(chunk));
    opts.signal?.throwIfAborted();
    await checkSpendCap(store);
    const startMs = Date.now();
    const audio = await provider.synthesize(chunk, chosen, hints);
    await recordSpeech(store, { provider: provider.id, model: provider.model, voice: chosen, characters: chunk.length, startMs, endMs: Date.now() });
    if (chunks.length > 1) await store.writeAssistantBytes(partPath(chunk), audio);
    return audio;
  };
  let done = 0;
  const parts = await mapLimit(chunks, PARALLEL_CHUNKS, async (c) => {
    const audio = await speakChunk(c.chunk);
    opts.onProgress?.(++done, chunks.length);
    return audio;
  });

  // A pause between sections, in the speech's own format.
  const silence = sections.length > 1 && parts[0] ? mp3Silence(parts[0], SECTION_PAUSE_SECONDS) : null;
  if (sections.length > 1 && !silence) log.warn({ provider: provider.id }, 'Speech is not Layer III MP3; sections are joined without a pause');
  const ordered = parts.flatMap((p, i) => (silence && i > 0 && chunks[i]?.section !== chunks[i - 1]?.section ? [silence, p] : [p]));
  const joined = join(ordered);
  await store.writeAssistantBytes(path, joined);
  return { audio: joined, path };
}

/* ---------- The whole book as one file ---------- */

export class SpeechError extends Error {}

/** Names a whole-book reading after what it reads: the version, and which files the author excluded from it. */
function bookTag(version: number, excluded: string[]): string {
  return excluded.length ? `${versionName(version)}-without-${createHash('sha256').update(excluded.join('\0')).digest('hex').slice(0, 8)}` : versionName(version);
}

/** The published part of the latest committed draft, one section per chapter in order, and a name for its audio. */
export async function bookText(store: ProjectStore): Promise<{ chapters: string[]; name: string; version: number }> {
  const draft = await readPublished(store);
  if (!draft.version) throw new SpeechError('There is no committed draft to read yet.');
  const chapters = sortPaths(Object.keys(draft.files)).map((p) => draft.files[p] ?? '');
  if (!chapters.length) throw new SpeechError(NOTHING_PUBLISHED);
  // Short, so the tag is never cut off the file's name (slug).
  const title = ((await store.readMeta()).fields.workingTitle ?? 'book').slice(0, 30);
  return { chapters, name: `${title}-${bookTag(draft.version, draft.excluded)}`, version: draft.version };
}

/** The saved whole-book reading of a version as published now, or null. Its name says what it reads (`bookTag`). */
export async function bookAudioFile(store: ProjectStore, version: number): Promise<string | null> {
  if (!(await store.exists(AUDIO_DIR))) return null;
  const excluded = await excludedFiles(store, await store.readMeta(), version);
  const tag = `-${bookTag(version, excluded)}-`;
  const whole = `-${versionName(version)}-without-`;
  const found = (await store.listFiles(AUDIO_DIR)).filter((f) => {
    const name = f.split('/').pop() ?? '';
    return !f.startsWith(`${PARTS_DIR}/`) && name.includes(tag) && (excluded.length > 0 || !name.includes(whole));
  });
  return found.sort().at(-1) ?? null;
}

/** What each project's last reading was named (`bookText`). Like the jobs, kept in memory. */
const lastRead = new Map<string, string>();

/** The latest whole-book reading for this project, running or finished; a finished one only while it is still the book as published. */
export async function bookAudioJob(store: ProjectStore): Promise<BackgroundJob | null> {
  const job = latestJob(store.projectId, 'book-audio');
  if (job?.status !== 'done') return job;
  const now = await bookText(store).catch(() => null);
  return now?.name === lastRead.get(store.projectId) ? job : null;
}

/** A whole book takes minutes to read, longer than a request should wait, so it runs as a background job. */
export async function startBookAudio(store: ProjectStore, voice?: string): Promise<BackgroundJob> {
  if (runningJob(store.projectId, 'book-audio')) throw new SpeechError('The book is already being read; wait for it to finish.');
  const { chapters, name, version } = await bookText(store);
  const provider = requireTts();
  const chosen = voice ?? provider.voice;
  lastRead.set(store.projectId, name);
  return startJob(
    store.projectId,
    { kind: 'book-audio', label: 'The whole book, read aloud', detail: `v${String(version).padStart(4, '0')} in ${chosen}`, step: 'Reading chapters aloud' },
    async (job) => {
      job.progress(0, chunkCount(chapters, provider));
      const { path } = await speak(store, chapters, { voice: chosen, name, signal: job.signal, onProgress: (done, total) => job.progress(done, total) });
      return { path };
    },
  );
}

/** The voices the configured read-aloud service offers, and which one is the default. */
export async function listVoices(): Promise<SpeechVoices> {
  const provider = requireTts();
  return { provider: provider.label, defaultVoice: provider.voice, voices: await provider.listVoices() };
}

/** Read one saved audio file. Only files in the audio folder are served. */
export async function readAudio(store: ProjectStore, path: string): Promise<Uint8Array> {
  if (!path.startsWith(`${AUDIO_DIR}/`) || !path.endsWith('.mp3')) throw new StorageNotFoundError('Not a read-aloud audio file');
  if (!(await store.exists(path))) throw new StorageNotFoundError('That audio file no longer exists');
  return store.readBytes(path);
}
