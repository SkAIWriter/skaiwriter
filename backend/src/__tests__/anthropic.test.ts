import { describe, expect, it, vi } from 'vitest';

/** A scripted Anthropic SDK: records each request and streams only when the test says so. */
const sdk = vi.hoisted(() => ({
  requests: [] as Record<string, unknown>[],
  gates: [] as (() => void)[],
  usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 9000, cache_creation_input_tokens: 0 },
}));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    beta = {
      messages: {
        stream: (params: Record<string, unknown>, options?: { signal?: AbortSignal }) => {
          sdk.requests.push(params);
          const listeners: ((event: { type: string }) => void)[] = [];
          let open = () => {};
          const opened = new Promise<void>((r) => {
            open = r;
          });
          sdk.gates.push(() => {
            listeners.forEach((l) => l({ type: 'message_start' }));
            open();
          });
          return {
            on: (_: string, l: (event: { type: string }) => void) => listeners.push(l),
            finalMessage: async () => {
              // Like the SDK, an aborted stream rejects instead of waiting forever.
              await Promise.race([
                opened,
                new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('Request was aborted.'), { name: 'AbortError' })))),
              ]);
              return { model: params.model, stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }], usage: sdk.usage };
            },
          };
        },
      },
    };
  },
}));

const { AnthropicProvider } = await import('../providers/llm/anthropic');
const { usdFor } = await import('../trace/prices');

const request = (role: string) => ({
  model: 'claude-opus-5-5',
  system: ['conventions', 'shared project material', role],
  messages: [
    { role: 'user' as const, content: 'earlier turn' },
    { role: 'assistant' as const, content: 'earlier reply' },
    { role: 'user' as const, content: 'the task' },
  ],
  maxTokens: 1000,
});

describe('Claude prompt caching', () => {
  it('marks each system segment and the conversation so far, and counts the whole prompt as input', async () => {
    sdk.requests = [];
    sdk.gates = [];
    const p = new AnthropicProvider('k');
    const call = p.complete(request('role A'));
    await vi.waitFor(() => expect(sdk.gates).toHaveLength(1));
    sdk.gates[0]?.();
    const res = await call;
    const sent = sdk.requests[0] as { system: { cache_control?: unknown }[]; messages: { content: { cache_control?: unknown }[] }[] };
    expect(sent.system.every((b) => b.cache_control)).toBe(true);
    expect(sent.messages.map((m) => Boolean(m.content[0]?.cache_control))).toEqual([false, true, false]);
    // input_tokens is only the uncached remainder; the whole prompt includes what the cache served.
    expect(res.usage).toEqual({ inputTokens: 9100, outputTokens: 50, cacheReadTokens: 9000, cacheWriteTokens: 0 });
  });

  it('leaves out an earlier turn with no text, which Claude would refuse, and marks the last one with text', async () => {
    sdk.requests = [];
    sdk.gates = [];
    const p = new AnthropicProvider('k');
    const req = request('role A');
    req.messages = [
      { role: 'user', content: 'look this up' },
      { role: 'assistant', content: 'I found it.' },
      { role: 'user', content: 'and this?' },
      { role: 'assistant', content: '' },
      { role: 'user', content: 'the task' },
    ];
    const call = p.complete(req);
    await vi.waitFor(() => expect(sdk.gates).toHaveLength(1));
    sdk.gates[0]?.();
    await call;
    const sent = sdk.requests[0] as { messages: { content: { text?: string; cache_control?: unknown }[] }[] };
    expect(sent.messages.map((m) => m.content[0]?.text)).toEqual(['look this up', 'I found it.', 'and this?', 'the task']);
    expect(sent.messages.map((m) => Boolean(m.content[0]?.cache_control))).toEqual([false, false, true, false]);
  });

  it("sends no structured-output schema, so agents with different schemas share the material's cache", async () => {
    sdk.requests = [];
    sdk.gates = [];
    const p = new AnthropicProvider('k');
    const schema = { type: 'object', properties: { a: { type: 'string' } }, required: ['a'], additionalProperties: false };
    const call = p.complete({ ...request('role A'), effort: 'high', json: { name: 'x_y', schema } });
    await vi.waitFor(() => expect(sdk.requests).toHaveLength(1));
    sdk.gates[0]?.();
    await call;
    expect(sdk.requests[0]?.output_config).toEqual({ effort: 'high' });
    // Thinking streams a summary, so a long think keeps data flowing instead of going quiet for minutes.
    expect(sdk.requests[0]?.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
  });

  it('holds a parallel call with the same shared material until the first starts streaming', async () => {
    sdk.requests = [];
    sdk.gates = [];
    const p = new AnthropicProvider('k');
    const first = p.complete(request('role A'));
    const second = p.complete(request('role B'));
    await vi.waitFor(() => expect(sdk.requests).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    // The second waits: it would otherwise pay full price for the same prefix.
    expect(sdk.requests).toHaveLength(1);
    sdk.gates[0]?.();
    await vi.waitFor(() => expect(sdk.requests).toHaveLength(2));
    sdk.gates[1]?.();
    await Promise.all([first, second]);
  });

  it('prices cache reads and writes at their own rates', () => {
    const opus = { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 };
    // 10,000 prompt tokens: 6,000 read, 3,000 written, 1,000 fresh; 500 out.
    expect(usdFor(opus, 10_000, 500, 6_000, 3_000)).toBeCloseTo((1000 * 4 + 6000 * 0.2 + 3000 * 5 + 500 * 20) / 1e6, 10);
  });

  it('ends a call whose stream goes silent, with what it had done, so the run can try again', async () => {
    sdk.requests = [];
    sdk.gates = [];
    vi.useFakeTimers();
    try {
      const p = new AnthropicProvider('k');
      const call = p.complete({ ...request('role A'), model: 'claude-sonnet-5-5' });
      const failed = expect(call).rejects.toThrow(/claude-sonnet-5-5 stopped sending anything for 4 minutes, so the call was ended \(after 2\d\d s: 0 stream events/);
      await vi.advanceTimersByTimeAsync(4 * 60_000 + 20_000);
      await failed;
      const { LlmConnectionError } = await import('../providers/llm/types');
      await expect(call).rejects.toBeInstanceOf(LlmConnectionError);
    } finally {
      vi.useRealTimers();
    }
  });
});
