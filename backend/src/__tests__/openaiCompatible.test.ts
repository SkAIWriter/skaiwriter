import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { OpenAiCompatibleProvider } from '../providers/llm/openaiCompatible';
import { LlmTruncatedError } from '../providers/llm/types';

/** A host that speaks the OpenAI stream format: it answers every request with the chunks given. */
let server: http.Server | null = null;
const requests: Record<string, unknown>[] = [];

async function host(chunks: Record<string, unknown>[]): Promise<string> {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      requests.push(JSON.parse(body) as Record<string, unknown>);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const c of chunks) res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 0, model: 'test-model', ...c })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

afterEach(() => {
  server?.close();
  server = null;
  requests.length = 0;
});

const request = { model: 'test-model', system: ['You write.'], messages: [{ role: 'user' as const, content: 'Write the chapter.' }], maxTokens: 100 };

describe('the OpenAI-compatible adapter (OpenAI, Grok, other hosts)', () => {
  it('asks for the reply as a stream, so a long chapter never waits on response headers, and gathers it', async () => {
    const baseUrl = await host([
      { choices: [{ index: 0, delta: { role: 'assistant', content: 'Once ' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: { content: 'upon a time.' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      { choices: [], usage: { prompt_tokens: 900, completion_tokens: 12, total_tokens: 912, prompt_tokens_details: { cached_tokens: 800 } } },
    ]);
    const reply = await new OpenAiCompatibleProvider({ id: 'xai', apiKey: 'test', baseUrl }).complete(request);
    expect(requests[0]).toMatchObject({ stream: true, stream_options: { include_usage: true } });
    expect(reply).toMatchObject({ text: 'Once upon a time.', model: 'test-model', stopReason: 'stop', usage: { inputTokens: 900, outputTokens: 12, cacheReadTokens: 800 } });
  });

  it('keeps what arrived of a reply cut off at the token limit', async () => {
    const baseUrl = await host([
      { choices: [{ index: 0, delta: { content: 'Half a ch' }, finish_reason: null }] },
      { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] },
    ]);
    const cut = await new OpenAiCompatibleProvider({ id: 'xai', apiKey: 'test', baseUrl }).complete(request).catch((e: unknown) => e);
    expect(cut).toBeInstanceOf(LlmTruncatedError);
    expect((cut as LlmTruncatedError).partial).toBe('Half a ch');
  });
});
