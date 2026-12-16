import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendChat } from '../producer/chat';
import { changeAgentSettings, resetAgentSettings, summarizeAgent } from '../agents/settings';
import { loadAgent } from '../agents/definitions';
import { ALL_FIELDS, FakeProvider, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  // Summaries need only the provider id; chat turns need the scripted model.
  resolveModel: (provider: string, model: string) => ({ provider: fake.provider ?? { id: provider }, model: model || `${provider}-default` }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

let cleanup = () => {};
afterEach(() => {
  cleanup();
  fake.provider = null;
});

async function project(title = 'One') {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const one = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: title }));
  const two = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: `${title} 2` }));
  return { one, two };
}

describe('agent settings', () => {
  it('changes one project only, keeps the prompt, and resets to the defaults', async () => {
    const { one, two } = await project();
    const before = await loadAgent(one, 'continuity');
    const r = await changeAgentSettings(one, 'continuity', [
      { setting: 'provider', value: 'gemini' },
      { setting: 'effort', value: 'max' },
      { setting: 'temperature', value: '0.4' },
      { setting: 'maxTokens', value: '96,000' },
    ]);
    expect(r.rejected).toEqual([]);
    const after = await summarizeAgent(one, await loadAgent(one, 'continuity'));
    expect(after.settings).toMatchObject({ provider: 'gemini', effort: 'max', temperature: 0.4, maxTokens: 96000 });
    expect(after.overridden.sort()).toEqual(['effort', 'maxTokens', 'provider', 'temperature']);
    expect(after.defaults?.provider).toBe('anthropic');
    expect((await loadAgent(one, 'continuity')).prompt).toBe(before.prompt);
    // Another project still has the defaults.
    expect((await summarizeAgent(two, await loadAgent(two, 'continuity'))).overridden).toEqual([]);

    await resetAgentSettings(one, 'continuity');
    expect((await summarizeAgent(one, await loadAgent(one, 'continuity'))).overridden).toEqual([]);
  });

  it('refuses what a provider cannot do, and says why', async () => {
    const { one } = await project();
    const r = await changeAgentSettings(one, 'drafter', [
      { setting: 'temperature', value: '0.7' },
      { setting: 'effort', value: 'extreme' },
      { setting: 'maxTokens', value: '1000000' },
    ]);
    expect(r.applied).toEqual([]);
    expect(r.rejected[0]).toContain('anthropic does not accept temperature');
    expect(r.rejected[1]).toContain('unknown effort');
    expect(r.rejected[2]).toContain('max tokens');
    // Moving a Gemini agent with a temperature to Claude drops the temperature, since Claude would reject it.
    await changeAgentSettings(one, 'audience', [{ setting: 'temperature', value: '0.9' }]);
    await changeAgentSettings(one, 'audience', [{ setting: 'provider', value: 'anthropic' }]);
    expect((await loadAgent(one, 'audience')).temperature).toBeUndefined();
  });

  it('lets the author change settings by asking the Producer, and reports the outcome in the reply', async () => {
    const { one } = await project();
    fake.provider = new FakeProvider({
      producer_chat: () => ({
        reply: 'Done: Voice now thinks harder.',
        intents: [],
        fieldUpdates: [],
        newRequiredFields: [],
        authorizations: [],
        agentSettings: [
          { agent: 'voice', setting: 'effort', value: 'high' },
          { agent: 'drafter', setting: 'temperature', value: '1' },
        ],
        requestMerge: false,
        coaching: [],
        newAgents: [],
      }),
    });
    const turn = await sendChat(one, 'make voice think harder, and loosen the drafter up');
    expect(turn.settingsApplied).toEqual(['voice effort → high']);
    expect(turn.settingsRejected[0]).toContain('drafter temperature');
    expect(turn.producer.text).toContain('Settings changed in this project: voice effort → high');
    expect(turn.producer.text).toContain('Not changed: drafter temperature');
    expect((await loadAgent(one, 'voice')).effort).toBe('high');
  });
});
