import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import { FACT_GROUPS, type SequelAction, type SequelPlan, type SequelView, type StartSequel } from '@skai/shared';
import { SequelDialog } from '../components/SequelDialog';
import { SequelSetup } from '../components/SequelSetup';
import { writeUnsaved } from '../lib/drafts';

const BASE: SequelView = {
  of: 'The Lamp (v0002)',
  stage: 'review',
  running: null,
  problem: null,
  factsToCheck: 1200,
  rules: [],
  proposal: null,
  questions: [{ id: 'q1', text: 'Is the lamp nine years old, or seven?', options: ['Nine', 'Seven', 'Leave it out'], about: ['one.md: “nine years old”'], answer: null, byRule: false }],
  counts: Object.fromEntries(FACT_GROUPS.map((g) => [g, { total: 2, included: 1 }])) as SequelView['counts'],
  ending: '',
  estimate: { checkUsd: 12, ruleUsd: 0.4, endingUsd: 1, exceedsCap: false },
};
const PLAN: SequelPlan = { suggestedName: 'The Lamp sequel', version: 2, book: ['one.md'], notes: ['scratch.md'], edited: ['one.md'], requests: ['Make Ned kinder'], mergeOpen: false, permissions: ['You work out the tides.', 'You write the storm.'] };

let view: SequelView;
const act = vi.fn(async (_pid: string, a: SequelAction): Promise<{ view: SequelView | null }> => ({ view: a.action === 'finish' ? null : view }));
const start = vi.fn(async (_pid: string, _body: StartSequel) => ({ path: 'x', pid: 'eA' }));
vi.mock('../api/client', () => ({
  api: {
    sequel: async () => view,
    sequelPlan: async () => PLAN,
    startSequel: (pid: string, body: StartSequel) => start(pid, body),
    actOnSequel: (pid: string, a: SequelAction) => act(pid, a),
    sequelFacts: async () => ({ total: 1, facts: [{ id: 'f1', file: 'mara.md', section: 'Life', text: 'Her brother is Tom.', was: '', group: 'contradicted', included: false, canInclude: false, chapter: 'one.md', quote: 'Her brother Tim', why: 'He is Tim.' }] }),
  },
}));

const done = vi.fn();
const wrap = (ui: React.ReactElement) => render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider></MemoryRouter>);
const show = (v: Partial<SequelView>) => {
  view = { ...BASE, ...v };
  return wrap(<SequelSetup pid="p" onDone={done} />);
};
const disabled = (name: string | RegExp) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('starting a sequel', () => {
  it('names what stays behind, offers typing never added, and carries only the permissions ticked', async () => {
    writeUnsaved('p', 'output/v0002/draft/one.md', 'Typed.');
    wrap(<SequelDialog pid="p" version={2} onClose={vi.fn()} />);
    expect(await screen.findByText('Make Ned kinder')).toBeTruthy();
    fireEvent.click(screen.getByLabelText('You work out the tides.'));
    fireEvent.click(screen.getByRole('button', { name: 'Start the sequel' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith('p', { name: 'The Lamp sequel', permissions: ['You work out the tides.'], unsaved: [{ path: 'output/v0002/draft/one.md', content: 'Typed.' }] }));
  });
});

describe('setting it up', () => {
  it('shows the cost before the check', async () => {
    show({ stage: 'ready' });
    expect(await screen.findByText('About $12.00')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Start the check' }));
    await waitFor(() => expect(act).toHaveBeenCalledWith('p', { action: 'check' }));
  });

  it('waits for the questions, and takes an answer in the author’s own words', async () => {
    show({});
    expect(await screen.findByText('1 question for you')).toBeTruthy();
    expect(disabled('Next: where the book ends')).toBe(true);
    fireEvent.change(screen.getByLabelText('Say it your way'), { target: { value: 'Eight' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use this' }));
    await waitFor(() => expect(act).toHaveBeenCalledWith('p', { action: 'answer', id: 'q1', option: null, words: 'Eight' }));
  });

  it('shows what an instruction changes before it is applied', async () => {
    show({ proposal: { id: 'r', text: 'Nothing about Ned', understood: 'Ned is out.', effect: { leavesOut: 112, bringsIn: 0, rewords: 0, adds: 0, answers: 37, stillOpen: 3 }, examples: { leavesOut: ['Ned waits.'], bringsIn: [], rewords: [], adds: [] } } });
    expect(await screen.findByText('Leaves out 112 facts, answers 37 questions. 3 questions will still need you.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(act).toHaveBeenCalledWith('p', { action: 'apply_rule' }));
  });

  it('will not let in a fact the book contradicts', async () => {
    show({});
    const kinds = within(await screen.findByRole('group', { name: 'Kinds of fact' }));
    fireEvent.click(kinds.getByRole('button', { name: /The book says otherwise/ }));
    expect(((await screen.findByLabelText('Include: Her brother is Tom.')) as HTMLInputElement).disabled).toBe(true);
  });

  it('finishes with the ending as the author left it', async () => {
    show({ stage: 'ending', ending: 'She is at the lamp.' });
    fireEvent.change(await screen.findByLabelText('Where the book ends'), { target: { value: 'She has gone.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve, and start steering' }));
    await waitFor(() => expect(done).toHaveBeenCalled());
    expect(act).toHaveBeenCalledWith('p', { action: 'finish', ending: 'She has gone.' });
  });
});
