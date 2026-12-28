import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { BUSY_WAITS_MS, runAgent } from '../agents/runner';
import { LlmRefusalError, LlmTruncatedError } from '../providers/llm/types';
import { costSummary } from '../trace/tracer';
import { awakeHolds } from '../providers/power';
import { ALL_FIELDS, FakeProvider, RawText, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: (_p: string, model: string) => ({ provider: fake.provider, model: model || 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

const searches = vi.hoisted(() => ({ queries: [] as string[] }));
vi.mock('../providers/search', () => ({
  isWebSearchConfigured: () => true,
  searchWeb: async (_sink: unknown, _trace: string, q: string) => {
    searches.queries.push(q);
    return { ok: true, durationMs: 1, results: [{ title: 'River otters', url: 'https://example.org/otters', snippet: 'River otters swim on their bellies; sea otters float on their backs.' }] };
  },
}));

let cleanup = () => {};
afterEach(() => cleanup());

describe('running an agent', () => {
  // Project N, 2026-12-13: the merge paused, its job let go of keep-awake, and the Mac slept while
  // other candidates' calls still ran. Each call now holds the computer awake until it ends.
  it('keeps the computer awake while a model call runs, outside any job too', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const before = awakeHolds();
    let during = -1;
    fake.provider = new FakeProvider({
      producer_chat: () => {
        during = awakeHolds();
        return { ok: true };
      },
    });
    await runAgent({ store, agent: 'producer', purpose: 'chat', traceId: 't', schema: z.object({ ok: z.boolean() }), brief: 'x' });
    expect(during).toBe(before + 1);
    expect(awakeHolds()).toBe(before);
  });

  it('asks for the agent\'s answer budget plus room to think, up to the provider ceiling', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const limits: number[] = [];
    fake.provider = new FakeProvider({
      producer_chat: (req) => {
        limits.push(req.maxTokens);
        return { ok: true };
      },
      'continuity_sauce-update': (req) => {
        limits.push(req.maxTokens);
        return { ok: true };
      },
    });
    await runAgent({ store, agent: 'producer', purpose: 'chat', traceId: 't', schema: z.object({ ok: z.boolean() }), brief: 'x' });
    await runAgent({ store, agent: 'continuity', purpose: 'sauce-update', traceId: 't', schema: z.object({ ok: z.boolean() }), brief: 'x' });
    // 16K answer + 64K thinking; 64K answer + 64K thinking is capped at the 128K ceiling.
    expect(limits).toEqual([80_000, 128_000]);
  });

  it('lets an agent read the files it asks for before it answers, and notes what it read', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const library = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`chapter-${String(i + 1).padStart(2, '0')}.md`, `Text of chapter ${i + 1}.`]));
    let taskPrompt = '';
    fake.provider = new FakeProvider({
      'drafter_read-files': () => ({ read: ['chapter-02.md', 'chapter-99.md', ...Object.keys(library)], why: 'The scene continues from chapter 2.' }),
      drafter_draft: (req) => {
        taskPrompt = req.messages.at(-1)?.content ?? '';
        return { ok: true };
      },
    });
    const out = await runAgent({ store, agent: 'drafter', purpose: 'draft', traceId: 't', runPath: 'assistant/runs/r', schema: z.object({ ok: z.boolean() }), brief: 'Edit chapter 3.', library });
    expect(out.output).toEqual({ ok: true });
    // It gets what it asked for, up to the limit, and is told what it could not have.
    expect(taskPrompt).toContain('### chapter-02.md\n\nText of chapter 2.');
    expect(taskPrompt).toContain('These are not files you can open: chapter-99.md.');
    expect(taskPrompt).toContain('not opened: chapter-13.md, chapter-14.md');
    expect(taskPrompt).not.toContain('Text of chapter 13.');
    expect(taskPrompt).toContain('Text of chapter 12.');
    const [saved] = await store.listFiles('assistant/runs/r');
    expect(await store.read(saved ?? 'missing')).toContain('Read: chapter-02.md, chapter-01.md');
  });

  it('opens every file when the task needs the whole book', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const library = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`section-${String(i + 1).padStart(2, '0')}.md`, `Text of section ${i + 1}.`]));
    let taskPrompt = '';
    fake.provider = new FakeProvider({
      'continuity_read-files': () => ({ all: true, read: [], why: 'A proofread of the whole book.' }),
      'continuity_sauce-update': (req) => {
        taskPrompt = req.messages.at(-1)?.content ?? '';
        return { ok: true };
      },
    });
    await runAgent({ store, agent: 'continuity', purpose: 'sauce-update', traceId: 't', runPath: 'assistant/runs/r', schema: z.object({ ok: z.boolean() }), brief: 'Proofread everything.', library });
    for (let i = 1; i <= 14; i++) expect(taskPrompt).toContain(`Text of section ${i}.`);
    expect(taskPrompt).not.toContain('not opened');
    const [saved] = await store.listFiles('assistant/runs/r');
    expect(await store.read(saved ?? 'missing')).toContain('Read: all 14 files');
  });

  it('waits for a busy service and asks again, a little longer each time, then gives up', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    // Only the waits are faked; file I/O runs for real, so time is moved on until the call settles.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let waited = 0;
    const settle = async <T>(p: Promise<T>): Promise<PromiseSettledResult<T>> => {
      waited = 0;
      let done: PromiseSettledResult<T> | null = null;
      void Promise.allSettled([p]).then(([r]) => {
        done = r ?? null;
      });
      // Given up on by the real clock: on a busy machine a count of faked seconds ran out before the file I/O was done.
      const deadline = Date.now() + 10_000;
      for (; !done && Date.now() < deadline; waited += 1000) {
        await new Promise((r) => setImmediate(r));
        await vi.advanceTimersByTimeAsync(1000);
      }
      return done ?? { status: 'rejected', reason: new Error('never settled') };
    };
    try {
      let tries = 0;
      fake.provider = new FakeProvider({
        audience_check: () => {
          tries += 1;
          if (tries < 3) throw Object.assign(new Error('This model is currently experiencing high demand.'), { status: 503 });
          return { ok: true };
        },
        voice_check: () => {
          throw Object.assign(new Error('overloaded'), { status: 529 });
        },
        continuity_check: () => {
          throw Object.assign(new Error('bad request'), { status: 400 });
        },
      });
      const schema = z.object({ ok: z.boolean() });
      const busy = await settle(runAgent({ store, agent: 'audience', purpose: 'check', traceId: 't', schema, brief: 'x' }));
      expect(busy.status === 'fulfilled' && busy.value.output).toEqual({ ok: true });
      expect(tries).toBe(3);
      expect(waited).toBeGreaterThanOrEqual(BUSY_WAITS_MS.reduce((a, b) => a + b, 0));

      const down = await settle(runAgent({ store, agent: 'voice', purpose: 'check', traceId: 't', schema, brief: 'x' }));
      expect(down.status === 'rejected' && String(down.reason)).toContain('overloaded');
      // A refusal of the request itself is not waited for.
      await expect(runAgent({ store, agent: 'continuity', purpose: 'check', traceId: 't', schema, brief: 'x' })).rejects.toThrow('bad request');
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it('searches the web when the agent asks to, then answers with the results', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const prompts: string[] = [];
    fake.provider = new FakeProvider({
      producer_chat: (req) => {
        prompts.push(req.messages.at(-1)?.content ?? '');
        return prompts.length === 1 ? { reply: '', search: ['do river otters swim on their backs'] } : { reply: 'River otters swim belly-down (example.org).', search: [] };
      },
    });
    const out = await runAgent({ store, agent: 'producer', purpose: 'chat', traceId: 't', schema: z.object({ reply: z.string(), search: z.array(z.string()) }), brief: 'Look up how otters swim.', search: true });
    expect(prompts[0]).toContain('## Web search');
    expect(searches.queries).toEqual(['do river otters swim on their backs']);
    expect(prompts[1]).toContain('- [River otters](https://example.org/otters): River otters swim on their bellies');
    expect(out.output.reply).toContain('belly-down');
    expect(out.searched).toEqual({ queries: ['do river otters swim on their backs'], sources: [{ url: 'https://example.org/otters', title: 'River otters', query: 'do river otters swim on their backs', use: 'consulted' }] });
  });

  it('makes an agent that asks to search again answer from what it has, instead of keeping an empty answer', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const prompts: string[] = [];
    fake.provider = new FakeProvider({
      producer_chat: (req) => {
        prompts.push(req.messages.at(-1)?.content ?? '');
        if (prompts.length === 1) return { reply: '', search: ['otters'] };
        if (prompts.length === 2) return { reply: '', search: ['otters again'] };
        return { reply: 'From what I found: belly-down.', search: [] };
      },
    });
    const out = await runAgent({ store, agent: 'producer', purpose: 'chat', traceId: 't', schema: z.object({ reply: z.string(), search: z.array(z.string()) }), brief: 'Look up how otters swim.', search: true });
    expect(prompts[2]).toContain('no more searches this turn');
    expect(out.output.reply).toBe('From what I found: belly-down.');
  });

  it('does not retry a cut-off reply, says so in plain words, keeps what it wrote, and counts the cost', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const limits: number[] = [];
    fake.provider = new FakeProvider({
      'continuity_sauce-update': (req) => {
        limits.push(req.maxTokens);
        throw new LlmTruncatedError('hit max_tokens', { inputTokens: 10_000, outputTokens: req.maxTokens, cacheReadTokens: 0 }, '{"files": [{"path": "plot.md", "content": "# Plot');
      },
    });
    const run = runAgent({ store, agent: 'continuity', purpose: 'sauce-update', traceId: 't', runPath: 'assistant/runs/r', schema: z.object({ ok: z.boolean() }), brief: 'x' });
    await expect(run).rejects.toThrow("The continuity agent's reply (sauce-update) was too long: it was cut off at 128,000 tokens, thinking included, before it finished.");
    expect(limits).toEqual([128_000]);
    // The cut-off call is billed by the provider, so it is in the cost: 128K output at $20/MTok is $2.56.
    expect((await costSummary(store, await store.readMeta())).totalUsd).toBeGreaterThan(2.56);
    // What it was writing is kept, so the next person can see why it ran out.
    const [saved] = await store.listFiles('assistant/runs/r');
    expect(await store.read(saved ?? 'missing')).toContain('What it wrote before it was cut off:\n\n```\n{"files": [{"path": "plot.md"');
  });

  it('moves a declined call to the provider default model at once, counts the declined call, and says which answered', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const models: string[] = [];
    fake.provider = new FakeProvider({
      composer_compose: (req) => {
        models.push(req.model);
        if (req.model === 'claude-fable-5-2') {
          throw new LlmRefusalError('claude-fable-5-2 declined the request (category: reasoning_extraction)', { inputTokens: 50_000, outputTokens: 5000, cacheReadTokens: 0 });
        }
        return { ok: true };
      },
    });
    const out = await runAgent({ store, agent: 'composer', purpose: 'compose', traceId: 't', runPath: 'assistant/runs/r', schema: z.object({ ok: z.boolean() }), brief: 'x' });
    expect(models).toEqual(['claude-fable-5-2', 'claude-opus-5-5']);
    expect(out.output).toEqual({ ok: true });
    // The decline was billed, so it is in the cost: 50K in at $8 and 5K out at $40 per million tokens is $0.60.
    const fable = (await costSummary(store, await store.readMeta())).byModel['anthropic/claude-fable-5-2'];
    expect(fable?.usd).toBeCloseTo(0.6, 6);
  });

  it('saves the brief to the run folder when a call fails', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    fake.provider = new FakeProvider({
      voice_check: () => {
        throw new Error('service down');
      },
    });
    await expect(runAgent({ store, agent: 'voice', purpose: 'check', traceId: 't', runPath: 'assistant/runs/r', schema: z.object({ ok: z.boolean() }), brief: 'the brief' })).rejects.toThrow();
    const [file] = await store.listFiles('assistant/runs/r');
    expect(await store.read(file ?? '')).toContain('the brief');
  });
  it('takes a left-out text, list or flag as empty, and shows where broken JSON breaks when it asks again', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const schema = z.object({ files: z.array(z.object({ path: z.string(), remove: z.boolean() })), notes: z.string(), level: z.enum(['minor', 'major']) });
    // 2026-12-05: a Project N catch-up left out notes; asked to add them, it closed the object too early.
    const replies = [
      new RawText('```json\n{"files":[{"path":"a.md"}],"level":"minor"}\n```'),
      new RawText('{"files":[{"path":"a.md","remove":false}]}],"notes":"x","level":"minor"}'),
      new RawText('{"files":[{"path":"a.md","remove":false}],"notes":"x"}'),
      new RawText('{"files":[],"notes":"","level":"major"}'),
    ];
    const prompts: string[] = [];
    fake.provider = new FakeProvider({
      continuity_check: (req) => {
        prompts.push(req.messages.at(-1)?.content ?? '');
        return replies.shift() ?? {};
      },
    });
    const first = await runAgent({ store, agent: 'continuity', purpose: 'check', traceId: 't', runPath: 'assistant/runs/r', schema, brief: 'x' });
    expect(first.output).toEqual({ files: [{ path: 'a.md', remove: false }], notes: '', level: 'minor' });
    const [saved] = await store.listFiles('assistant/runs/r');
    expect(await store.read(saved ?? '')).toContain('Left out, taken as empty: files[0].remove, notes');
    // A choice is never guessed; a break is shown where it is.
    const second = await runAgent({ store, agent: 'continuity', purpose: 'check', traceId: 't', schema, brief: 'x' });
    expect(second.output.level).toBe('major');
    expect(prompts[2]).toContain('"remove":false}]}»«],"notes"');
    expect(prompts[3]).toContain('level');
  });
});
