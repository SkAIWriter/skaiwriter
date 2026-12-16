import { z } from 'zod';
import type { ChatMessage, PastedText } from '@skai/shared';
import { runAgent } from '../agents/runner';
import type { LlmMessage } from '../providers/llm/types';
import type { ProjectStore } from '../projects/projectStore';
import { CHAT_SUMMARY } from '../projects/folders';
import { wordCount } from '@skai/shared';

/**
 * What the Producer remembers of the chat, and the long texts pasted into it.
 *
 * Compaction: the whole conversation goes to the model as messages until it passes
 * `COMPACT_AT_CHARS`. Then the oldest turns are folded into one running summary (a Producer
 * call, `chat-summary`), keeping the latest `KEEP_RECENT_CHARS` as they were. It folds in large
 * steps, so between folds the history only grows at its end and stays a cached prefix. The summary
 * goes in the brief, so the messages still start with the author. Until 2026-12-14 the Producer saw
 * only the last 30 messages: on Project C the author's pasted ten chapters (message 1 of 51) fell
 * out of view after 20 turns, and the Producer could no longer say what was in them.
 *
 * Pasted texts: an author message of `PASTE_CHARS` or more is a document, saved in author/uploads/
 * as if uploaded (`ChatMessage.pasted`). An intent carries it whole into the merge by naming it
 * (`Intent.material`). Before, a chat intent carried only its own message: Project C's chapters were
 * pasted with no instruction, the next message said "tighten them", and the merge got no chapters.
 */

/** An author message this long is a document, not an instruction. About 1,000 English words. */
export const PASTE_CHARS = 6_000;
/** Fold the oldest turns into the summary when the history sent as messages passes this. */
export const COMPACT_AT_CHARS = 120_000;
/** What a fold keeps as messages: the latest turns, up to about this much. */
export const KEEP_RECENT_CHARS = 40_000;
/** A fold always keeps at least this many latest messages, however long. */
export const MIN_RECENT_MESSAGES = 6;

const ChatSummarySchema = z.object({
  /** How many of the chat's first messages the summary covers. */
  through: z.number().int(),
  summary: z.string(),
  at: z.string(),
});
export type ChatSummary = z.infer<typeof ChatSummarySchema>;

const ChatSummaryOut = z.object({
  summary: z.string().describe('The whole conversation up to the last folded message, as Markdown'),
});

export async function readChatSummary(store: ProjectStore): Promise<ChatSummary | null> {
  const raw = await store.readOptional(CHAT_SUMMARY);
  return raw ? ChatSummarySchema.parse(JSON.parse(raw)) : null;
}

/** The first non-empty line, to name a pasted text by. */
function titleOf(text: string): string {
  const line = text.split('\n').find((l) => l.trim())?.trim() ?? '';
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}

/** The name an intent uses for the author's new message, once the Producer chooses to save it. */
export const THIS_MESSAGE = 'this message';

/**
 * Save an author message as an uploaded text: always when it is long enough to be one, or when
 * the Producer judged a shorter one to be a text of the author's own (`force`).
 */
export async function savePasted(store: ProjectStore, text: string, force = false): Promise<PastedText | undefined> {
  if (text.length < PASTE_CHARS && !(force && text.trim())) return undefined;
  const title = titleOf(text);
  const ref = await store.recordAuthorInput('uploads', `pasted-${title.slice(0, 30)}`, `${text}\n`);
  return { ref, title, words: wordCount(text) };
}

export function describePasted(p: PastedText): string {
  return `"${p.title}" (${p.words} words)`;
}

/** Where to cut: the first kept message is an author's, and the kept part is about `KEEP_RECENT_CHARS`. */
export function foldPoint(messages: ChatMessage[], from: number): number {
  let size = 0;
  let cut = messages.length;
  while (cut > from && (messages.length - cut < MIN_RECENT_MESSAGES || size + (messages[cut - 1]?.text.length ?? 0) <= KEEP_RECENT_CHARS)) {
    cut--;
    size += messages[cut]?.text.length ?? 0;
  }
  while (cut < messages.length && messages[cut]?.role !== 'author') cut++;
  return cut;
}

const charsOf = (ms: ChatMessage[]) => ms.reduce((n, m) => n + m.text.length, 0);

/** A message as the summarizer reads it: a pasted text is named, not repeated. */
function transcriptLine(m: ChatMessage): string {
  const who = m.role === 'author' ? 'Author' : 'Producer';
  if (m.pasted) return `**${who}** pasted a text, saved as ${m.pasted.ref}: ${describePasted(m.pasted)}.`;
  return `**${who}:** ${m.text}`;
}

export interface ChatMemory {
  /** The summary of the folded turns, or empty. */
  summary: string;
  /** The turns sent as messages. */
  history: LlmMessage[];
  /** Every pasted text in the chat, and whether its text is among the messages sent. */
  pasted: { text: PastedText; inHistory: boolean }[];
}

/**
 * The chat as the Producer gets it this turn: earlier turns summarized once they pass
 * `COMPACT_AT_CHARS`, the rest as messages. `messages` is the chat before the author's new message.
 */
export async function chatMemory(store: ProjectStore, messages: ChatMessage[], traceId: string): Promise<ChatMemory> {
  let saved = await readChatSummary(store);
  // A summary that covers more than the chat holds belongs to another chat: start again.
  if (saved && saved.through > messages.length) saved = null;
  let from = saved?.through ?? 0;
  if (charsOf(messages.slice(from)) > COMPACT_AT_CHARS) {
    const cut = foldPoint(messages, from);
    if (cut > from) {
      const folded = messages.slice(from, cut);
      const brief = [
        '# Task: summarize the conversation so far',
        "Your conversation with the author has grown too long to send whole. Write the summary that will stand in for its earlier part from now on: you will see only this summary and the later messages. Keep everything a later turn could need: what the author asked for and why, what they decided and rejected, their preferences and the way they like to work, questions still open, what you promised or suggested, and each pasted text by its saved name. Intents, sauce, the draft and standing authorizations are given to you separately each turn, so say where a decision went rather than restating its detail. Write it as plain notes in Markdown, in the order things happened.",
        saved ? `## The summary so far (messages 1 to ${saved.through})\n\n${saved.summary}` : '',
        `## The messages to add (messages ${from + 1} to ${cut})\n\n${folded.map(transcriptLine).join('\n\n')}`,
      ]
        .filter(Boolean)
        .join('\n\n');
      const result = await runAgent({ store, agent: 'producer', purpose: 'chat-summary', traceId, schema: ChatSummaryOut, brief });
      saved = { through: cut, summary: result.output.summary.trim(), at: new Date().toISOString() };
      await store.writeAssistant(CHAT_SUMMARY, `${JSON.stringify(saved, null, 2)}\n`);
      from = cut;
    }
  }
  const kept = messages.slice(from);
  const keptSet = new Set(kept);
  return {
    summary: saved?.summary ?? '',
    // A turn with no text says nothing, and Claude refuses one (a reply that came back empty, 2026-12-15).
    history: kept.filter((m) => m.text.trim() !== '').map((m) => ({ role: m.role === 'author' ? 'user' : 'assistant', content: m.text })),
    pasted: messages.flatMap((m) => (m.pasted ? [{ text: m.pasted, inHistory: keptSet.has(m) }] : [])),
  };
}
