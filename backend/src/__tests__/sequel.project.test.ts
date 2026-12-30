import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SequelAction, SequelView } from '@skai/shared';
import { ALL_FIELDS, FakeProvider, mergeNow, promptOf, tempWorkspace, type Responder } from './helpers';

const llm = vi.hoisted(() => ({ provider: null as unknown }));
vi.mock('../providers/llm/registry', async (original) => ({
  ...(await original<typeof import('../providers/llm/registry')>()),
  resolveModel: () => ({ provider: llm.provider, model: 'claude-opus-5-5' }),
}));

import { planSequel, startSequel } from '../producer/sequelStart';
import { actOnSequel, sequelFacts, sequelView } from '../producer/sequel';
import { readChat, sendChat } from '../producer/chat';
import { keepPreviousFacts, previousChapters } from '../changesets/previousBook';
import { addIntents } from '../changesets/service';
import { saveCanvasFile } from '../projects/canvas';
import { readSauce } from '../projects/content';
import { jobEnded, listJobs } from '../projects/jobs';
import type { ProjectStore } from '../projects/projectStore';

const TAG = (status: string) => `{story · ai · ${status} · fact}`;
const SAUCE = `# Mara

## Life

- Mara owns the lighthouse. ${TAG('committed')}
- Mara's brother is called Tom. ${TAG('committed')}
- Mara was a dancer once. ${TAG('committed')}
- Mara dislikes tea. ${TAG('planned')}
- Mara sells the boat (chapter 9). ${TAG('planned')}
- Mara forgave Ned. ${TAG('committed')}

## Plans

- Ned burns the pier. ${TAG('planned')}
`;
const ONE = 'Mara owned the *lighthouse* now. Her brother Tim had left it to her.\n\nThe lamp was nine years old.\n';
const TWO = 'Mara lit the lamp, seven years old and still true. Ned watched from the pier.\n';

const JUDGE: Record<string, object> = {
  'Mara owns the lighthouse.': { verdict: 'says', quote: 'Mara owned the lighthouse now', chapter: 'one.md' },
  "Mara's brother is called Tom.": { verdict: 'contradicts', text: "Mara's brother is called Tim.", quote: 'Her brother Tim', chapter: 'one.md', why: 'The book calls him Tim.' },
  'Mara was a dancer once.': { verdict: 'silent' },
  'Mara dislikes tea.': { verdict: 'silent' },
  'Mara sells the boat (chapter 9).': { verdict: 'plan' },
  'Mara forgave Ned.': { verdict: 'says', quote: 'Mara forgave him', chapter: 'two.md' },
  'Ned burns the pier.': { verdict: 'plan' },
};
const factLines = (req: Parameters<Responder>[0]) => [...(req.messages.at(-1)?.content ?? '').matchAll(/^- (\S+): (.+)$/gm)].map((m) => ({ id: m[1] ?? '', text: m[2] ?? '' }));

const RESPONDERS: Record<string, Responder> = {
  'continuity_sequel-judge': (req) => ({ verdicts: factLines(req).map((f) => ({ id: f.id, ...JUDGE[f.text] })), headings: [] }),
  'continuity_sequel-chapter': (req) =>
    (req.messages.at(-1)?.content ?? '').includes('missing from previous/book-1/two.md')
      ? {
          facts: [
            { file: 'characters/ned.md', section: 'Ned', text: 'Ned watched Mara light the lamp.', domain: 'story', modality: 'fact', quote: 'Ned watched from the pier' },
            { file: 'characters/ned.md', section: 'Ned', text: 'Ned is a spy.', domain: 'story', modality: 'fact', quote: 'Ned the spy' },
          ],
          clashes: [{ question: 'Is the lamp nine years old, or seven?', sides: [{ says: 'The lamp is nine years old.', chapter: 'one.md', quote: 'The lamp was nine years old' }, { says: 'The lamp is seven years old.', chapter: 'two.md', quote: 'seven years old' }] }],
        }
      : { facts: [], clashes: [] },
  'producer_sequel-proof': () => ({ fails: [] }),
  'producer_sequel-rule': (req) => ({ leaveOut: factLines(req).filter((f) => f.text.includes('Ned')).map((f) => f.id) }),
  'producer_sequel-answers': () => ({ understood: 'Ned is not in this book.' }),
  'continuity_sequel-ending': () => ({ ending: 'Mara is at the lamp.' }),
  'producer_sequel-opening': () => ({ message: 'Mara is at the lamp. What now?' }),
};

let t: ReturnType<typeof tempWorkspace>;
let source: ProjectStore;
let fake: FakeProvider;
const use = (more: Record<string, Responder> = {}) => {
  fake = new FakeProvider({ ...RESPONDERS, ...more });
  llm.provider = fake;
};

beforeEach(async () => {
  use();
  t = tempWorkspace();
  source = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'The Lamp' }));
  await source.writeVersion(1, { 'draft/one.md': 'An old one.\n' });
  await source.writeVersion(2, { 'draft/one.md': ONE, 'draft/two.md': 'Unfinished.\n', 'draft/scratch.md': 'Perhaps a storm.\n' });
  await source.writeMeta({ ...(await source.readMeta()), notPublished: ['scratch.md'] });
  await source.writeAssistant('assistant/sauce/characters/mara.md', SAUCE);
  await source.writeAssistant('assistant/authorizations.md', '- You work out the tides.\n- You write the storm.\n');
  await source.writeAssistant('assistant/coaching/drafter.md', '- Shorter.\n');
  await saveCanvasFile(source, 'output/v0002/draft/two.md', TWO);
  await addIntents(source, [{ source: 'chat', summary: 'Make Ned kinder', detail: '', verbatim: [], authorRef: 'author/chat/x.md' }]);
});
afterEach(() => t.cleanup());

const begin = async () => t.workspace.project((await startSequel(t.workspace, source, { name: 'The Lamp II', permissions: ['You work out the tides.'], unsaved: [] })).path);
async function act(store: ProjectStore, a: SequelAction): Promise<SequelView> {
  await actOnSequel(store, a);
  const job = listJobs(store.projectId)[0];
  if (job) await jobEnded(store.projectId, job.id);
  return sequelView(store);
}
const texts = async (store: ProjectStore, group: Parameters<typeof sequelFacts>[1]) => (await sequelFacts(store, group, '')).facts.map((f) => f.text);

describe('starting a sequel', () => {
  it('says what it takes: the draft with waiting edits, notes, and requests that are not text yet', async () => {
    expect(await planSequel(source)).toMatchObject({ version: 2, book: ['one.md', 'two.md'], notes: ['scratch.md'], edited: ['two.md'], requests: ['Make Ned kinder'], permissions: ['You work out the tides.', 'You write the storm.'] });
  });

  it('makes a project that stands alone, with the book, no draft, no sauce and no history, and asks no model', async () => {
    const next = await begin();
    expect(await previousChapters(next)).toEqual({ 'previous/book-1/one.md': ONE, 'previous/book-1/two.md': TWO });
    expect(await next.latestVersion()).toBe(0);
    expect(await readSauce(next).catch(() => ({}))).toEqual({});
    expect(await next.read('assistant/authorizations.md')).toContain('tides');
    expect(await next.read('assistant/authorizations.md')).not.toContain('storm');
    expect(await next.read('assistant/coaching/drafter.md')).toContain('Shorter');
    expect((await next.listFiles('author/uploads')).length).toBe(1);
    expect(await next.exists('assistant/summaries')).toBe(false);
    expect((await next.readMeta()).sequel).toEqual({ of: 'The Lamp', settingUp: true });
    expect((await source.readMeta()).sequel).toBeUndefined();
    expect(fake.calls).toEqual([]);
  });

  it('takes typing the author chose to include, over the saved text', async () => {
    const { path } = await startSequel(t.workspace, source, { name: 'X', permissions: [], unsaved: [{ path: 'output/v0002/draft/one.md', content: 'Typed.\n' }] });
    expect((await previousChapters(t.workspace.project(path)))['previous/book-1/one.md']).toBe('Typed.\n');
  });

  it('keeps the chat and merges waiting until the setup is finished', async () => {
    const next = await begin();
    await expect(sendChat(next, 'Hello')).rejects.toThrow(/Finish setting up/);
    await expect(mergeNow(next)).rejects.toThrow(/Finish setting up/);
  });
});

describe('checking the old facts against the book', () => {
  it('lets in only what the book says or leaves open, and asks about the rest', async () => {
    const next = await begin();
    const v = await act(next, { action: 'check' });
    expect(v.problem).toBeNull();
    expect(v.stage).toBe('review');
    expect(await texts(next, 'book')).toEqual(['Mara owns the lighthouse.', "Mara's brother is called Tim.", 'Ned watched Mara light the lamp.']);
    expect(await texts(next, 'background')).toEqual(['Mara dislikes tea.']);
    expect(await texts(next, 'contradicted')).toEqual(["Mara's brother is called Tom."]);
    // Sauce says a draft had it, and the book does not: the author cut it.
    expect(await texts(next, 'cut')).toEqual(['Mara was a dancer once.']);
    expect(await texts(next, 'plan')).toEqual(['Mara sells the boat (chapter 9).', 'Ned burns the pier.']);
    // The book's own clash, and a fact whose quotation is not in the book even when asked again.
    expect(v.questions.map((q) => q.text)).toEqual(['Is the lamp nine years old, or seven?', 'The agent could not quote the book for it.']);
    expect(fake.names().filter((n) => n === 'continuity_sequel-judge')).toHaveLength(2);
  });

  it('splits a fact the book shows only in part, and takes a drafted scene that is gone as cut, not as an idea', async () => {
    use({
      'continuity_sequel-judge': (req) => ({
        verdicts: factLines(req).map((f) => {
          if (f.text.startsWith('Mara owns')) return { id: f.id, ...JUDGE[f.text], text: 'Mara owns the lighthouse.', rest: 'Its door is red.' };
          return f.text.startsWith('Mara was') ? { id: f.id, verdict: 'plan' } : { id: f.id, verdict: 'silent' };
        }),
      }),
    });
    const next = await begin();
    const v = await act(next, { action: 'check' });
    expect(await texts(next, 'book')).toContain('Mara owns the lighthouse.');
    expect(await texts(next, 'cut')).toEqual(expect.arrayContaining(['Its door is red.', 'Mara was a dancer once.']));
    expect(await texts(next, 'plan')).toEqual([]);
    expect(v.questions).toHaveLength(1);
  });

  it('asks about a fact a second reader does not find in its passage', async () => {
    use({ 'producer_sequel-proof': (req) => ({ fails: [{ id: /### (\S+)\n\nFact: Mara owns/.exec(promptOf(req))?.[1], why: 'She may only rent it.' }] }) });
    const next = await begin();
    const v = await act(next, { action: 'check' });
    expect(v.questions.map((q) => q.text)).toContain('She may only rent it.');
    expect(await texts(next, 'book')).not.toContain('Mara owns the lighthouse.');
  });

  it('goes on where it stopped, without paying again for finished calls', async () => {
    use({ 'producer_sequel-proof': () => { throw Object.assign(new Error('{"code":402}'), { status: 402 }); } });
    const next = await begin();
    const stopped = await act(next, { action: 'check' });
    expect(stopped).toMatchObject({ stage: 'ready', problem: expect.stringMatching(/out of funds/) });
    use();
    expect((await act(next, { action: 'check' })).stage).toBe('review');
    expect(fake.names()).toEqual(['producer_sequel-proof']);
  });
});

describe('the review', () => {
  it('shows what an instruction does before it is applied, answers questions by it, and undoes it whole', async () => {
    const next = await begin();
    await act(next, { action: 'check' });
    const offered = await act(next, { action: 'instruct', text: "Don't include anything about Ned" });
    expect(offered.proposal).toMatchObject({ understood: 'Ned is not in this book.', effect: { leavesOut: 1, answers: 1, stillOpen: 1 } });
    expect(offered.questions.filter((q) => q.answer === null)).toHaveLength(2);
    const applied = await act(next, { action: 'apply_rule' });
    expect(applied.questions.find((q) => q.about.includes('Mara forgave Ned.'))).toMatchObject({ answer: 'Left out', byRule: true });
    const undone = await act(next, { action: 'undo_rule', id: applied.rules[0]?.id ?? '' });
    expect(undone.questions.filter((q) => q.answer === null)).toHaveLength(2);
    expect(undone.counts.book).toEqual({ total: 3, included: 3 });
  });

  it('works out an instruction given before the check', async () => {
    const next = await begin();
    await act(next, { action: 'instruct', text: "Don't include anything about Ned" });
    expect(fake.calls).toEqual([]);
    const v = await act(next, { action: 'check' });
    expect(v.questions.filter((q) => q.answer === null).map((q) => q.text)).toEqual(['Is the lamp nine years old, or seven?']);
    expect(v.rules).toMatchObject([{ text: "Don't include anything about Ned", understood: 'Ned is not in this book.' }]);
  });

  it('never lets in what the book contradicts, and lets the author bring back a cut', async () => {
    const next = await begin();
    await act(next, { action: 'check' });
    const fact = async (g: 'contradicted' | 'cut') => (await sequelFacts(next, g, '')).facts[0];
    await act(next, { action: 'switch_fact', id: (await fact('contradicted'))?.id ?? '', included: true });
    await act(next, { action: 'switch_fact', id: (await fact('cut'))?.id ?? '', included: true });
    expect((await fact('contradicted'))?.included).toBe(false);
    expect((await fact('cut'))?.included).toBe(true);
  });
});

describe('finishing', () => {
  const setUp = async () => {
    const next = await begin();
    await act(next, { action: 'check' });
    const v = await sequelView(next);
    await act(next, { action: 'answer', id: v.questions[0]?.id ?? '', option: 1, words: '' });
    await expect(actOnSequel(next, { action: 'write_ending' })).rejects.toThrow(/Answer the question left/);
    await act(next, { action: 'answer', id: v.questions[1]?.id ?? '', option: null, words: 'Mara has not forgiven Ned.' });
    const ended = await act(next, { action: 'write_ending' });
    expect(ended).toMatchObject({ stage: 'ending', ending: 'Mara is at the lamp.' });
    expect(await actOnSequel(next, { action: 'finish', ending: 'Mara is at the lamp, alone.' })).toBeNull();
    return next;
  };

  it('writes sauce from what was let in, opens the chat, and clears the setup away', async () => {
    const next = await setUp();
    const sauce = await readSauce(next);
    expect(sauce['characters/mara.md']).toBe(
      [
        '# Mara',
        '## Life',
        '- Mara owns the lighthouse. {story · ai · previous · fact}\n- Mara dislikes tea. {story · ai · background · fact}\n- Mara\'s brother is called Tim. {story · ai · previous · fact}\n- Mara has not forgiven Ned. {story · author · background · fact}\n',
      ].join('\n\n'),
    );
    expect(sauce['notes.md']).toContain('The lamp is seven years old. {story · author · previous · fact}');
    expect(sauce['notes.md']).not.toContain('nine');
    expect(await next.read('assistant/previous/ideas.md')).toContain('Ned burns the pier.');
    expect(await next.read('assistant/previous/left-out.md')).toContain('dancer');
    expect(await readChat(next)).toMatchObject([{ role: 'producer', text: 'Mara is at the lamp. What now?' }]);
    expect(await next.exists('assistant/sequel')).toBe(false);
    expect((await next.readMeta()).sequel?.settingUp).toBe(false);
  });

  it('tells the Producer and every merge how the book ended, and lets them open its chapters', async () => {
    const next = await setUp();
    use({ producer_chat: () => ({ reply: 'Noted.' }), 'continuity_sauce-update': () => ({ files: [] }) });
    await sendChat(next, 'A year has passed.');
    const chat = promptOf(fake.calls.find((c) => c.json?.name === 'producer_chat'));
    expect(chat).toContain('Mara is at the lamp, alone.');
    expect(chat).toContain('scratch.md');
    expect(promptOf(fake.calls.find((c) => c.json?.name === 'producer_read-files'))).toContain('previous/book-1/one.md');
    await addIntents(next, [{ source: 'chat', summary: 'Start a year later', detail: '', verbatim: [], authorRef: 'author/chat/x.md' }]);
    await mergeNow(next);
    expect(promptOf(fake.calls.find((c) => c.json?.name === 'continuity_sauce-update'))).toContain('Mara is at the lamp, alone.');
  });

  it('starts a third book with both earlier ones', async () => {
    const next = await setUp();
    await next.writeVersion(1, { 'draft/one.md': 'A year on.\n' });
    const { path } = await startSequel(t.workspace, next, { name: 'III', permissions: [], unsaved: [] });
    expect(Object.keys(await previousChapters(t.workspace.project(path)))).toEqual(['previous/book-1/one.md', 'previous/book-1/two.md', 'previous/book-2/one.md']);
  });
});

describe('facts of the previous book', () => {
  const OLD = '- Mara owns the lighthouse. {story · ai · previous · fact}';
  it('come back when a write drops or rewords them, unless the author took them out', () => {
    const before = { 'mara.md': `# Mara\n\n${OLD}\n` };
    const after: Record<string, string> = { 'mara.md': '# Mara\n\n- Mara rents the lighthouse. {story · ai · planned · fact}\n' };
    expect(keepPreviousFacts(before, after, {})).toHaveLength(1);
    expect(after['mara.md']).toContain(OLD);
    expect(after['mara.md']).toContain('rents');
    const gone = {};
    expect(keepPreviousFacts(before, gone, {})).toHaveLength(1);
    expect(keepPreviousFacts(before, {}, { 'mara.md': '# Mara\n' })).toEqual([]);
  });
});
