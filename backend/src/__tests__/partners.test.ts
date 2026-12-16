import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ALL_FIELDS, FakeProvider, promptOf, tempWorkspace } from './helpers';
import { runAgent } from '../agents/runner';
import { createCandidate, removeAgent, setAgentActive } from '../agents/manage';
import { listAgents } from '../agents/definitions';
import { sendChat } from '../producer/chat';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: (provider: string) => ({ provider: fake.provider, model: provider === 'xai' ? 'grok-4.7' : 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

let cleanup = () => {};
afterEach(() => cleanup());

async function project() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  return t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
}

const Decision = z.object({ choice: z.string(), consult: z.string() });

describe("the Producer's creative partner", () => {
  it('asks the Maverick when it wants ideas, then decides for itself, and says it asked', async () => {
    const store = await project();
    let turns = 0;
    const provider = new FakeProvider({
      'producer_merge-summary': (req) => {
        turns += 1;
        // First it asks; then, with the ideas in hand, it answers in its own way.
        return turns === 1 ? { choice: '', consult: 'How should the storm arrive? I see early or on time.' } : { choice: `Adapted: ${req.messages.at(-1)?.content.includes('Let the storm arrive a day early.') ? 'a day early, at night' : '?'}`, consult: '' };
      },
    });
    fake.provider = provider;
    const out = await runAgent({ store, agent: 'producer', purpose: 'merge-summary', traceId: 't', runPath: 'assistant/runs/r', schema: Decision, brief: 'Decide how the storm arrives.', partner: 'maverick' });
    expect(out.output.choice).toBe('Adapted: a day early, at night');
    expect(out.consulted).toMatchObject({ agent: 'maverick', model: 'anthropic/claude-opus-5-5', question: 'How should the storm arrive? I see early or on time.' });
    expect(out.consulted?.ideas).toContain('**Pick:** The early storm.');
    // The Maverick saw the question and what the Producer is working on.
    const asked = promptOf(provider.calls.find((c) => c.json?.name === 'maverick_ideas'));
    expect(asked).toContain('How should the storm arrive?');
    expect(asked).toContain('Decide how the storm arrives.');
    // The Producer was told the ideas are its to use or ignore, and the run file keeps the exchange.
    expect(provider.calls.at(-1)?.messages.at(-1)?.content).toContain('They are yours to use, adapt or ignore');
    const [saved] = await store.listFiles('assistant/runs/r').then((f) => f.filter((x) => x.includes('producer')));
    expect(await store.read(saved ?? 'missing')).toContain('Asked maverick: How should the storm arrive?');
  });

  it('is not asked when the author has switched it off', async () => {
    const store = await project();
    await setAgentActive(store, 'maverick', false);
    const provider = new FakeProvider({ 'producer_merge-summary': () => ({ choice: 'on time', consult: 'Ideas?' }) });
    fake.provider = provider;
    const out = await runAgent({ store, agent: 'producer', purpose: 'merge-summary', traceId: 't', schema: Decision, brief: 'Decide.', partner: 'maverick' });
    expect(out.output.choice).toBe('on time');
    expect(out.consulted).toBeUndefined();
    expect(provider.names()).not.toContain('maverick_ideas');
    expect(promptOf(provider.calls[0])).toContain('It is switched off. Leave consult empty.');
  });
});

describe('draft candidates and switching agents', () => {
  it('adds any number of candidates, switches optional agents off, and keeps the ones a merge needs', async () => {
    const store = await project();
    await createCandidate(store, { name: 'drafter-noir', stance: 'Noir: short sentences, moral grey.', provider: 'xai', model: 'grok-4.7' });
    const noir = (await listAgents(store)).find((a) => a.name === 'drafter-noir');
    expect(noir).toMatchObject({ role: 'candidate', provider: 'xai', model: 'grok-4.7', active: true, maxTokens: 64000 });
    expect(noir?.prompt).toContain('Your stance: Noir: short sentences, moral grey.');
    await expect(createCandidate(store, { name: 'drafter-noir', stance: 'x', provider: 'xai', model: '' })).rejects.toThrow('already an agent');

    await setAgentActive(store, 'drafter-gpt', false);
    expect((await listAgents(store)).find((a) => a.name === 'drafter-gpt')?.active).toBe(false);
    await expect(setAgentActive(store, 'continuity', false)).rejects.toThrow('needed by every merge');
    // A standard agent would come back from its template, so it is switched off, not removed.
    await expect(removeAgent(store, 'drafter-grok')).rejects.toThrow('switch it off instead');
    await removeAgent(store, 'drafter-noir');
    expect((await listAgents(store)).some((a) => a.name === 'drafter-noir')).toBe(false);
  });

  it('does what the author asks in chat: a new candidate, an agent switched off', async () => {
    const store = await project();
    fake.provider = new FakeProvider({
      producer_chat: () => ({
        reply: 'Done.',
        newCandidates: [{ name: 'drafter-radio', stance: 'Late-night radio: intimate, second person.', provider: 'openai', model: '' }],
        agentSwitches: [{ agent: 'maverick', active: false }, { agent: 'continuity', active: false }],
        consult: '',
      }),
    });
    const turn = await sendChat(store, 'add a late-night radio candidate on GPT and turn the maverick off');
    expect(turn.createdAgents).toEqual(['drafter-radio']);
    expect(turn.settingsApplied).toEqual(['maverick switched off']);
    expect(turn.settingsRejected[0]).toContain('continuity: continuity is needed by every merge');
    const agents = await listAgents(store);
    expect(agents.find((a) => a.name === 'maverick')?.active).toBe(false);
    expect(agents.find((a) => a.name === 'drafter-radio')?.provider).toBe('openai');
  });
});
