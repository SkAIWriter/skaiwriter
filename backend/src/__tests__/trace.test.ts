import { describe, expect, it } from 'vitest';
import { costSummary, readModelCalls, recordLlmCall, type TraceSink } from '../trace/tracer';
import { ALL_FIELDS, tempWorkspace } from './helpers';

/** Review fault 4 (2026-12-05): one bad trace line made every cost computation, and so every model call, fail. */
describe('the trace', () => {
  it('skips lines that are not spans instead of failing, and still prices the rest', async () => {
    const t = tempWorkspace();
    try {
      const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
      const call = { traceId: 't1', agent: 'drafter', purpose: 'draft', provider: 'anthropic', requestModel: 'claude-opus-5-5', responseModel: 'claude-opus-5-5', startMs: 1, endMs: 2, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0 };
      await recordLlmCall(store, call);
      const before = await costSummary(store, await store.readMeta());
      // A write cut off by a crash, a hand edit, and valid JSON that is not a span.
      await store.appendTrace('trace/spans.jsonl', '{"traceId":"t2","spanId":"x","attri');
      await store.appendTrace('trace/spans.jsonl', 'not json at all');
      await store.appendTrace('trace/spans.jsonl', '{"hello":"world"}');
      await recordLlmCall(store, { ...call, traceId: 't3' });
      const sink: TraceSink = store;
      const after = await costSummary(sink, await store.readMeta());
      expect(after.totalUsd).toBeCloseTo(before.totalUsd * 2, 10);
      expect((await readModelCalls(sink)).map((c) => c.agent)).toEqual(['drafter', 'drafter']);
    } finally {
      t.cleanup();
    }
  });
});
