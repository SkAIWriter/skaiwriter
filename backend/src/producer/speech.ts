import { createHash } from 'node:crypto';
import { z } from 'zod';
import { versionName, type BackgroundJob, type SpeechCheck, type SpeechEstimate, type SpeechVoices } from '@skai/shared';
import { latestJob, runningJob, startJob } from '../projects/jobs';
import { createLogger } from '../logger';
import { sortPaths } from '../projects/content';
import { excludedFiles, NOTHING_PUBLISHED, readPublished } from '../projects/publication';
import type { ProjectStore } from '../projects/projectStore';
import { AUDIO_DIR } from '../projects/folders';
import { transcriber, type Transcriber } from '../providers/transcribe';
import { ttsProvider, type NarrationGuide, type TtsProvider } from '../providers/tts';
import { mp3Seconds, mp3Silence } from '../providers/tts/mp3';
import { mapLimit } from '../concurrency';
import { readPronunciation } from '../projects/pronunciation';
import { ProviderNotConfiguredError } from '../providers/llm/types';
import { costSummary, newTraceId, recordRealtime, recordSpeech, recordTranscription } from '../trace/tracer';
import { checkSpendCap } from '../agents/runner';
import { StorageNotFoundError } from '../storage/types';
import { loadPrices, priceFor } from '../trace/prices';
import { misreadings, type Misreading } from './speechCheck';
import { piecesOf, respell, withSpokenHeading, type SpeechPiece } from './speechText';

export class SpeechError extends Error {}

/** Pieces read at once: faster for a long text, within what speech services allow. */
const PARALLEL_PIECES = 6;
/** Each piece, cached on its own as `<key>.mp3`, with what its check found in `<key>.json`. */
const PARTS_DIR = `${AUDIO_DIR}/parts`;
/** A piece that differs from its text is read again; the best of this many is kept. */
const MAX_READS = 3;
/** For the check's part of an estimate: a thousand characters take about a minute to say. */
const MINUTES_PER_THOUSAND_CHARS = 1;
/** Readings per piece an estimate allows for: a real chapter took 26 for its 22 pieces (2026-12-28). */
const READS_PER_PIECE = 1.2;
/** What the trace calls these readings, beside the conversations of Listen and edit. */
const NARRATION = 'read-aloud';
const log = createLogger('Speech');

function requireTts(): TtsProvider {
  const provider = ttsProvider();
  if (!provider) throw new ProviderNotConfiguredError('Read-aloud needs an OpenAI or ElevenLabs key, set with the key icon (top right).');
  return provider;
}

/** One text, or several sections read in order with a pause between them. */
export type SpeechText = string | string[];

export interface SpeechOptions {
  voice?: string;
  /** The file being read: names the saved audio, and says whether its heading gets the author's chapter word. */
  name?: string;
}

interface PlannedPiece extends SpeechPiece {
  /** The words sent to the voice: the text, with names spelled as they are said. */
  said: string;
  key: string;
}

/** Everything one reading needs, worked out the same way for the estimate and the reading. */
interface Plan {
  provider: TtsProvider;
  checker: Transcriber | null;
  voice: string;
  guide: NarrationGuide;
  pieces: PlannedPiece[];
  /** Names the finished audio. */
  key: string;
  notes: { used: number; ignored: number };
}

const hash = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);

/**
 * A piece's key holds what changes how it sounds: the voice, the model, the words sent, the style and
 * the general notes. A note for one name changes only the pieces with that name in them, because the
 * name is respelled in the words sent.
 */
async function planFor(store: ProjectStore, raw: SpeechText, opts: SpeechOptions): Promise<Plan> {
  const provider = requireTts();
  const { narration } = await store.readMeta();
  const all = await readPronunciation(store);
  const cases = all.filter((h) => h.term && h.sayAs);
  // A service with its own dictionary gets the cases there; one that follows notes gets the names respelled.
  const respells = provider.pronunciation === 'notes';
  const guide: NarrationGuide = respells
    ? { style: narration.style, hints: all.filter((h) => !cases.includes(h)) }
    : { style: '', hints: provider.pronunciation === 'cases' ? cases : [] };
  const voice = opts.voice ?? provider.voice;
  const sections = typeof raw === 'string' ? [opts.name ? withSpokenHeading(raw, opts.name, narration.chapterWord) : raw] : raw;
  const pieces = piecesOf(sections, provider.maxChars).map((p) => {
    const said = respells ? respell(p.text, cases) : p.text;
    return { ...p, said, key: hash(voice, provider.model, guide, said) };
  });
  const used = respells ? all.length : guide.hints.length;
  return { provider, checker: transcriber(), voice, guide, pieces, key: hash(pieces.map((p) => [p.pause, p.key])), notes: { used, ignored: all.length - used } };
}

/** A readable file name for the tree, e.g. "chapter-01-marin-b3058b6f2b87a7d5be67e1b7.mp3". */
function slug(name: string): string {
  return name.replace(/\.(md|txt)$/, '').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

/** Made audio is found by the key at the end of its name; the name in front only helps the author. */
async function findCached(store: ProjectStore, key: string): Promise<string | null> {
  if (!(await store.exists(AUDIO_DIR))) return null;
  return (await store.listFiles(AUDIO_DIR)).find((f) => !f.startsWith(`${PARTS_DIR}/`) && f.endsWith(`${key}.mp3`)) ?? null;
}

const partPath = (key: string) => `${PARTS_DIR}/${key}.mp3`;
const checkPath = (key: string) => `${PARTS_DIR}/${key}.json`;

/** What is kept about a piece: how long it lasts, and what its check found (null when it couldn't be checked). */
const PartRecord = z.object({
  seconds: z.number(),
  misreadings: z.array(z.object({ before: z.string(), wrote: z.string(), after: z.string(), heard: z.string() })).nullable(),
});

async function missingPieces(store: ProjectStore, pieces: PlannedPiece[]): Promise<PlannedPiece[]> {
  const made = new Set((await store.exists(PARTS_DIR)) ? await store.listFiles(PARTS_DIR) : []);
  const missing = new Map(pieces.filter((p) => !made.has(partPath(p.key))).map((p) => [p.key, p]));
  return [...missing.values()];
}

/** What reading these pieces and checking them costs, or null when the voice has no price. */
function readingUsd({ provider, checker }: Plan, pieces: PlannedPiece[]): number | null {
  const prices = loadPrices();
  const perThousand = priceFor(prices, provider.id, provider.model)?.perThousandChars;
  if (perThousand === undefined) return null;
  const thousands = pieces.reduce((n, p) => n + p.said.length, 0) / 1000;
  const checking = checker ? (priceFor(prices, checker.id, checker.model)?.perMinute ?? 0) * MINUTES_PER_THOUSAND_CHARS : 0;
  return thousands * (perThousand + checking) * (checker ? READS_PER_PIECE : 1);
}

/** Where the made audio still differs from the text, from the record of each piece. */
async function checkOf(store: ProjectStore, pieces: PlannedPiece[]): Promise<SpeechCheck> {
  const check: SpeechCheck = { pieces: pieces.length, checked: 0, doubts: [] };
  let at = 0;
  for (const p of pieces) {
    at += p.pause;
    const raw = await store.readOptional(checkPath(p.key));
    const record = raw ? PartRecord.parse(JSON.parse(raw)) : null;
    if (record?.misreadings) {
      check.checked += 1;
      for (const m of record.misreadings) check.doubts.push({ at: Math.round(at), ...m });
    }
    at += record?.seconds ?? 0;
  }
  return check;
}

export async function estimateSpeech(store: ProjectStore, raw: SpeechText, opts: SpeechOptions = {}): Promise<SpeechEstimate> {
  const plan = await planFor(store, raw, opts);
  const missing = await missingPieces(store, plan.pieces);
  const cached = (await findCached(store, plan.key)) !== null;
  const usd = readingUsd(plan, missing);
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  return {
    provider: plan.provider.label,
    characters: plan.pieces.reduce((n, p) => n + p.text.length, 0),
    remaining: missing.reduce((n, p) => n + p.text.length, 0),
    usd,
    pronunciationUsed: plan.notes.used,
    pronunciationIgnored: plan.notes.ignored,
    cached,
    checks: plan.checker !== null,
    check: cached ? await checkOf(store, plan.pieces) : null,
    exceedsCap: spent.totalUsd + (usd ?? 0) > meta.budget.capUsd,
  };
}

export interface SpeakOptions extends SpeechOptions {
  onProgress?: (done: number, total: number) => void;
  /** Stops before the next piece; pieces already made stay cached. */
  signal?: AbortSignal;
}

/** What the voice said that the text doesn't, or null when it couldn't be transcribed: the reading is kept, unchecked. */
async function checkReading(store: ProjectStore, checker: Transcriber, traceId: string, piece: PlannedPiece, audio: Uint8Array): Promise<Misreading[] | null> {
  const startMs = Date.now();
  try {
    const { text, usage } = await checker.transcribe(audio);
    await recordTranscription(store, { traceId, provider: checker.id, model: checker.model, ...usage, seconds: usage.seconds || mp3Seconds(audio), startMs, endMs: Date.now() });
    return misreadings(piece.text, piece.said, text);
  } catch (err) {
    log.warn({ err }, 'Could not check a passage read aloud; keeping it unchecked');
    return null;
  }
}

/** Read one piece until it matches its text, or keep the closest of a few readings. */
async function readPiece(store: ProjectStore, plan: Plan, traceId: string, piece: PlannedPiece, signal?: AbortSignal): Promise<Uint8Array> {
  const { provider, checker, voice, guide } = plan;
  let best: { audio: Uint8Array; found: Misreading[] | null } | null = null;
  const wordsOff = (found: Misreading[] | null) => (found ?? []).reduce((n, m) => n + m.wrote.length + m.heard.length, 0);
  for (let read = 0; read < MAX_READS; read++) {
    signal?.throwIfAborted();
    await checkSpendCap(store);
    const startMs = Date.now();
    const { audio, tokens } = await provider.synthesize(piece.said, voice, guide);
    const call = { provider: provider.id, model: provider.model, startMs, endMs: Date.now() };
    if (tokens) await recordRealtime(store, { ...call, traceId, purpose: NARRATION, tokens });
    else await recordSpeech(store, { ...call, voice, characters: piece.said.length });
    const found = checker ? await checkReading(store, checker, traceId, piece, audio) : null;
    if (!best || wordsOff(found) < wordsOff(best.found)) best = { audio, found };
    if (!found?.length) break;
  }
  if (!best) throw new Error('No reading was made.');
  // The record first: a piece counts as made once its audio is there.
  await store.writeAssistant(checkPath(piece.key), JSON.stringify({ seconds: mp3Seconds(best.audio), misreadings: best.found } satisfies z.infer<typeof PartRecord>));
  await store.writeAssistantBytes(partPath(piece.key), best.audio);
  return best.audio;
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
 * The text goes in short pieces, several at a time; each is transcribed, compared with its text and
 * read again if words are missing or changed (speech models drop sentences and report success).
 * Each piece is cached on its own, so a failure or a small edit never pays twice for the same words.
 */
export async function speak(store: ProjectStore, raw: SpeechText, opts: SpeakOptions = {}): Promise<{ audio: Uint8Array; path: string }> {
  const plan = await planFor(store, raw, opts);
  const cached = await findCached(store, plan.key);
  if (cached) return { audio: await store.readBytes(cached), path: cached };
  const { pieces } = plan;
  if (!pieces.length) throw new SpeechError('There are no words here to read.');
  const label = opts.name ? slug(opts.name) : '';
  const path = `${AUDIO_DIR}/${label ? `${label}-` : ''}${slug(plan.voice)}-${plan.key}.mp3`;

  // The spend cap holds for speech too: what isn't made yet must fit under it, and each reading
  // checks again, since pieces run in parallel (review fault 7: the cap was used for the estimate only).
  const missing = await missingPieces(store, pieces);
  await checkSpendCap(store, readingUsd(plan, missing) ?? 0, 'Reading this aloud');
  const traceId = newTraceId();
  let done = pieces.length - missing.length;
  opts.onProgress?.(done, pieces.length);
  await mapLimit(missing, PARALLEL_PIECES, async (piece) => {
    await readPiece(store, plan, traceId, piece, opts.signal);
    opts.onProgress?.(++done, pieces.length);
  });

  const parts: Uint8Array[] = [];
  for (const piece of pieces) {
    const audio = await store.readBytes(partPath(piece.key));
    const silence = piece.pause ? mp3Silence(audio, piece.pause) : null;
    if (piece.pause && !silence) log.warn({ provider: plan.provider.id }, 'Speech is not Layer III MP3; pieces are joined without a pause');
    parts.push(...(silence ? [silence, audio] : [audio]));
  }
  const joined = join(parts);
  await store.writeAssistantBytes(path, joined);
  return { audio: joined, path };
}

/* ---------- The whole book as one file ---------- */

/** Names a whole-book reading after what it reads: the version, and which files the author excluded from it. */
function bookTag(version: number, excluded: string[]): string {
  return excluded.length ? `${versionName(version)}-without-${createHash('sha256').update(excluded.join('\0')).digest('hex').slice(0, 8)}` : versionName(version);
}

/** The published part of the latest committed draft, one section per chapter in order, and a name for its audio. */
export async function bookText(store: ProjectStore): Promise<{ chapters: string[]; name: string; version: number }> {
  const draft = await readPublished(store);
  if (!draft.version) throw new SpeechError('There is no committed draft to read yet.');
  const { fields, narration } = await store.readMeta();
  const chapters = sortPaths(Object.keys(draft.files)).map((p) => withSpokenHeading(draft.files[p] ?? '', p.split('/').pop() ?? '', narration.chapterWord));
  if (!chapters.length) throw new SpeechError(NOTHING_PUBLISHED);
  // Short, so the tag is never cut off the file's name (slug).
  const title = (fields.workingTitle ?? 'book').slice(0, 30);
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
