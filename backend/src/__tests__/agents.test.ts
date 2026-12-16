import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendChat } from '../producer/chat';
import { listRegressionCases, regressionStatus, runRegression } from '../agents/regression';
import { listAgents } from '../agents/definitions';
import { sliceViewpoint, renderSlice } from '../sauce/viewpoint';
import { ALL_FIELDS, FakeProvider, tempWorkspace } from './helpers';
import { promptOf } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

let cleanup = () => {};
afterEach(() => cleanup());

const SECRET_TASK = 'Write a paragraph in which Ruth learns that her brother lied.';

function chatReply(extra: Record<string, unknown>) {
  return () => ({ reply: 'OK.', intents: [], fieldUpdates: [], newRequiredFields: [], authorizations: [], agentSettings: [], requestMerge: false, coaching: [], newAgents: [], ...extra });
}

describe('coaching and regression', () => {
  it('stores coaching as a principle and the regression case where the agent never sees it', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const provider = new FakeProvider({
      producer_chat: chatReply({
        coaching: [
          {
            agent: 'drafter',
            principle: 'Show feelings through action and choice; do not name them.',
            regressionTask: SECRET_TASK,
            regressionExpectation: 'Ruth\'s reaction is shown through what she does, and no emotion is named.',
          },
        ],
      }),
      drafter_regression: () => ({ response: 'Ruth put the letter face down and went to wash the cups.' }),
      'producer_regression-judge': () => ({ pass: true, reason: 'Shown, not named.' }),
    });
    fake.provider = provider;

    await sendChat(store, 'The drafter keeps telling me how people feel. Stop it.');
    expect(await store.read('assistant/coaching/drafter.md')).toContain('do not name them');
    expect(await listRegressionCases(store, 'drafter')).toHaveLength(1);
    expect((await regressionStatus(store, 'drafter')).stale).toBe(true);

    const run = await runRegression(store, 'drafter');
    expect(run.results).toEqual([{ caseId: expect.any(String), pass: true, reason: 'Shown, not named.' }]);
    expect((await regressionStatus(store, 'drafter')).stale).toBe(false);

    // The coached agent got the principle in its system prompt, but never the expectation.
    const drafterCall = provider.calls.find((c) => c.json?.name === 'drafter_regression');
    expect(promptOf(drafterCall)).toContain('do not name them');
    expect(JSON.stringify(drafterCall)).not.toContain('no emotion is named');

    // Editing the agent's coaching makes the regression stale again.
    await store.writeAssistant('assistant/coaching/drafter.md', '# Coaching\n\n- Something else.\n');
    expect((await regressionStatus(store, 'drafter')).stale).toBe(true);
  });

  it('creates an agent the author asks for, as a critic file with one objective', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    fake.provider = new FakeProvider({
      producer_chat: chatReply({
        newAgents: [
          { name: 'heros-journey', objective: "Review the arc against the hero's journey.", role: 'critic', prompt: 'Compare the arc with epic tales.' },
          { name: 'Bad Name!', objective: 'x', role: 'critic', prompt: 'x' },
        ],
      }),
    });
    const turn = await sendChat(store, 'The story is flat. Get me a hero\'s journey agent.');
    expect(turn.createdAgents).toEqual(['heros-journey']);
    const agent = (await listAgents(store)).find((a) => a.name === 'heros-journey');
    expect(agent).toMatchObject({ role: 'critic', active: true });
  });
});

describe('viewpoint snapshots', () => {
  const sauce = {
    'characters/jane.md': [
      '# Jane',
      '- Jane has $40 left until payday. {story · author · planned · fact}',
      '- Jane is afraid of the furnace. {belief:Jane · author · planned · opinion}',
    ].join('\n'),
    'characters/michael.md': '- Michael is secretly broke. {story · author · planned · fact}',
    'timeline.md': [
      '- 2046-12-01 · Ohio · Jane, Michael — Michael says the recall is a hoax. {story · author · planned · fact}',
      '- 2047-06-01 · Paris · Michael, Sam — Sam confesses to the sabotage. {story · author · planned · fact}',
      '- 2048-01-01 · Paris · Jane — Jane learns the truth. {story · author · planned · fact}',
    ].join('\n'),
    'physics.md': '- Every home has a small fusion furnace. {story · author · planned · fact}',
    'plot.md': '- In the end Jane forgives Michael. {story · author · planned · fact}',
    'history.md': '- The Vietnam war ended in 1975. {real · author · committed · fact}',
    'genre.md': '- Short stories usually run under 7,500 words. {real · ai · committed · fact}',
  };

  it('gives the character only what they can know at that moment', () => {
    const slice = sliceViewpoint(sauce, { character: 'Jane', time: '2047-05-03 14:00', place: 'Paris, Café de Flore' });
    const text = renderSlice({ character: 'Jane', time: '2047-05-03 14:00', place: 'Paris' }, slice, '2026-11-28');
    expect(text).toContain('recall is a hoax');
    expect(text).toContain('$40 left');
    expect(text).toContain('afraid of the furnace');
    expect(text).toContain('fusion furnace');
    expect(text).toContain('Vietnam');
    // Withheld: another character's secret, events she was not at, future events, the author's plan.
    expect(text).not.toContain('secretly broke');
    expect(text).not.toContain('sabotage');
    expect(text).not.toContain('learns the truth');
    expect(text).not.toContain('forgives');
    // Facts about the work's form are not facts of the character's world.
    expect(text).not.toContain('7,500 words');
    expect(slice.withheld).toEqual({ events: 2, otherCharacterFiles: 1, otherBeliefs: 0, workFiles: 2 });
  });
});

describe('agent files from before roles existed', () => {
  it('take the role of the standard agent with the same name', async () => {
    const { parseAgentFile } = await import('../agents/definitions');
    const def = parseAgentFile('assistant/agents/drafter.md', '---\nname: drafter\nobjective: Write.\nprovider: anthropic\nmaxTokens: 1000\n---\nPrompt');
    expect(def.role).toBe('drafter');
    const custom = parseAgentFile('assistant/agents/x.md', '---\nname: x\nobjective: Check.\nprovider: anthropic\nmaxTokens: 1000\n---\nPrompt');
    expect(custom.role).toBe('critic');
  });
});

describe('strict JSON schemas', () => {
  it('removes the bounds zod adds to integers, which Anthropic rejects with a 400', async () => {
    const { z } = await import('zod');
    const { strictJsonSchema } = await import('../agents/runner');
    const { assertStrictSchema } = await import('./helpers');
    const schema = z.object({ index: z.number().int(), items: z.array(z.string()).min(1) });
    expect(() => assertStrictSchema(z.toJSONSchema(schema))).toThrow(/unsupported/);
    expect(() => assertStrictSchema(strictJsonSchema(schema))).not.toThrow();
  });
});

describe('names in the timeline (review fault 6)', () => {
  it('matches a name to itself and to its leading words, never two people who share a first name', async () => {
    const { sameName } = await import('../sauce/timeline');
    expect(sameName('Jane Doe', 'jane  doe')).toBe(true);
    expect(sameName('Jane', 'Jane Doe')).toBe(true);
    expect(sameName('Jane Doe', 'Jane')).toBe(true);
    expect(sameName('Jane Doe', 'Jane Smith')).toBe(false);
    expect(sameName('Jan', 'Jane')).toBe(false);
    expect(sameName('', 'Jane')).toBe(false);
  });

  it('keeps events with another person of the same first name out of a viewpoint', () => {
    const sauce = {
      'timeline.md': [
        '- 2047-05-01 09:00 · Paris · Jane Doe — Jane Doe buys bread. {story · author · committed · fact}',
        '- 2047-05-02 09:00 · Lyon · Jane Smith — Jane Smith hides the letter. {story · author · committed · fact}',
      ].join('\n'),
    };
    const slice = sliceViewpoint(sauce, { character: 'Jane Doe', time: '2047-05-03 14:00', place: 'Paris' });
    expect(slice.knownEvents.map((e) => e.text)).toEqual(['Jane Doe buys bread.']);
  });
});
