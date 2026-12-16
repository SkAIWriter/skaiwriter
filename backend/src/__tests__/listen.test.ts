import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeProjectId, type ListenEstimate, type ListenStarted, type ListenState } from '@skai/shared';
import { buildServer } from '../server';
import { readPending } from '../changesets/service';
import { readProvenance } from '../changesets/provenance';
import { passagesOf } from '../producer/listen';
import { translate } from '../providers/realtime/openai';
import type { RealtimeControl, RealtimeEvent, RealtimeSessionConfig } from '../providers/realtime';
import { ALL_FIELDS, FakeProvider, promptOf, tempWorkspace, type Responder, actNow, mergeAndAccept, mergeNow } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown, realtime: null as unknown }));

vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));
vi.mock('../providers/realtime', () => ({ realtimeProvider: () => fake.realtime }));
vi.mock('../providers/tts', () => ({
  ttsProvider: () => ({ id: 'openai', label: 'OpenAI', model: 'gpt-4o-mini-tts', voice: 'marin', maxChars: 4000, pronunciation: 'notes', listVoices: async () => [], synthesize: async () => new Uint8Array([1]) }),
}));

/** A hundred words, so each test paragraph is a passage of its own. */
const PAD = ' The sea went on.'.repeat(25);
// Passage 1 takes the heading; passage 3 joins a short paragraph to the next; the short tail joins passage 4.
const CHAPTER = `# One\n\nIt was cold.${PAD}\n\nJane heard the radio in Chicago.${PAD}\n\nTom spoke to her, plain and quick.\n\nHe left.${PAD}\n\nShe turned it off.${PAD}\n\nNight came.`;

/** A realtime call the test drives by hand: it records what the backend sent and plays events in. */
class FakeCall implements RealtimeControl {
  sent: { kind: string; value?: string; callId?: string }[] = [];
  hungUp = false;
  config: RealtimeSessionConfig | null = null;
  private listener: ((e: RealtimeEvent) => void) | null = null;
  onEvent(l: (e: RealtimeEvent) => void) {
    this.listener = l;
  }
  toolResult(callId: string, output: string) {
    this.sent.push({ kind: 'tool', callId, value: output });
  }
  inform(text: string) {
    this.sent.push({ kind: 'inform', value: text });
  }
  respond() {
    this.sent.push({ kind: 'respond' });
  }
  async hangup() {
    this.hungUp = true;
  }
  play(e: RealtimeEvent) {
    this.listener?.(e);
  }
}

const NO_USAGE = { textIn: 0, audioIn: 0, cachedTextIn: 0, cachedAudioIn: 0, textOut: 0, audioOut: 0 };
let drafts = 0;
const responders: Record<string, Responder> = {
  producer_chat: () => ({ reply: 'Noted.', intents: [{ summary: 'Write chapter one', detail: 'Jane and the radio.', verbatim: [] }], requestMerge: false }),
  // A second merge changes the chapter, so it makes a new version.
  drafter_draft: () => ({ files: [{ path: 'chapter-01.md', content: drafts++ ? `${CHAPTER}\n\nThe end.` : CHAPTER, intentIds: [], rewritesVerbatim: [] }], rebuttals: [], notes: '' }),
  'continuity_sauce-update': () => ({ files: [{ path: 'world.md', content: '# World\n', intentIds: [] }], questions: [], notes: '' }),
  continuity_check: () => ({ findings: [], prior: [] }),
  audience_check: () => ({ findings: [], prior: [] }),
  'producer_merge-summary': () => ({ summary: 'Done.', decisions: [], questions: [] }),
  'producer_listen-question': () => ({ answer: 'Not yet; the draft has not shown it.' }),
};

let call: FakeCall;
let cleanup = () => {};
beforeEach(() => {
  drafts = 0;
  fake.provider = new FakeProvider(responders);
  call = new FakeCall();
  fake.realtime = {
    id: 'openai',
    model: 'gpt-realtime-2.1',
    transcriptionModel: 'gpt-transcribe',
    connect: async (_sdp: string, config: RealtimeSessionConfig) => {
      call.config = config;
      return { answerSdp: 'v=0 answer', control: call };
    },
  };
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

const tick = () => new Promise((r) => setTimeout(r, 30));
/** Wait for the session's asynchronous work (file writes, the Producer's answer) to settle. */
async function until(check: () => boolean | Promise<boolean>) {
  for (let i = 0; i < 100 && !(await check()); i++) await tick();
}

async function setup() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  const path = await t.workspace.createProject('', ALL_FIELDS);
  const pid = encodeProjectId(path);
  await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'Write chapter one.' } });
  await mergeAndAccept(t.workspace.project(path));
  const file = 'output/v0001/draft/chapter-01.md';
  const start = async (limitUsd = 2) => {
    const res = await app.inject({ method: 'POST', url: `/api/projects/${pid}/listen`, payload: { path: file, sdp: 'v=0 offer', limitUsd, confirmed: true } });
    expect(res.statusCode).toBe(200);
    return res.json<ListenStarted>();
  };
  const state = async (sid: string) => (await app.inject({ method: 'GET', url: `/api/projects/${pid}/listen/${sid}` })).json<ListenState>();
  return { app, pid, path, store: t.workspace.project(path), file, start, state };
}

describe('listen and edit', () => {
  it('joins paragraphs into passages of at least a hundred words', () => {
    const passages = passagesOf(CHAPTER);
    expect(passages).toHaveLength(4);
    expect(passages[0]).toMatch(/^One\n\nIt was cold\./);
    expect(passages[1]).toMatch(/^Jane heard the radio in Chicago\./);
    expect(passages[2]).toMatch(/^Tom spoke to her, plain and quick\.\n\nHe left\./);
    expect(passages[3]).toMatch(/^She turned it off\.[^]*\n\nNight came\.$/);
    // Words, not spaces: languages written without spaces count too.
    expect(passagesOf('东京的天气很好。我们去公园散步吧。', 5)).toHaveLength(1);
    expect(passagesOf('东京的天气很好。\n\n我们去公园散步吧。', 3)).toHaveLength(2);
  });

  it('turns spoken notes into anchored intents, answers questions, and follows the author', async () => {
    const { app, pid, store, file, start, state } = await setup();

    const est = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/listen/estimate`, payload: { path: file } })).json<ListenEstimate>();
    expect(est).toMatchObject({ version: 1, passages: 4, model: 'openai/gpt-realtime-2.1' });
    expect(est.conversationUsdPerMinute).toBeGreaterThan(0);

    const started = await start();
    expect(started.sdp).toBe('v=0 answer');
    expect(started.state.command).toEqual({ seq: 1, action: 'play', passage: 1 });
    expect(call.config?.instructions).toContain('[2] Jane heard the radio in Chicago.');
    expect(call.config?.tools.map((t) => t.name)).toEqual(['add_note', 'ask_story', 'continue_reading', 'read_passage', 'end_session']);
    const sid = started.sessionId;
    const narrate = (event: string, passage: number) => app.inject({ method: 'POST', url: `/api/projects/${pid}/listen/${sid}/narration`, payload: { event, passage } });

    // Narration reaches passage 2; the author speaks over it, so it pauses.
    await narrate('started', 2);
    expect(call.sent.at(-1)).toEqual({ kind: 'inform', value: 'The narrator is reading passage 2.' });
    call.play({ type: 'speech-started' });
    await tick();
    expect((await state(sid)).command).toMatchObject({ action: 'pause', passage: 2 });
    await narrate('paused', 2);

    // A note: the model calls the tool before the transcript arrives; the note waits for it.
    call.play({ type: 'user-turn', itemId: 'item1' });
    call.play({ type: 'tool-call', callId: 'c1', name: 'add_note', args: JSON.stringify({ note: 'Change Chicago to New York', passage: 2, exact: ['New York'] }) });
    call.play({ type: 'user-transcript', itemId: 'item1', text: 'Change Chicago to New York.', usage: { seconds: 2, inputTokens: 0, outputTokens: 0 } });
    call.play({ type: 'response-done', usage: { ...NO_USAGE, audioIn: 100, audioOut: 50 }, failed: null });
    await until(() => call.sent.at(-1)?.kind === 'respond');
    const cs = await readPending(store);
    const intent = cs?.intents.find((i) => i.source === 'voice');
    expect(intent).toMatchObject({ summary: 'Change Chicago to New York', verbatim: ['New York'], model: 'openai/gpt-realtime-2.1', anchor: { path: 'draft/chapter-01.md', version: 1, passage: 2, excerpt: expect.stringMatching(/^Jane heard the radio in Chicago\. The sea went on\./) as unknown as string } });
    expect(intent?.path).toBe('output/v0001/draft/chapter-01.md');
    expect(intent?.authorRef).toMatch(/^author\/voice\//);
    expect(await store.read(intent?.authorRef ?? '')).toBe('Change Chicago to New York.\n');
    expect(call.sent.filter((s) => s.kind === 'tool').at(-1)?.callId).toBe('c1');
    // The note's confirmation is spoken.
    expect(call.sent.at(-1)).toEqual({ kind: 'respond' });
    let s = await state(sid);
    expect(s.notes).toEqual([{ intentId: intent?.id, passage: 2, summary: 'Change Chicago to New York', heard: 'Change Chicago to New York.' }]);
    expect(s.costUsd).toBeGreaterThan(0);

    // A question goes to the Producer with the draft up to this passage, never past it.
    call.play({ type: 'tool-call', callId: 'c2', name: 'ask_story', args: JSON.stringify({ question: 'Does she know about the promotion yet?' }) });
    call.play({ type: 'response-done', usage: NO_USAGE, failed: null });
    await until(async () => (await state(sid)).answers.length > 0 && call.sent.at(-1)?.kind === 'respond');
    const asked = (fake.provider as FakeProvider).calls.find((c) => c.json?.name === 'producer_listen-question');
    expect(promptOf(asked)).toContain('Jane heard the radio in Chicago.');
    expect(promptOf(asked)).not.toContain('She turned it off.');
    s = await state(sid);
    expect(s.answers).toEqual([{ passage: 2, question: 'Does she know about the promotion yet?', answer: 'Not yet; the draft has not shown it.' }]);
    expect(call.sent.at(-1)).toEqual({ kind: 'respond' });

    // "Continue" resumes the interrupted passage, silently.
    call.play({ type: 'tool-call', callId: 'c3', name: 'continue_reading', args: '{}' });
    call.play({ type: 'response-done', usage: NO_USAGE, failed: null });
    await tick();
    expect((await state(sid)).command).toMatchObject({ action: 'resume', passage: 2 });
    expect(call.sent.at(-1)?.kind).toBe('tool');

    // Once a passage is finished, the Continue button moves on; Back goes back.
    await narrate('finished', 2);
    let cmd = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/listen/${sid}/command`, payload: { action: 'continue' } })).json<ListenState>();
    expect(cmd.command).toMatchObject({ action: 'play', passage: 3 });
    cmd = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/listen/${sid}/command`, payload: { action: 'back' } })).json<ListenState>();
    expect(cmd.command).toMatchObject({ action: 'play', passage: 2 });

    // Ending by voice: the goodbye plays, then the call closes and a summary is kept.
    // The model ended without a word, so it is asked for its goodbye first.
    call.play({ type: 'tool-call', callId: 'c4', name: 'end_session', args: '{}' });
    call.play({ type: 'response-done', usage: NO_USAGE, failed: null });
    await until(() => call.sent.at(-1)?.kind === 'respond');
    expect(call.sent.at(-1)).toEqual({ kind: 'respond' });
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    call.play({ type: 'response-done', usage: { ...NO_USAGE, audioOut: 40 }, failed: null });
    // File writes need real time to pass; the goodbye delay needs fake time.
    for (let i = 0; i < 100 && !call.hungUp; i++) {
      await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(500);
    }
    vi.useRealTimers();
    await until(async () => (await store.listFiles('assistant/listen')).length > 0);
    s = await state(sid);
    expect(s).toMatchObject({ status: 'ended', endedReason: 'author', command: null });
    expect(call.hungUp).toBe(true);
    const summaries = await store.listFiles('assistant/listen');
    expect(summaries).toHaveLength(1);
    expect(await store.read(summaries[0] ?? '')).toContain('Change Chicago to New York');
  });

  it('ends at the session limit', async () => {
    const { start, state } = await setup();
    const { sessionId } = await start(0.01);
    call.play({ type: 'response-done', usage: { ...NO_USAGE, audioOut: 10_000 }, failed: null });
    await until(() => call.hungUp);
    expect(await state(sessionId)).toMatchObject({ status: 'ended', endedReason: 'limit' });
    expect(call.hungUp).toBe(true);
  });

  it('records spoken notes in provenance', async () => {
    const { store, start } = await setup();
    await start();
    call.play({ type: 'user-turn', itemId: 'i1' });
    call.play({ type: 'user-transcript', itemId: 'i1', text: 'Shorten that.', usage: { seconds: 1, inputTokens: 0, outputTokens: 0 } });
    call.play({ type: 'tool-call', callId: 'c1', name: 'add_note', args: JSON.stringify({ note: 'Shorten passage 2', passage: 2, exact: [] }) });
    call.play({ type: 'response-done', usage: NO_USAGE, failed: null });
    await until(async () => !!(await readPending(store))?.intents.some((i) => i.source === 'voice'));
    expect((await mergeNow(store)).state).toBe('approving');
    const drafted = (fake.provider as FakeProvider).calls.filter((c) => c.json?.name === 'drafter_draft').at(-1);
    expect(promptOf(drafted)).toContain('in the passage that begins: "Jane heard the radio in Chicago.');
    await actNow(store, { action: 'accept' });
    const v2 = await readProvenance(store, 2);
    expect(v2?.human.inputs).toEqual([expect.objectContaining({ kind: 'voice', readBy: 'openai/gpt-realtime-2.1' })]);
  });

  it("reads OpenAI's realtime events into the neutral shape", () => {
    expect(translate({ type: 'input_audio_buffer.speech_started' })).toEqual({ type: 'speech-started' });
    expect(translate({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'i', transcript: 'Hi', usage: { type: 'duration', seconds: 1.5 } })).toEqual({
      type: 'user-transcript',
      itemId: 'i',
      text: 'Hi',
      usage: { seconds: 1.5, inputTokens: 0, outputTokens: 0 },
    });
    expect(translate({ type: 'response.function_call_arguments.done', call_id: 'c', name: 'add_note', arguments: '{}' })).toEqual({ type: 'tool-call', callId: 'c', name: 'add_note', args: '{}' });
    const usage = { input_token_details: { text_tokens: 10, audio_tokens: 20, cached_tokens_details: { text_tokens: 5, audio_tokens: 6 } }, output_token_details: { text_tokens: 3, audio_tokens: 40 } };
    expect(translate({ type: 'response.done', response: { status: 'completed', usage } })).toEqual({
      type: 'response-done',
      usage: { textIn: 10, audioIn: 20, cachedTextIn: 5, cachedAudioIn: 6, textOut: 3, audioOut: 40 },
      failed: null,
    });
    expect(translate({ type: 'session.updated' })).toBeNull();
  });

  it('refuses an older version of a chapter', async () => {
    const { app, pid } = await setup();
    const res = await app.inject({ method: 'POST', url: `/api/projects/${pid}/listen/estimate`, payload: { path: 'output/v0002/draft/chapter-01.md' } });
    expect(res.statusCode).toBe(409);
  });
});
