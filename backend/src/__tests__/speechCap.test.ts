import { describe, expect, it, vi } from 'vitest';
import { BudgetExceededError } from '../agents/runner';
import { speak } from '../producer/speech';
import { ALL_FIELDS, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ spoken: [] as string[] }));
vi.mock('../providers/tts', () => ({
  ttsProvider: () => ({
    id: 'openai',
    label: 'OpenAI',
    model: 'gpt-4o-mini-tts',
    voice: 'marin',
    maxChars: 4000,
    pronunciation: 'notes',
    listVoices: async () => [],
    synthesize: async (text: string) => {
      fake.spoken.push(text);
      return { audio: new Uint8Array([1]) };
    },
  }),
}));

/** Review fault 7 (2026-12-05): read-aloud used the spend cap for its estimate only. */
describe('read-aloud and the spend cap', () => {
  it('refuses speech that would pass the cap, and still plays what is cached', async () => {
    const t = tempWorkspace();
    try {
      const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
      const text = 'Jane heard the radio. '.repeat(200);
      const meta = await store.readMeta();
      // 4,400 characters at $0.015 a thousand is about $0.07.
      await store.writeMeta({ ...meta, budget: { alertUsd: 0, capUsd: 0.05 } });
      await expect(speak(store, text)).rejects.toBeInstanceOf(BudgetExceededError);
      expect(fake.spoken).toEqual([]);

      await store.writeMeta({ ...meta, budget: { alertUsd: 0, capUsd: 1 } });
      await speak(store, text);
      expect(fake.spoken.length).toBeGreaterThan(0);
      // Cached audio costs nothing, so it plays whatever the cap.
      await store.writeMeta({ ...meta, budget: { alertUsd: 0, capUsd: 0 } });
      const before = fake.spoken.length;
      await expect(speak(store, text)).resolves.toMatchObject({ audio: expect.any(Uint8Array) });
      expect(fake.spoken.length).toBe(before);
    } finally {
      t.cleanup();
    }
  });
});
