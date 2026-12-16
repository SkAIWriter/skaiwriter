import { afterEach, describe, expect, it, vi } from 'vitest';
import { factCheck } from '../changesets/factCheck';
import { ALL_FIELDS, FakeProvider, promptOf, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown, queries: [] as string[], down: false }));
vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));
vi.mock('../providers/search', () => ({
  isWebSearchConfigured: () => true,
  searchWeb: async (_store: unknown, _trace: string, q: string) => {
    fake.queries.push(q);
    if (fake.down) return { ok: false, durationMs: 1, errorMessage: 'Gemini search failed: 429 RESOURCE_EXHAUSTED' };
    return { ok: true, durationMs: 1, results: [{ title: 'Fall of Saigon', url: 'https://example.org/saigon', snippet: 'Saigon fell on 30 April 1975.' }] };
  },
}));

let cleanup = () => {};
afterEach(() => cleanup());

describe('fact-checking', () => {
  it('cites supported AI facts to the web and sends contradictions to the author', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    fake.provider = new FakeProvider({
      'fact-checker_plan': () => ({
        claims: [
          { text: 'Saigon fell in 1975.', sauceIndex: 0, queries: ['fall of Saigon year'] },
          { text: 'The Eiffel Tower is in Rome.', sauceIndex: -1, queries: ['Eiffel Tower location'] },
        ],
      }),
      'fact-checker_verify': () => ({
        verdicts: [
          { claimIndex: 0, verdict: 'supported', url: 'https://example.org/saigon', note: 'Confirmed.' },
          { claimIndex: 1, verdict: 'contradicted', url: 'https://example.org/eiffel', note: 'It is in Paris.' },
        ],
      }),
    });
    const sauce = { 'history.md': '# History\n- Saigon fell in 1975. {real · ai · committed · fact}\n' };
    const result = await factCheck({
      store,
      meta: await store.readMeta(),
      traceId: 't',
      runPath: 'assistant/runs/x',
      sauce,
      touchedSauce: ['history.md'],
      changedDraft: { 'ch1.md': 'They took the train from the Eiffel Tower in Rome.' },
    });
    expect(fake.queries).toEqual(['fall of Saigon year', 'Eiffel Tower location']);
    expect(result.sauceUpdates['history.md']).toContain('{real · web:https://example.org/saigon · committed · fact}');
    const contradicted = result.findings.find((f) => f.text.startsWith('Contradicted'));
    expect(contradicted).toMatchObject({ severity: 'issue', escalated: true });
  });

  it('stops at the first failed search when none has worked, and pays for no verdicts', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const provider = new FakeProvider({
      'fact-checker_plan': () => ({
        claims: [
          { text: 'Saigon fell in 1975.', sauceIndex: 0, queries: ['fall of Saigon year', 'Saigon 1975'] },
          { text: 'Paris is in France.', sauceIndex: -1, queries: ['Paris country'] },
        ],
      }),
    });
    fake.provider = provider;
    fake.queries = [];
    fake.down = true;
    const result = await factCheck({
      store,
      meta: await store.readMeta(),
      traceId: 't',
      runPath: 'assistant/runs/x',
      sauce: { 'history.md': '- Saigon fell in 1975. {real · ai · committed · fact}\n' },
      touchedSauce: ['history.md'],
      changedDraft: {},
    });
    fake.down = false;
    expect(fake.queries).toEqual(['fall of Saigon year']);
    expect(provider.names()).toEqual(['fact-checker_plan']);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.text).toContain('2 real-world claim(s) are unverified');
  });

  it('checks nothing twice in a later round: earlier verdicts stand, and only facts that are new are looked at', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    const sauce = { 'history.md': '# History\n- Saigon fell in 1975. {real · web:https://example.org/saigon · committed · fact}\n' };
    const earlier = {
      findings: [
        { agent: 'fact-checker', severity: 'info' as const, text: 'Supported: "Saigon fell in 1975.". Source: https://example.org/saigon', resolved: false, escalated: false },
        { agent: 'fact-checker', severity: 'issue' as const, text: 'Contradicted: "The Eiffel Tower is in Rome.". It is in Paris.', resolved: false, escalated: true },
      ],
      sources: [{ url: 'https://example.org/saigon', title: '', query: '', use: 'cited' as const }],
      sauce,
    };
    const base = { store, meta: await store.readMeta(), traceId: 't', runPath: 'assistant/runs/x', touchedSauce: ['history.md'] };

    // Nothing changed since the earlier round: no model call, no search, the same verdicts.
    const provider = new FakeProvider({});
    fake.provider = provider;
    fake.queries = [];
    const same = await factCheck({ ...base, sauce, changedDraft: {}, earlier });
    expect(provider.names()).toEqual([]);
    expect(fake.queries).toEqual([]);
    expect(same.findings).toEqual(earlier.findings);
    expect(same.sources).toEqual(earlier.sources);

    // A new fact, and a chapter the round corrected: only the new fact is offered, and the verdict the correction settled goes.
    const later = new FakeProvider({
      'fact-checker_plan': (req) => {
        const brief = promptOf(req);
        expect(brief).toContain('(ai) The Paris metro opened in 1900.');
        expect(brief).not.toContain(') Saigon fell in 1975. {real');
        expect(brief).toContain('- [1] Contradicted: "The Eiffel Tower is in Rome."');
        return { outdated: [1], claims: [{ text: 'The Paris metro opened in 1900.', sauceIndex: 0, queries: ['Paris metro opening year'] }] };
      },
      'fact-checker_verify': () => ({ verdicts: [{ claimIndex: 0, verdict: 'supported', url: 'https://example.org/metro', note: 'Confirmed.' }] }),
    });
    fake.provider = later;
    const grown = { 'history.md': `${sauce['history.md']}- The Paris metro opened in 1900. {real · ai · committed · fact}\n` };
    const result = await factCheck({ ...base, sauce: grown, changedDraft: { 'ch1.md': 'They took the train from the Eiffel Tower in Paris.' }, earlier });
    expect(fake.queries).toEqual(['Paris metro opening year']);
    expect(result.findings.map((f) => f.text.split(':')[0])).toEqual(['Supported', 'Supported']);
    expect(result.sauceUpdates['history.md']).toContain('{real · web:https://example.org/metro · committed · fact}');
    expect(result.sources.map((x) => x.url)).toContain('https://example.org/saigon');
  });
});
