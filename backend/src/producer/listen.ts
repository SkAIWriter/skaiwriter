import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { wordCount } from '@skai/shared';
import type { IntentAnchor, ListenAction, ListenAnswer, ListenEndReason, ListenEstimate, ListenNote, ListenStarted, ListenState, NarrationEvent } from '@skai/shared';
import { createLogger } from '../logger';
import type { ProjectStore } from '../projects/projectStore';
import { LISTEN_DIR } from '../projects/folders';
import { readDraft, readSauce, renderFiles, sortPaths } from '../projects/content';
import { addIntents } from '../changesets/service';
import { BudgetExceededError, runAgent, strictJsonSchema } from '../agents/runner';
import { ProviderNotConfiguredError } from '../providers/llm/types';
import { realtimeProvider, type RealtimeControl, type RealtimeEvent, type RealtimeProvider, type RealtimeTool } from '../providers/realtime';
import { costSummary, newTraceId, recordRealtime, recordTranscription } from '../trace/tracer';
import { loadPrices, priceFor, realtimeUsd, transcriptionUsd } from '../trace/prices';
import { estimateSpeech } from './speech';
import { speakableText } from './speechText';

/**
 * Listen and edit (spec §10.1): narration reads one draft file a passage at a time
 * through read-aloud, and a realtime speech model keeps the author company. It turns
 * what the author says into notes (intents anchored to the passage), answers
 * questions through the Producer, and moves the narration on command. The model,
 * not code, decides what the author meant, so it works in any language.
 *
 * The browser plays narration and carries the call's audio; it reports where narration
 * is, and follows the commands in the session state, which it receives as events.
 */

export class ListenError extends Error {}
export class ListenNotFoundError extends Error {}

export const DEFAULT_LIMIT_USD = 2;
/** A session with no speech and no narration for this long ends on its own. */
const IDLE_MS = 10 * 60_000;
/** How long a note waits for the transcript of what the author said. */
const TRANSCRIPT_WAIT_MS = 8_000;
/** The goodbye plays in the browser before the call is closed. */
const GOODBYE_MS = 3_000;
/** The longest to wait for a goodbye that was asked for. */
const GOODBYE_WAIT_MS = 15_000;
const EXCERPT_CHARS = 160;
/** Ended sessions stay readable this long, for the summary on screen. */
const KEEP_ENDED_MS = 60 * 60_000;
/** OpenAI's guide: about one audio token per 100 ms heard and per 50 ms spoken. */
const TOKENS_PER_MINUTE = { heard: 600, spoken: 1200 };

const log = createLogger('Listen');
/** The trace label of the realtime conversation (not an agent purpose: no agent schema answers it). */
const CONVERSATION = 'listen';

/** The author's rule: a passage under this many words keeps taking the next paragraph, so each stop is worth stopping at. */
export const MIN_PASSAGE_WORDS = 100;

/**
 * What narration reads between stops: Markdown's paragraphs (blank-line breaks, nothing
 * more), joined in order until each passage has at least MIN_PASSAGE_WORDS words. A short
 * last passage joins the one before it.
 */
export function passagesOf(markdown: string, minWords = MIN_PASSAGE_WORDS): string[] {
  const passages: string[] = [];
  let current = '';
  let count = 0;
  for (const para of speakableText(markdown).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean)) {
    current = current ? `${current}\n\n${para}` : para;
    count += wordCount(para);
    if (count >= minWords) {
      passages.push(current);
      current = '';
      count = 0;
    }
  }
  if (current) {
    const last = passages.pop();
    passages.push(last ? `${last}\n\n${current}` : current);
  }
  return passages;
}

const DRAFT_FILE = /^output\/v(\d{4,})\/draft\/(.+)$/;

/** The file must be in the current draft: notes on an older version would land on text that has moved. */
async function currentDraftFile(store: ProjectStore, path: string): Promise<{ version: number; rel: string; text: string }> {
  const m = DRAFT_FILE.exec(path);
  if (!m?.[1] || !m[2]) throw new ListenError('Listen and edit works on a draft chapter. Open one from Story in the sidebar.');
  const version = Number(m[1]);
  const latest = await store.latestVersion();
  if (version !== latest) throw new ListenError(`This is version ${version}; the current draft is version ${latest}. Open the chapter from the current draft.`);
  return { version, rel: m[2], text: await store.read(path) };
}

function requireRealtime(): RealtimeProvider {
  const provider = realtimeProvider();
  if (!provider) throw new ProviderNotConfiguredError('Listen and edit needs an OpenAI key, set with the key icon (top right).');
  return provider;
}

export async function estimateListen(store: ProjectStore, path: string, voice?: string): Promise<ListenEstimate> {
  const provider = requireRealtime();
  const file = await currentDraftFile(store, path);
  const passages = passagesOf(file.text);
  const price = priceFor(loadPrices(), provider.id, provider.model);
  const perMinute = price ? realtimeUsd(price, { textIn: 0, audioIn: TOKENS_PER_MINUTE.heard, cachedTextIn: 0, cachedAudioIn: 0, textOut: 0, audioOut: TOKENS_PER_MINUTE.spoken }) : null;
  return {
    path,
    version: file.version,
    passages: passages.length,
    narration: await estimateSpeech(store, passages, { voice }),
    conversationUsdPerMinute: perMinute,
    model: `${provider.id}/${provider.model}`,
    defaultLimitUsd: DEFAULT_LIMIT_USD,
  };
}

/* ---------- The realtime model's tools ---------- */

const AddNote = z.object({
  note: z.string().describe("The change the author wants, in their terms, e.g. 'Shorten this passage' or 'Make his dialogue more formal'"),
  passage: z.number().int().describe('The passage number it applies to: the current one unless the author named another'),
  exact: z.array(z.string()).describe('Words the author dictated to be used exactly as said; usually empty'),
});
const AskStory = z.object({ question: z.string().describe('The question as the author meant it') });
const ReadPassage = z.object({ passage: z.number().int().describe('The passage number to read') });
const NoArgs = z.object({});

const TOOLS = {
  add_note: { schema: AddNote, description: 'Record a change the author wants. It goes into the change-set; nothing in the draft changes now.' },
  ask_story: { schema: AskStory, description: 'Look up the answer to a question about the story, as of the passage the author has reached.' },
  continue_reading: { schema: NoArgs, description: 'Resume the passage that was interrupted, or read the next one.' },
  read_passage: { schema: ReadPassage, description: 'Read a passage from its start: the same one again, an earlier one, or another the author asked for.' },
  end_session: { schema: NoArgs, description: 'End the session when the author asks to stop.' },
} as const;
type ToolName = keyof typeof TOOLS;

function realtimeTools(): RealtimeTool[] {
  return Object.entries(TOOLS).map(([name, t]) => ({ name, description: t.description, parameters: strictJsonSchema(t.schema) }));
}

function instructions(name: string, version: number, passages: string[]): string {
  return `You are the Producer in SkAIWriter. You keep an author company while they listen to their draft "${name}" (version ${version}), read aloud one passage at a time. A separate narrator reads the passages; you never read the draft aloud yourself.

How the session works:
- System messages tell you which passage the narrator is reading and when it has finished one. After each passage the narrator stops and waits for the author.
- When the author speaks, decide what they mean from its sense, in whatever language they use:
  - A change they want ("let's shorten that", "he'd never talk that way, make it more formal", "change Chicago to New York"): call add_note, then confirm in a few words, such as "Noted." Don't discuss it unless they ask.
  - A question about the story ("does she already know he got the promotion at this point?"): say "Let me check," call ask_story, and when the answer comes back tell them in one to three sentences.
  - To go on ("continue", "go on", "next"): call continue_reading and say nothing.
  - To hear a passage again or a different one ("read that again", "go back one", "back to where she opens the letter"): call read_passage with its number and say nothing.
  - To stop ("that's it for today", "end the session"): say a brief goodbye, then call end_session.
- If what they said is unclear, ask one short question.
- Keep every reply short; the author is working. Don't summarize, praise or critique the text unless asked. Never guess what the story says: use ask_story.
- Notes are only recorded. Nothing in the draft changes until the author merges and reviews the change-set later.
- Speak in the author's language.

The draft, numbered by passage:

${passages.map((p, i) => `[${i + 1}] ${p}`).join('\n\n')}`;
}

/* ---------- Questions ---------- */

const AskOut = z.object({ answer: z.string().describe('The answer, for speaking aloud: one to three plain sentences') });

/** Answer from what the story has established by this passage, as the Producer. */
async function askStory(store: ProjectStore, version: number, rel: string, upTo: string[], question: string): Promise<string> {
  const draft = await readDraft(store, version);
  const before = sortPaths(Object.keys(draft.files)).filter((p) => p.localeCompare(rel, undefined, { numeric: true }) < 0);
  const earlier = Object.fromEntries(before.map((p) => [p, draft.files[p] ?? '']));
  const sauce = await readSauce(store);
  const brief = [
    "# Task: answer the author's question while they listen to their draft",
    `The author is listening to ${rel} and has just heard passage ${upTo.length}. Answer from what the story has established by that point: the draft files before this one, and this file up to that passage. The sauce (above) may also hold plans or events that come later; when the answer depends on them, say plainly that the draft hasn't shown it yet, then what the sauce plans. If neither covers it, say so.`,
    'Your answer is spoken aloud: plain sentences, no lists or Markdown, and no file names unless they help.',
    renderFiles('The draft before this file', earlier),
    `## ${rel}, up to passage ${upTo.length}\n\n${upTo.join('\n\n')}`,
    `## The question\n\n${question}`,
  ].join('\n\n');
  const out = await runAgent({ store, agent: 'producer', purpose: 'listen-question', traceId: newTraceId(), schema: AskOut, brief, context: renderFiles('Sauce', sauce) });
  return out.output.answer;
}

/* ---------- Sessions ---------- */

type Listener = (state: ListenState) => void;

/** One model response's tool calls: whether to speak their results, and whether narration restarted. */
interface Turn {
  playback: boolean;
  reply: boolean;
  pending: Promise<void>[];
}

function newTurn(): Turn {
  return { playback: false, reply: false, pending: [] };
}

class ListenSession {
  readonly id = randomUUID().slice(0, 8);
  readonly state: ListenState;
  private control: RealtimeControl | null = null;
  private narrating = false;
  /** The current passage was read to its end (so "continue" moves on rather than resuming). */
  private finished = false;
  private lastUserItem: string | null = null;
  private readonly transcripts = new Map<string, { text: string; ref: string }>();
  private readonly waiters = new Map<string, ((t: { text: string; ref: string }) => void)[]>();
  private turn: Turn = newTurn();
  /** 'asked': end_session was called; 'goodbye': the model was asked to say goodbye; 'closing': the call closes shortly. */
  private ending: 'no' | 'asked' | 'goodbye' | 'closing' = 'no';
  private responseStart = Date.now();
  private lastActivity = Date.now();
  private readonly idleTimer: NodeJS.Timeout;
  private readonly listeners = new Set<Listener>();
  private readonly traceId = newTraceId();

  constructor(
    readonly store: ProjectStore,
    private readonly provider: RealtimeProvider,
    readonly rel: string,
    readonly passages: string[],
    path: string,
    version: number,
    limitUsd: number,
  ) {
    this.state = {
      sessionId: this.id,
      path,
      version,
      status: 'live',
      passage: 1,
      passages: passages.length,
      notes: [],
      answers: [],
      checking: null,
      lastSaid: '',
      costUsd: 0,
      limitUsd,
      unpriced: false,
      command: { seq: 1, action: 'play', passage: 1 },
    };
    this.idleTimer = setInterval(() => {
      if (!this.narrating && Date.now() - this.lastActivity > IDLE_MS) void this.end('idle', 'The session ended after ten quiet minutes.');
    }, 30_000);
    this.idleTimer.unref();
  }

  get live(): boolean {
    return this.state.status === 'live';
  }

  attach(control: RealtimeControl): void {
    this.control = control;
    control.onEvent((e) => {
      void this.onEvent(e).catch((err: unknown) => log.error({ err, event: e.type }, 'Listen event failed'));
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot());
    return () => this.listeners.delete(listener);
  }

  snapshot(): ListenState {
    return structuredClone(this.state);
  }

  private emit(): void {
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
  }

  private command(action: 'play' | 'resume' | 'pause', passage: number): void {
    this.state.passage = passage;
    this.state.command = { seq: (this.state.command?.seq ?? 0) + 1, action, passage };
    if (action !== 'pause') this.finished = false;
    this.emit();
  }

  /* --- Playback, from the model's tools or the author's buttons --- */

  /** Returns what to tell the model when there is nothing more to read. */
  continueReading(): string | null {
    const p = this.state.passage;
    if (!this.finished) {
      this.command('resume', p);
      return null;
    }
    if (p >= this.passages.length) return 'That was the last passage of the file. Tell the author, and ask whether to end the session.';
    this.command('play', p + 1);
    return null;
  }

  readPassage(n: number): void {
    this.command('play', Math.min(Math.max(1, n), this.passages.length));
  }

  pause(): void {
    if (this.narrating) this.command('pause', this.state.passage);
  }

  /** Where narration is, as the browser reports it. */
  async narration(event: NarrationEvent, passage: number): Promise<void> {
    if (!this.live) return;
    this.lastActivity = Date.now();
    if (await this.versionMoved()) return;
    this.state.passage = passage;
    if (event === 'started') {
      this.narrating = true;
      this.finished = false;
      this.control?.inform(`The narrator is reading passage ${passage}.`);
    } else if (event === 'finished') {
      this.narrating = false;
      this.finished = true;
      const last = passage >= this.passages.length ? ' That was the last passage of the file.' : '';
      this.control?.inform(`The narrator finished passage ${passage} and is waiting for the author.${last}`);
    } else {
      this.narrating = false;
    }
    this.emit();
  }

  /* --- Events from the realtime call --- */

  private async onEvent(e: RealtimeEvent): Promise<void> {
    if (!this.live && e.type !== 'response-done') return;
    switch (e.type) {
      case 'speech-started':
        this.lastActivity = Date.now();
        this.responseStart = Date.now();
        // The author is talking: narration stops for them.
        this.pause();
        return;
      case 'user-turn':
        this.lastUserItem = e.itemId;
        return;
      case 'user-transcript':
        return this.onTranscript(e.itemId, e.text, e.usage);
      case 'assistant-transcript':
        this.state.lastSaid = e.text;
        this.emit();
        return;
      case 'tool-call': {
        this.lastActivity = Date.now();
        // The tool may finish after the response does; it reports to the turn it was called in.
        const turn = this.turn;
        const work = this.runTool(turn, e.callId, e.name, e.args).catch((err: unknown) => {
          log.error({ err, tool: e.name }, 'Listen tool failed');
          this.control?.toolResult(e.callId, JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
          turn.reply = true;
        });
        turn.pending.push(work);
        return;
      }
      case 'response-done':
        return this.onResponseDone(e.usage, e.failed);
      case 'error':
        log.warn({ message: e.message }, 'Realtime error');
        return;
      case 'closed':
        if (this.live) await this.end('disconnected', 'The voice connection closed.');
        return;
    }
  }

  private async onTranscript(itemId: string, text: string, usage: { seconds: number; inputTokens: number; outputTokens: number }): Promise<void> {
    const now = Date.now();
    await recordTranscription(this.store, { traceId: this.traceId, provider: this.provider.id, model: this.provider.transcriptionModel, ...usage, startMs: this.responseStart, endMs: now });
    const price = priceFor(loadPrices(), this.provider.id, this.provider.transcriptionModel);
    const usd = price ? transcriptionUsd(price, usage) : null;
    await this.addCost(usd);
    if (!text.trim()) return;
    // Every utterance is the author's input, kept unchanged (spec §4, §10.1).
    const ref = await this.store.recordAuthorInput('voice', text.slice(0, 40), `${text.trim()}\n`);
    const t = { text: text.trim(), ref };
    this.transcripts.set(itemId, t);
    for (const w of this.waiters.get(itemId) ?? []) w(t);
    this.waiters.delete(itemId);
  }

  /** The transcript of what the author last said, once it arrives. */
  private heard(): Promise<{ text: string; ref: string } | null> {
    const item = this.lastUserItem;
    if (!item) return Promise.resolve(null);
    const known = this.transcripts.get(item);
    if (known) return Promise.resolve(known);
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), TRANSCRIPT_WAIT_MS);
      const list = this.waiters.get(item) ?? [];
      list.push((t) => {
        clearTimeout(timer);
        resolve(t);
      });
      this.waiters.set(item, list);
    });
  }

  private async runTool(turn: Turn, callId: string, name: string, rawArgs: string): Promise<void> {
    const control = this.control;
    if (!control) return;
    if (!(name in TOOLS)) {
      control.toolResult(callId, JSON.stringify({ error: `No tool named ${name}.` }));
      turn.reply = true;
      return;
    }
    const tool = name as ToolName;
    let json: unknown;
    try {
      json = JSON.parse(rawArgs || '{}');
    } catch {
      json = {};
    }
    const ok = (result: unknown) => control.toolResult(callId, JSON.stringify(result));
    switch (tool) {
      case 'add_note': {
        const args = AddNote.parse(json);
        const note = await this.addNote(args.note, args.passage, args.exact);
        ok({ recorded: true, note: note.summary, passage: note.passage });
        turn.reply = true;
        return;
      }
      case 'ask_story': {
        const { question } = AskStory.parse(json);
        this.state.checking = question;
        this.emit();
        try {
          const passage = this.state.passage;
          const answer = await askStory(this.store, this.state.version, this.rel, this.passages.slice(0, passage), question);
          const entry: ListenAnswer = { passage, question, answer };
          this.state.answers.push(entry);
          ok({ answer });
        } finally {
          this.state.checking = null;
          this.emit();
        }
        turn.reply = true;
        return;
      }
      case 'continue_reading': {
        const message = this.continueReading();
        ok(message ? { done: true, message } : { reading: this.state.passage });
        if (message) turn.reply = true;
        else turn.playback = true;
        return;
      }
      case 'read_passage': {
        this.readPassage(ReadPassage.parse(json).passage);
        ok({ reading: this.state.passage });
        turn.playback = true;
        return;
      }
      case 'end_session':
        this.ending = 'asked';
        ok({ ending: true });
        return;
    }
  }

  private async addNote(summary: string, passage: number, exact: string[]): Promise<ListenNote> {
    const n = Math.min(Math.max(1, passage || this.state.passage), this.passages.length);
    const said = await this.heard();
    // Without a transcript, the model's own summary is what is kept, and says so.
    const ref = said?.ref ?? (await this.store.recordAuthorInput('voice', summary.slice(0, 40), `(No transcript arrived; the voice model's summary of what the author said:) ${summary}\n`));
    const heard = said?.text ?? '';
    const anchor: IntentAnchor = { path: `draft/${this.rel}`, version: this.state.version, passage: n, excerpt: (this.passages[n - 1] ?? '').slice(0, EXCERPT_CHARS) };
    const [intent] = await addIntents(this.store, [
      {
        source: 'voice',
        summary,
        detail: `While listening to ${this.rel} (v${this.state.version}), at passage ${n}, the author said: "${heard || summary}"`,
        verbatim: exact,
        // The file the note is about, so the tree marks it as having pending changes.
        path: this.state.path,
        authorRef: ref,
        model: `${this.provider.id}/${this.provider.model}`,
        anchor,
      },
    ]);
    const note: ListenNote = { intentId: intent?.id ?? '', passage: n, summary, heard };
    this.state.notes.push(note);
    this.emit();
    return note;
  }

  private async onResponseDone(usage: Parameters<typeof realtimeUsd>[1], failed: string | null): Promise<void> {
    const now = Date.now();
    await recordRealtime(this.store, { traceId: this.traceId, provider: this.provider.id, model: this.provider.model, purpose: CONVERSATION, tokens: usage, startMs: this.responseStart, endMs: now, error: failed ?? undefined });
    this.responseStart = now;
    const price = priceFor(loadPrices(), this.provider.id, this.provider.model);
    await this.addCost(price ? realtimeUsd(price, usage) : null);

    // Act on the response's tools once they have all run.
    const turn = this.turn;
    this.turn = newTurn();
    await Promise.all(turn.pending);
    if (!this.live) return;
    if (this.ending !== 'no') {
      // The goodbye is spoken before the call closes: if the model ended without one, it is asked for one.
      if (this.ending === 'asked' && !usage.audioOut) {
        this.ending = 'goodbye';
        this.control?.respond();
        setTimeout(() => void this.end('author'), GOODBYE_WAIT_MS).unref();
      } else if (this.ending !== 'closing') {
        this.ending = 'closing';
        setTimeout(() => void this.end('author'), GOODBYE_MS).unref();
      }
      return;
    }
    // A tool's result is spoken, unless narration just started again.
    if (turn.reply && !turn.playback) this.control?.respond();
  }

  private async addCost(usd: number | null): Promise<void> {
    if (usd === null) this.state.unpriced = true;
    else this.state.costUsd += usd;
    this.emit();
    if (!this.live) return;
    if (this.state.costUsd >= this.state.limitUsd) {
      await this.end('limit', `The session reached its $${this.state.limitUsd.toFixed(2)} limit.`);
      return;
    }
    const spent = await costSummary(this.store, await this.store.readMeta());
    if (spent.overCap) await this.end('cap', `The project reached its spend cap of $${spent.capUsd.toFixed(2)}.`);
  }

  private async versionMoved(): Promise<boolean> {
    if ((await this.store.latestVersion()) === this.state.version) return false;
    await this.end('version', 'A new version of the draft was accepted, so this session ended. Your notes are kept.');
    return true;
  }

  async end(reason: ListenEndReason, message?: string): Promise<void> {
    if (!this.live) return;
    this.state.status = 'ended';
    this.state.endedReason = reason;
    if (message) this.state.endedMessage = message;
    this.state.command = null;
    clearInterval(this.idleTimer);
    this.emit();
    await this.control?.hangup().catch((err: unknown) => log.warn({ err }, 'Hangup failed'));
    await this.writeSummary().catch((err: unknown) => log.error({ err }, 'Could not write the session summary'));
    setTimeout(() => sessions.delete(this.id), KEEP_ENDED_MS).unref();
  }

  private async writeSummary(): Promise<void> {
    const s = this.state;
    const lines = [
      `# Listen and edit: ${this.rel} (v${s.version})`,
      `Ended: ${new Date().toISOString()} (${s.endedReason ?? 'unknown'}). Reached passage ${s.passage} of ${s.passages}. Cost about $${s.costUsd.toFixed(2)}${s.unpriced ? ' (some of it unpriced)' : ''}. Voice model: ${this.provider.id}/${this.provider.model}.`,
      `## Notes (in the change-set)\n\n${s.notes.map((n) => `- Passage ${n.passage}: ${n.summary}${n.heard ? ` (said: "${n.heard}")` : ''} · intent ${n.intentId}`).join('\n') || '(none)'}`,
      `## Questions\n\n${s.answers.map((a) => `- Passage ${a.passage}: ${a.question}\n  ${a.answer}`).join('\n') || '(none)'}`,
    ];
    await this.store.writeAssistant(`${LISTEN_DIR}/${new Date().toISOString().replace(/[:.]/g, '-')}-${this.id}.md`, `${lines.join('\n\n')}\n`);
  }
}

const sessions = new Map<string, ListenSession>();

/** Whether the author is in a listen session on this project now. */
export function isListening(projectId: string): boolean {
  return [...sessions.values()].some((s) => s.store.projectId === projectId && s.live);
}

export async function startListen(store: ProjectStore, path: string, offerSdp: string, limitUsd: number): Promise<ListenStarted> {
  const provider = requireRealtime();
  const file = await currentDraftFile(store, path);
  const passages = passagesOf(file.text);
  if (!passages.length) throw new ListenError('This file has nothing to read.');
  const spent = await costSummary(store, await store.readMeta());
  if (spent.overCap) throw new BudgetExceededError(`This project has spent $${spent.totalUsd.toFixed(2)}, at or over its cap of $${spent.capUsd.toFixed(2)}. Raise the cap in project settings to continue.`);
  // One session per project at a time.
  for (const s of sessions.values()) if (s.store.projectId === store.projectId && s.live) await s.end('author');

  const session = new ListenSession(store, provider, file.rel, passages, path, file.version, limitUsd);
  const name = file.rel.split('/').pop() ?? file.rel;
  const call = await provider.connect(offerSdp, { instructions: instructions(name, file.version, passages), tools: realtimeTools() });
  session.attach(call.control);
  sessions.set(session.id, session);
  log.info({ project: store.projectId, session: session.id, passages: passages.length }, 'Listen session started');
  return { sessionId: session.id, sdp: call.answerSdp, passages, state: session.snapshot() };
}

export function listenSession(store: ProjectStore, id: string): ListenSession {
  const s = sessions.get(id);
  if (!s || s.store.projectId !== store.projectId) throw new ListenNotFoundError('That listen session has ended.');
  return s;
}

/** The author's buttons: the same moves the voice model makes. */
export async function listenCommand(store: ProjectStore, id: string, action: ListenAction): Promise<ListenState> {
  const s = listenSession(store, id);
  if (!s.live) return s.snapshot();
  if (action === 'continue') s.continueReading();
  else if (action === 'repeat') s.readPassage(s.state.passage);
  else if (action === 'back') s.readPassage(s.state.passage - 1);
  else if (action === 'pause') s.pause();
  else await s.end('author');
  return s.snapshot();
}

export async function listenNarration(store: ProjectStore, id: string, event: NarrationEvent, passage: number): Promise<ListenState> {
  const s = listenSession(store, id);
  await s.narration(event, passage);
  return s.snapshot();
}
