import { afterEach, describe, expect, it, vi } from 'vitest';
import { bookAudioJob, estimateSpeech, readAudio, speak, startBookAudio } from '../producer/speech';
import { chunkText, speakableText } from '../producer/speechText';
import { makeDerivative } from '../producer/derivative';
import { listAgents } from '../agents/definitions';
import { listRegressionCases, addRegressionCase } from '../agents/regression';
import { ALL_FIELDS, FakeProvider, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown, spoken: [] as string[], voices: [] as string[], failAfter: Infinity, mp3: false }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));
vi.mock('../providers/tts', () => ({
  ttsProvider: () => ({
    id: 'elevenlabs',
    label: 'ElevenLabs',
    maxChars: 4500,
    model: 'test-model',
    voice: 'test-voice',
    pronunciation: 'notes',
    listVoices: async () => [{ id: 'test-voice', name: 'Test' }, { id: 'other-voice', name: 'Other' }],
    synthesize: async (text: string, voice: string) => {
      if (fake.spoken.length >= fake.failAfter) throw new Error('speech service down');
      fake.spoken.push(text);
      fake.voices.push(voice);
      // One MPEG-2 Layer III frame header when the test wants real-looking speech.
      return { audio: fake.mp3 ? new Uint8Array([0xff, 0xf3, 0xc4, 0xc4, 0, 0, 0, 0]) : new Uint8Array([1, 2, 3]) };
    },
  }),
}));

let cleanup = () => {};
afterEach(() => cleanup());

describe('read-aloud', () => {
  it('reads prose, not markup, in chunks, and never pays twice for the same text', async () => {
    expect(speakableText('# Chapter 1\n\n*Sherry* went to the [beach](http://x).')).toBe('Chapter 1\n\nSherry went to the beach.');
    const long = Array.from({ length: 30 }, (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`).join('\n\n');
    const chunks = chunkText(long, 1000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.length <= 1000)).toBe(true);

    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    fake.spoken = [];
    const first = await speak(store, 'Sherry went to the beach.');
    const second = await speak(store, 'Sherry went to the beach.');
    expect([...first.audio]).toEqual([1, 2, 3]);
    expect([...second.audio]).toEqual([1, 2, 3]);
    expect(fake.spoken).toHaveLength(1);
    // Another voice is new audio, made once and then cached under that voice.
    fake.voices = [];
    await speak(store, 'Sherry went to the beach.', { voice: 'other-voice' });
    await speak(store, 'Sherry went to the beach.', { voice: 'other-voice' });
    expect(fake.voices).toEqual(['other-voice']);
    expect((await estimateSpeech(store, 'Sherry went to the beach.', { voice: 'other-voice' })).cached).toBe(true);

    // Audio gets a readable name, and only the audio folder is served.
    await speak(store, 'A new line.', { voice: 'test-voice', name: 'chapter-01.md' });
    const saved = (await store.listFiles('assistant/audio')).find((f) => f.includes('chapter-01-test-voice-'));
    expect(saved).toBeDefined();
    expect([...(await readAudio(store, saved ?? ''))]).toEqual([1, 2, 3]);
    await expect(readAudio(store, 'project.json')).rejects.toThrow();
    await expect(readAudio(store, 'assistant/audio/../../project.json')).rejects.toThrow();
    expect(await store.read('trace/spans.jsonl')).toContain('"skai.tts.characters"');
  });
});

describe('the whole book aloud', () => {
  it('reads every chapter in order into one file, in the background, and resumes without paying twice', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const para = (ch: string, i: number) => `${ch} paragraph ${i}. ${'word '.repeat(150)}`;
    await store.writeVersion(1, {
      'draft/chapter-02.md': Array.from({ length: 12 }, (_, i) => para('Two', i)).join('\n\n'),
      'draft/chapter-01.md': Array.from({ length: 12 }, (_, i) => para('One', i)).join('\n\n'),
    });
    const waitFor = async () => {
      for (let i = 0; i < 200 && (await bookAudioJob(store))?.status === 'running'; i++) await new Promise((r) => setTimeout(r, 5));
      return bookAudioJob(store);
    };

    // The service fails partway through.
    fake.mp3 = true;
    fake.spoken = [];
    fake.failAfter = 2;
    await startBookAudio(store);
    const failed = await waitFor();
    expect(failed?.status).toBe('failed');
    const paid = fake.spoken.length;

    // A second try reads only what is missing, and joins the chapters in order.
    fake.failAfter = Infinity;
    await startBookAudio(store);
    const job = await waitFor();
    expect(job?.status).toBe('done');
    expect(job?.done).toBe(job?.total);
    // Across both tries, every chunk was paid for exactly once.
    expect(new Set(fake.spoken).size).toBe(job?.total);
    expect(fake.spoken.length).toBe(job?.total);
    expect(paid).toBeGreaterThan(0);
    expect(fake.spoken.findIndex((s) => s.includes('One paragraph 0'))).toBeGreaterThanOrEqual(0);
    expect(job?.path).toMatch(/^assistant\/audio\/The-Furnace-v0001-test-voice-.*\.mp3$/);
    // Chapters are read separately, with three seconds of silence between them (125 frames of 384 bytes), and half a second (21) between pieces.
    expect(fake.spoken.some((c) => c.includes('One paragraph') && c.includes('Two paragraph'))).toBe(false);
    expect((await readAudio(store, job?.path ?? '')).length).toBe(8 * (job?.total ?? 0) + (125 + 21 * ((job?.total ?? 0) - 2)) * 384);
    fake.mp3 = false;
  });
});

describe('derivatives', () => {
  it('writes a one-off stamped with its source version', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    await store.writeVersion(3, { 'draft/ch1.md': 'Sherry went to the beach.' });
    fake.provider = new FakeProvider({ drafter_derivative: () => ({ title: 'The Furnace', content: 'A woman, a beach, a burn.' }) });
    const { path } = await makeDerivative(store, 'blurb', 'Keep it under 50 words.');
    expect(path).toMatch(/^output\/derived\/.*blurb-v3\.md$/);
    const text = await store.read(path);
    expect(text).toContain('derived from v0003');
    expect(text).toContain('A woman, a beach, a burn.');
  });
});

describe('agent import', () => {
  it('copies an agent with its coaching and regression cases, and records its origin', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const sourceId = await t.workspace.createProject('', { workingTitle: 'Source' });
    const targetId = await t.workspace.createProject('', { workingTitle: 'Target' });
    const source = t.workspace.project(sourceId);
    await source.writeAssistant('assistant/agents/humor.md', '---\nname: humor\nobjective: Find what is funny.\nprovider: anthropic\nmaxTokens: 4000\nrole: critic\n---\nBe funny.');
    await source.writeAssistant('assistant/coaching/humor.md', '# Coaching\n\n- Understatement beats slapstick.\n');
    await addRegressionCase(source, 'humor', 'Make a funeral scene lightly funny.', 'Humor through understatement.', 'author/chat/x.md');

    const imported = await t.workspace.importAgents(targetId, sourceId, ['humor', 'drafter']);
    expect(imported).toEqual(['humor', 'drafter-2']);
    const target = t.workspace.project(targetId);
    const humor = (await listAgents(target)).find((a) => a.name === 'humor');
    expect(humor?.importedFrom).toBe('Source/humor');
    expect(await target.read('assistant/coaching/humor.md')).toContain('Understatement');
    expect(await listRegressionCases(target, 'humor')).toHaveLength(1);

    // A copy, not a link: coaching the import leaves the source alone.
    await target.writeAssistant('assistant/coaching/humor.md', '# Coaching\n\n- Changed.\n');
    expect(await source.read('assistant/coaching/humor.md')).toContain('Understatement');
  });
});
