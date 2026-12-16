import { beforeEach, describe, expect, it, vi } from 'vitest';

/** A scripted Gemini SDK: records what is cached and what each call sends. */
const sdk = vi.hoisted(() => ({
  created: [] as { model: string; config: { systemInstruction?: string; ttl?: string } }[],
  calls: [] as { contents: { parts: { text?: string }[] }[]; config: { cachedContent?: string; systemInstruction?: string } }[],
  refuseCache: false,
  noCaching: false,
  cacheGone: false,
}));
vi.mock('@google/genai', () => ({
  ThinkingLevel: { LOW: 'LOW', MEDIUM: 'MEDIUM', HIGH: 'HIGH' },
  GoogleGenAI: class {
    caches = {
      create: async (params: (typeof sdk.created)[number]) => {
        sdk.created.push(params);
        // Like the service, making a cache takes a moment; calls made meanwhile must wait for it.
        await new Promise((r) => setTimeout(r, 10));
        if (sdk.noCaching) throw Object.assign(new Error('{"error":{"message":"","code":404,"status":"Not Found"}}'), { status: 404 });
        if (sdk.refuseCache) throw Object.assign(new Error('Cached content is too small'), { status: 400 });
        return { name: `cachedContents/c${sdk.created.length}` };
      },
      update: async () => ({}),
    };
    models = {
      generateContent: async (params: (typeof sdk.calls)[number]) => {
        sdk.calls.push(params);
        if (params.config.cachedContent && sdk.cacheGone) throw Object.assign(new Error('CachedContent not found'), { status: 404 });
        const cached = params.config.cachedContent ? 9000 : 0;
        return { text: 'ok', modelVersion: 'gemini-test', candidates: [{ finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 9100, candidatesTokenCount: 5, cachedContentTokenCount: cached } };
      },
    };
  },
}));

import { GeminiProvider, MIN_CACHED_CHARS } from '../providers/llm/gemini';

const CONVENTIONS = 'The conventions every agent follows.';
const MATERIAL = `## The project\n\n${'A fact about the story. '.repeat(Math.ceil(MIN_CACHED_CHARS / 24))}`;
const request = (role: string, brief: string) => ({ model: 'gemini-test', system: [CONVENTIONS, MATERIAL, role], messages: [{ role: 'user' as const, content: brief }], maxTokens: 100 });

beforeEach(() => {
  sdk.created.length = 0;
  sdk.calls.length = 0;
  sdk.refuseCache = false;
  sdk.noCaching = false;
  sdk.cacheGone = false;
});

describe('the Gemini adapter', () => {
  it('stores the shared material once, and calls made together, by different agents, all read it', async () => {
    const provider = new GeminiProvider('test');
    const replies = await Promise.all([provider.complete(request('You are the Audience.', 'Check chapter 1.')), provider.complete(request('You are a drafter.', 'Write chapter 2.'))]);
    // One cache for both, holding everything but each agent's own role.
    expect(sdk.created).toHaveLength(1);
    expect(sdk.created[0]?.config.systemInstruction).toBe(`${CONVENTIONS}\n\n${MATERIAL}`);
    expect(sdk.calls.map((c) => c.config.cachedContent)).toEqual(['cachedContents/c1', 'cachedContents/c1']);
    // A call that names a cache may carry no system instruction, so the role heads the message.
    expect(sdk.calls.every((c) => c.config.systemInstruction === undefined)).toBe(true);
    expect(sdk.calls.map((c) => c.contents[0]?.parts.at(-1)?.text).sort()).toEqual(['You are a drafter.\n\nWrite chapter 2.', 'You are the Audience.\n\nCheck chapter 1.']);
    expect(replies[0]?.usage).toMatchObject({ inputTokens: 9100, cacheReadTokens: 9000 });
    // A later call with the same material reuses it.
    await provider.complete(request('You are the Audience.', 'Check chapter 3.'));
    expect(sdk.created).toHaveLength(1);
  });

  it('sends a short prompt as it is, with the whole system prompt as the system instruction', async () => {
    await new GeminiProvider('test').complete({ model: 'gemini-test', system: [CONVENTIONS, 'You are the Audience.'], messages: [{ role: 'user', content: 'Hello.' }], maxTokens: 100 });
    expect(sdk.created).toHaveLength(0);
    expect(sdk.calls[0]?.config).toMatchObject({ systemInstruction: `${CONVENTIONS}\n\nYou are the Audience.` });
    expect(sdk.calls[0]?.contents[0]?.parts.at(-1)?.text).toBe('Hello.');
  });

  it('sends the call whole when Gemini will not make a cache, and does not ask again for that material', async () => {
    sdk.refuseCache = true;
    const provider = new GeminiProvider('test');
    await provider.complete(request('You are the Audience.', 'Check chapter 1.'));
    await provider.complete(request('You are the Audience.', 'Check chapter 2.'));
    expect(sdk.created).toHaveLength(1);
    expect(sdk.calls.map((c) => c.config.cachedContent)).toEqual([undefined, undefined]);
    expect(sdk.calls[1]?.config.systemInstruction).toBe(`${CONVENTIONS}\n\n${MATERIAL}\n\nYou are the Audience.`);
    expect(sdk.calls[1]?.contents[0]?.parts.at(-1)?.text).toBe('Check chapter 2.');
  });

  it('asks a model that has no caching once, whatever the material, and sends every call whole', async () => {
    sdk.noCaching = true;
    const provider = new GeminiProvider('test');
    await provider.complete(request('You are the Audience.', 'Check chapter 1.'));
    await provider.complete({ ...request('You are the Audience.', 'Check chapter 2.'), system: [CONVENTIONS, `${MATERIAL} And one more.`, 'You are the Audience.'] });
    expect(sdk.created).toHaveLength(1);
    expect(sdk.calls.map((c) => c.config.cachedContent)).toEqual([undefined, undefined]);
    // Another model is still asked.
    await provider.complete({ ...request('You are the Audience.', 'Check chapter 3.'), model: 'gemini-other' });
    expect(sdk.created).toHaveLength(2);
  });

  it('sends the call whole, once, when its cache is gone by the time it is used', async () => {
    sdk.cacheGone = true;
    const reply = await new GeminiProvider('test').complete(request('You are the Audience.', 'Check chapter 1.'));
    expect(sdk.calls.map((c) => c.config.cachedContent)).toEqual(['cachedContents/c1', undefined]);
    expect(reply.text).toBe('ok');
  });
});
