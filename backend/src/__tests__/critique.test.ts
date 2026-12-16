import { afterEach, describe, expect, it, vi } from 'vitest';
import { addIntents, readPending } from '../changesets/service';
import { timelineFindings, parseEvents } from '../sauce/timeline';
import { overlapPercent } from '../sauce/overlap';
import { ALL_FIELDS, FakeProvider, mergeNow, promptOf, tempWorkspace, type Responder } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

let cleanup = () => {};
afterEach(() => cleanup());

const BIG_WORD = 'Old Tom said the weather was "capricious".';

function base(overrides: Record<string, Responder>): Record<string, Responder> {
  return {
    'continuity_sauce-update': () => ({ files: [], questions: [], notes: '' }),
    drafter_draft: () => ({ files: [{ path: 'ch1.md', content: `${BIG_WORD}\n`, intentIds: [], rewritesVerbatim: [] }], rebuttals: [], notes: '' }),
    'drafter_revise-1': () => ({ files: [], rebuttals: [{ index: 0, argument: 'Tom reads the dictionary at night; the word is his.' }], notes: '' }),
    'drafter_revise-2': () => ({ files: [], rebuttals: [], notes: '' }),
    audience_check: () => ({ findings: [], prior: [] }),
    voice_check: () => ({ findings: [], prior: [] }),
    producer_dispute: () => ({
      rulings: [{ index: 0, outcome: 'possible-feature', rationale: 'It hints at a hidden intellect.', instruction: '' }],
    }),
    'producer_merge-summary': () => ({ summary: 'Done.', decisions: [], questions: [] }),
    ...overrides,
  };
}

async function merge(responders: Record<string, Responder>, verbatim: string[] = []) {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const provider = new FakeProvider(responders);
  fake.provider = provider;
  const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
  await addIntents(store, [{ source: 'chat', summary: 'Write the opening', detail: 'Tom talks about the weather.', verbatim, authorRef: 'author/chat/x.md' }]);
  await mergeNow(store);
  const cs = await readPending(store);
  return { cs, provider };
}

describe('disputes between agents', () => {
  it('lets the Drafter rebut a critic, and sends a possible feature to the author', async () => {
    let continuityCalls = 0;
    const { cs, provider } = await merge(
      base({
        continuity_check: () => {
          continuityCalls += 1;
          return continuityCalls === 1
            ? { findings: [{ severity: 'issue', text: 'Tom has no schooling; "capricious" is out of character.' }], prior: [] }
            : { findings: [], prior: [] };
        },
      }),
    );
    expect(cs?.merge?.pause).toBeUndefined();
    expect(provider.names()).toContain('producer_dispute');
    const disputed = cs?.proposal?.findings.find((f) => f.text.includes('capricious'));
    expect(disputed?.ruling).toMatch(/^possible-feature/);
    expect(disputed?.escalated).toBe(true);
    expect(cs?.proposal?.questions).toEqual([]); // the fake summary returns none; the raised question went to the Producer:
    const summaryBrief = promptOf(provider.calls.find((c) => c.json?.name === 'producer_merge-summary'));
    expect(summaryBrief).toContain('Possible feature, not a flaw?');
  });

  it('escalates Voice drift to the author instead of asking the Drafter to rewrite', async () => {
    const { cs, provider } = await merge(
      base({
        continuity_check: () => ({ findings: [], prior: [] }),
        voice_check: () => ({ findings: [{ severity: 'issue', text: 'Reads like a brochure, not like you.' }], prior: [] }),
      }),
      ['The silence was delicious, but like the Prague night cold, too dark and long to be without a drink.'],
    );
    expect(provider.names()).not.toContain('drafter_revise-1');
    const voice = cs?.proposal?.findings.find((f) => f.agent === 'voice');
    expect(voice?.escalated).toBe(true);
    // Voice was benchmarked on the author's verbatim text, not on the draft.
    const voiceBrief = provider.calls.find((c) => c.json?.name === 'voice_check')?.messages.at(-1)?.content ?? '';
    expect(voiceBrief).toContain('Prague night cold');
  });
});

describe('braided time', () => {
  const sauce = {
    'timeline.md': [
      '- 2047-05-03 14:00 CET · Paris, Café de Flore · Jane, Michael — They meet. {story · author · planned · fact}',
      '- 2047-05-03 14:00 CET · Lyon · Jane — Jane boards a train. {story · ai · planned · fact}',
      '- 1975 · Ohio · Jane — Jane watches the fall of Saigon on TV. {story · author · committed · fact}',
    ].join('\n'),
  };

  it('parses events in time order', () => {
    expect(parseEvents(sauce).map((e) => e.place)).toEqual(['Ohio', 'Paris, Café de Flore', 'Lyon']);
  });

  it('catches a character in two places at once', () => {
    const f = timelineFindings(sauce);
    expect(f).toHaveLength(1);
    expect(f[0]?.text).toContain('Jane is in two places');
  });
});

describe('author share', () => {
  it("measures how much of a chapter is still the author's wording", () => {
    const corpus = ['Honza thought the silence was delicious, but like the Prague night cold, too dark and long to be without a drink.'];
    expect(overlapPercent(corpus[0] ?? '', corpus)).toBe(100);
    expect(overlapPercent('Something else entirely, written by nobody in particular today.', corpus)).toBe(0);
    const mixed = overlapPercent('He came home late. Honza thought the silence was delicious, but like the Prague night cold.', corpus);
    expect(mixed).toBeGreaterThan(50);
    expect(mixed).toBeLessThan(100);
  });
});

describe('typed text in canvas edits', () => {
  it('keeps only the words the author added', async () => {
    const { typedText } = await import('../projects/canvas');
    expect(typedText('Sherry went to the shore.', 'Sherry went to the shore. She swore at the sky, twice.')).toEqual(['She swore at the sky, twice.']);
    expect(typedText('A b c.', 'A b c d.')).toEqual([]);
  });
});

describe('a critic that cannot run', () => {
  it('is reported as a warning and the merge goes on', async () => {
    const { cs } = await merge(
      base({
        continuity_check: () => ({ findings: [], prior: [] }),
        audience_check: () => {
          throw new Error('429 insufficient_quota: credit_balance_exhausted');
        },
      }),
    );
    expect(cs?.merge?.pause).toBeUndefined();
    expect(cs?.proposal).toBeDefined();
    const warn = cs?.proposal?.findings.find((f) => f.agent === 'audience');
    expect(warn).toMatchObject({ severity: 'warning' });
    expect(warn?.text).toContain('could not run');
  });
});
