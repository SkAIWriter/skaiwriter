import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '@skai/shared';
import { ALL_FIELDS, FakeProvider, tempWorkspace } from './helpers';
import { readChat, sendChat } from '../producer/chat';
import { COMPACT_AT_CHARS, KEEP_RECENT_CHARS, PASTE_CHARS, readChatSummary, savePasted } from '../producer/chatHistory';
import { readPending } from '../changesets/service';
import { renderIntents } from '../changesets/mergeBriefs';
import { PRODUCER_CHAT } from '../projects/folders';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

let cleanup = () => {};
afterEach(() => cleanup());

async function project() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  return t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
}

/** The brief is the first message of this turn: a library's read step adds messages after it. */
const briefAt = (req: { messages: { content: string }[] }) => Math.max(0, req.messages.findIndex((m) => m.content.startsWith('# Task: ')));
const brief = (req: { messages: { content: string }[] }) => req.messages[briefAt(req)]?.content ?? '';
const pastedRefs = (text: string) => [...text.matchAll(/^- (author\/uploads\/\S+): /gm)].map((m) => m[1] ?? '');
const reply = (over: Record<string, unknown> = {}) => ({ reply: 'Noted.', intents: [], consult: '', search: [], ...over });
const CHAPTERS = `Chapter 1\n\n${'Josh opened the box and found the letter. '.repeat(Math.ceil(PASTE_CHARS / 40))}`;

describe('long texts pasted in chat', () => {
  it('are saved as uploads, and an intent from a later message carries one whole into the merge', async () => {
    const store = await project();
    const provider = new FakeProvider({
      producer_chat: (req) => {
        const refs = pastedRefs(brief(req));
        // The paste comes with no instruction; the next message says what to do with it.
        return /tighten/.test(brief(req)) ? reply({ intents: [{ summary: 'Tighten the pasted chapters', detail: 'Bring them in and tighten.', verbatim: [], pasted: [...refs, 'author/uploads/made-up.md'] }] }) : reply();
      },
    });
    fake.provider = provider;

    const first = await sendChat(store, CHAPTERS);
    const pasted = first.author.pasted;
    expect(pasted?.ref).toMatch(/^author\/uploads\/.*pasted-chapter-1/);
    expect(pasted?.title).toBe('Chapter 1');
    expect(await store.read(pasted?.ref ?? '')).toBe(`${CHAPTERS}\n`);
    expect(first.producer.text).toContain('saved as an uploaded document');

    const second = await sendChat(store, 'please tighten them up');
    // A name the Producer made up is dropped; the real one is kept.
    expect(second.intents[0]?.material).toEqual([pasted?.ref]);
    const cs = await readPending(store);
    expect(await renderIntents(store, cs?.intents ?? [])).toContain(`A text the author pasted in chat (${pasted?.ref}):\n\n\`\`\`\n${CHAPTERS}`);
  });

  it('saves a shorter message too when the Producer judges it a text of the author\'s own, and that turn\'s intent carries it', async () => {
    const store = await project();
    const scene = 'Josh stood at the edge of the pool. "You first," said Minnow.';
    fake.provider = new FakeProvider({
      producer_chat: (req) =>
        brief(req).includes(scene)
          ? reply({ saveMessage: true, intents: [{ summary: 'Use this scene in chapter 12', detail: 'The author wrote the pool scene.', verbatim: [], pasted: ['this message'] }] })
          : reply(),
    });
    const turn = await sendChat(store, scene);
    const ref = turn.author.pasted?.ref ?? '';
    expect(ref).toMatch(/^author\/uploads\/.*pasted-josh-stood/);
    expect(await store.read(ref)).toBe(`${scene}\n`);
    expect(turn.intents[0]?.material).toEqual([ref]);
    expect(turn.producer.text).toContain('Your text,');
    // The saved message is marked in the chat, so later turns list it.
    expect((await readChat(store))[0]?.pasted?.ref).toBe(ref);

    // A plain instruction is not saved.
    const plain = await sendChat(store, 'make it rain in chapter 3');
    expect(plain.author.pasted).toBeUndefined();
  });
});

describe('chat compaction', () => {
  it('folds the oldest turns into one summary past the limit, keeps the latest as messages, and lets the Producer read a folded paste', async () => {
    const store = await project();
    const turn = (i: number): ChatMessage[] => [
      { role: 'author', text: `Message ${i}: ${'about the island and the case. '.repeat(300)}`, at: `2026-12-14T10:${String(i).padStart(2, '0')}:00Z`, intentIds: [] },
      { role: 'producer', text: `Reply ${i}.`, at: `2026-12-14T10:${String(i).padStart(2, '0')}:30Z`, intentIds: [] },
    ];
    // A paste saved as a real turn saves it.
    const pasted = await savePasted(store, CHAPTERS);
    const messages = [{ role: 'author', text: CHAPTERS, at: '2026-12-14T09:00:00Z', intentIds: [], pasted } satisfies ChatMessage, { role: 'producer', text: 'What should I do with these?', at: '2026-12-14T09:00:30Z', intentIds: [] } satisfies ChatMessage, ...Array.from({ length: 20 }, (_, i) => turn(i)).flat()];
    const total = messages.reduce((n, m) => n + m.text.length, 0);
    expect(total).toBeGreaterThan(COMPACT_AT_CHARS);
    await store.writeAssistant(PRODUCER_CHAT, messages.map((m) => `${JSON.stringify(m)}\n`).join(''));

    const chats: { history: string[]; brief: string }[] = [];
    let folded = '';
    const provider = new FakeProvider({
      'producer_chat-summary': (req) => ((folded = brief(req)), { summary: '- The author pasted their chapters and talked about the island.' }),
      producer_chat: (req) => {
        chats.push({ history: req.messages.slice(0, briefAt(req)).map((m) => m.content), brief: brief(req) });
        return reply();
      },
    });
    fake.provider = provider;

    await sendChat(store, 'next question');
    const summary = await readChatSummary(store);
    expect(provider.names().filter((n) => n === 'producer_chat-summary')).toHaveLength(1);
    // The summarizer is told about the paste by name, not given all of it again.
    expect(folded).toContain('pasted a text, saved as author/uploads/');
    expect(folded).not.toContain(CHAPTERS.slice(0, 200));
    expect(summary?.through).toBeGreaterThan(2);
    expect(messages[summary?.through ?? 0]?.role).toBe('author');

    const first = chats.at(-1);
    expect(first?.brief).toContain('## Earlier in this conversation (summarized)');
    expect(first?.brief).toContain('The author pasted their chapters');
    expect(first?.brief).toContain('no longer in the messages below');
    // What's kept is the latest turns, starting with the author, about KEEP_RECENT_CHARS.
    expect(first?.history[0]).toBe(messages[summary?.through ?? 0]?.text);
    expect(first?.history.join('').length).toBeLessThanOrEqual(KEEP_RECENT_CHARS + 10_000);
    // The folded paste is offered to read before answering.
    expect(provider.names()).toContain('producer_read-files');

    // The next turn folds nothing: the history only grew at its end, so it stays a cached prefix.
    await sendChat(store, 'and another');
    expect(provider.names().filter((n) => n === 'producer_chat-summary')).toHaveLength(1);
    const second = chats.at(-1);
    expect(second?.history.slice(0, first?.history.length)).toEqual(first?.history);
  });
});
