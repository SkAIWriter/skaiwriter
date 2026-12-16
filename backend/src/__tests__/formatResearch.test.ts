import { afterEach, describe, expect, it, vi } from 'vitest';
import { researchFormat } from '../producer/formatResearch';
import { readPending } from '../changesets/service';
import { readChat } from '../producer/chat';
import { FakeProvider, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));
vi.mock('../providers/search', () => ({ isWebSearchConfigured: () => false, searchWeb: async () => ({ ok: false, errorMessage: 'off', durationMs: 0 }) }));

let cleanup = () => {};
afterEach(() => cleanup());

describe('format research', () => {
  it('turns an unfamiliar format into a profile intent and format-specific fields', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', { targetFormat: 'epic poem' }));
    fake.provider = new FakeProvider({
      'producer_format-research': () => ({
        profile: '- An epic poem is a long narrative poem about heroic deeds. {real · ai · committed · fact}',
        extraRequiredFields: [{ key: 'meter', label: 'Meter (e.g. dactylic hexameter, blank verse)' }],
        message: 'An epic poem it is. Which meter do you want?',
      }),
    });
    await researchFormat(store, 'epic poem', 'author/fields/x.json');
    const cs = await readPending(store);
    expect(cs?.intents[0]?.summary).toBe('Format profile: epic poem');
    expect(cs?.intents[0]?.detail).toContain('long narrative poem');
    expect((await store.readMeta()).extraRequiredFields).toEqual({ meter: 'Meter (e.g. dactylic hexameter, blank verse)' });
    expect((await readChat(store)).at(-1)?.text).toContain('Which meter');
  });
});
