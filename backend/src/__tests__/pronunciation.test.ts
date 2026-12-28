import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeProjectId } from '@skai/shared';
import type { NarrationGuide, PronunciationHint } from '../providers/tts';
import { ALL_FIELDS, FakeProvider, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown, mode: 'notes' as 'notes' | 'cases' | 'none', heard: [] as PronunciationHint[][], said: [] as string[] }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));
vi.mock('../providers/tts', () => ({
  ttsProvider: () => ({
    id: 'openai',
    label: 'Test voice',
    maxChars: 4000,
    model: 'test-model',
    voice: 'test-voice',
    pronunciation: fake.mode,
    listVoices: async () => [],
    synthesize: async (text: string, _voice: string, { hints }: NarrationGuide) => {
      fake.heard.push(hints);
      fake.said.push(text);
      return { audio: new Uint8Array([1]) };
    },
  }),
}));

const { buildServer } = await import('../server');
const { speak, estimateSpeech } = await import('../producer/speech');
const { readPronunciation, writePronunciation } = await import('../projects/pronunciation');
const { narration } = await import('../providers/tts/openai');

const RULE = { note: 'Every model in the story is named for a day of the week and said as that day.', term: '', sayAs: '' };
const CASE = { note: 'Said like the day of the week.', term: 'Zorbday', sayAs: 'Thursday' };

let cleanup = () => {};
afterEach(() => cleanup());

describe('read-aloud pronunciation', () => {
  it('keeps the notes the author gives the Producer and feeds them to every read-aloud call', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const path = await t.workspace.createProject('', ALL_FIELDS);
    const store = t.workspace.project(path);
    const app = buildServer(t.workspace);
    fake.provider = new FakeProvider({
      producer_chat: () => ({ reply: 'Noted.', intents: [], pronunciation: { changed: true, notes: [RULE, CASE] } }),
    });

    const turn = await app.inject({ method: 'POST', url: `/api/projects/${encodeProjectId(path)}/chat`, payload: { text: 'say the model names as days' } });
    expect(turn.statusCode).toBe(200);
    // Notes are not story changes: no intent, and nothing waits for a merge.
    expect(turn.json().intents).toEqual([]);
    expect(await readPronunciation(store)).toEqual([RULE, CASE]);

    fake.mode = 'notes';
    fake.heard = [];
    const first = await speak(store, 'Zorbday woke.');
    // The general rule goes as an instruction; the one name is written the way it is said.
    expect(fake.heard).toEqual([[RULE]]);
    expect(fake.said).toEqual(['Thursday woke.']);
    expect((await estimateSpeech(store, 'Zorbday woke.')).pronunciationUsed).toBe(2);

    // A dictionary-only service gets the concrete cases, and is told which notes it can't follow.
    fake.mode = 'cases';
    fake.heard = [];
    await speak(store, 'Zorbday woke.');
    expect(fake.heard).toEqual([[CASE]]);
    expect(fake.said.at(-1)).toBe('Zorbday woke.');
    const e = await estimateSpeech(store, 'Zorbday woke.');
    expect([e.pronunciationUsed, e.pronunciationIgnored]).toEqual([1, 1]);

    // Changing the notes makes new audio; the old audio is not reused.
    fake.mode = 'notes';
    fake.provider = new FakeProvider({ producer_chat: () => ({ reply: 'Changed.', intents: [], pronunciation: { changed: true, notes: [RULE] } }) });
    await app.inject({ method: 'POST', url: `/api/projects/${encodeProjectId(path)}/chat`, payload: { text: 'drop the Zorbday note' } });
    fake.heard = [];
    const second = await speak(store, 'Zorbday woke.');
    expect(fake.heard).toEqual([[RULE]]);
    expect(second.path).not.toBe(first.path);
    // A note for one name leaves text without that name as it was made.
    fake.heard = [];
    await speak(store, 'Nobody woke.');
    await writePronunciation(store, [RULE, CASE]);
    await speak(store, 'Nobody woke.');
    expect(fake.heard).toHaveLength(1);
    await writePronunciation(store, [RULE]);

    // A turn that says nothing about pronunciation leaves the list alone.
    fake.provider = new FakeProvider({ producer_chat: () => ({ reply: 'Hi.', intents: [] }) });
    await app.inject({ method: 'POST', url: `/api/projects/${encodeProjectId(path)}/chat`, payload: { text: 'hello' } });
    expect(await readPronunciation(store)).toEqual([RULE]);
  });

  it('gives OpenAI the style and the notes as narrator instructions', () => {
    const bare = narration({ style: '', hints: [] });
    expect(bare).toContain('word for word');
    expect(bare).not.toContain('Pronounce');
    expect(bare).not.toContain('How the author wants it read');
    const text = narration({ style: 'Dry and slow.', hints: [RULE, CASE] });
    expect(text).toContain('Dry and slow.');
    expect(text).toContain(RULE.note);
    expect(text).toContain('"Zorbday" is said "Thursday"');
  });
});
