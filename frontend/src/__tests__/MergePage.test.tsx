import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MergeActionRequest, MergeRecord, MergeReviewPatch } from '@skai/shared';
import { MergePage } from '../components/merge/MergePage';
import type { MergeClient } from '../components/merge/mergeClient';
import { readUnsaved, writeUnsaved } from '../lib/drafts';
import { ACTION_WORDS, REASON_TITLES, STATE_WORDS } from '../components/merge/mergeWords';
import { ALL_SAMPLES, APPROVING, CONFIGURING, NOT_MERGING, PAUSED, PAUSED_WITH_RESULT, RUNNING, WANTS_MORE } from './mergeSamples';

// jsdom has no scrolling.
const scrolled = vi.fn();
Element.prototype.scrollIntoView = scrolled;

afterEach(() => {
  cleanup();
  scrolled.mockClear();
  localStorage.clear();
});

/** Render the page from a record alone, with a stub in place of the server. */
function show(record: MergeRecord, failReview = false) {
  const patches: MergeReviewPatch[] = [];
  const sent: MergeActionRequest[] = [];
  const client: MergeClient = {
    act: vi.fn(async (req: MergeActionRequest) => {
      sent.push(req);
      return record;
    }),
    estimate: vi.fn(async () => ({ likelyUsd: 2.5, mostUsd: 11, suggestedBudgetUsd: 10, exceedsCap: false, calls: 30 })),
    change: vi.fn(async (path: string) => ({
      change: { path, kind: 'draft' as const, before: 'Old.\n', after: 'New.\n', intentIds: [], rewritesVerbatim: [], writtenBy: [] },
      passages: [{ kind: 'change' as const, n: 0, before: 'Old rain.\n', after: 'New rain.\n' }, { kind: 'same' as const, text: 'Kept.\n' }, { kind: 'change' as const, n: 1, before: '', after: 'She wept.\n' }],
      patterns: { [`${path}#0`]: [{ before: 'Old', after: 'New' }], [`${path}#1`]: [{ before: '', after: 'She wept.\n' }] },
      ensemble: null,
    })),
    review: vi.fn(async (patch: MergeReviewPatch) => {
      patches.push(patch);
      if (failReview) throw new Error('This merge is no longer waiting for your review.');
      return record;
    }),
    setIntentDropped: vi.fn(async () => ({})),
    saveEdit: vi.fn(async () => ({})),
  };
  const onAskProducer = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (r: MergeRecord) => (
    <QueryClientProvider client={qc}>
      <MergePage pid="p" record={r} client={client} onChanged={() => undefined} onOpenFile={() => undefined} onAskProducer={onAskProducer} />
    </QueryClientProvider>
  );
  const view = render(page(record));
  /** The same page with a newer record, as a poll brings one. */
  const update = (r: MergeRecord) => view.rerender(page(r));
  return { client, sent, patches, onAskProducer, update };
}

describe('the merge page renders any record (spec §10.4)', () => {
  it.each(ALL_SAMPLES)('%s: says what is happening, marks its state, and offers exactly the record\'s actions', (_name, record) => {
    show(record);
    const words = STATE_WORDS[record.state](record);
    expect(screen.getByRole('heading', { name: words.title })).toBeTruthy();
    expect(screen.getByText(words.headline)).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'Merge state' })).getByText(/./, { selector: '[aria-current="step"]' })).toBeTruthy();
    // Every action the record offers is on the page; no other action is.
    const labels = Object.values(ACTION_WORDS).map((w) => w.label);
    const offered = record.actions.map((a) => (a.id === 'abandon' && record.state === 'running' ? 'Cancel the merge' : ACTION_WORDS[a.id].label));
    for (const label of offered) expect(screen.getByRole('button', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })).toBeTruthy();
    for (const label of labels.filter((l) => !offered.includes(l))) expect(screen.queryByRole('button', { name: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) })).toBeNull();
    expect(screen.queryByText('needs you') !== null).toBe(record.needsAuthor);
  });

  it.each(Object.entries(PAUSED))('paused for %s: shows why, in the engine\'s words, and who must act', (code, record) => {
    show(record);
    expect(screen.getByRole('heading', { name: REASON_TITLES[code] ?? 'The merge is paused' })).toBeTruthy();
    expect(screen.getByText(record.reason?.text ?? '')).toBeTruthy();
    expect(screen.getByText(record.reason?.owner === 'author' ? 'Waiting on you' : 'Waiting on a fix outside the app')).toBeTruthy();
    // The facts are one click away, not on the page.
    expect(screen.getByRole('img', { name: record.reason?.detail ?? '' })).toBeTruthy();
  });

  it("sends the author to the chat for the Producer's decision", () => {
    const { onAskProducer } = show(PAUSED.producer_decision as MergeRecord);
    fireEvent.click(screen.getByRole('button', { name: /Answer in the chat/ }));
    expect(onAskProducer).toHaveBeenCalledWith(expect.stringContaining('Should Jane be 62 or 72?'));
  });

  it('starts a merge with the intents ticked, the parameters and the guidance', async () => {
    const { sent } = show(CONFIGURING);
    expect(screen.getByText('Set aside: “An idea set aside”')).toBeTruthy();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include “Roger speaks French”' }));
    fireEvent.change(screen.getByPlaceholderText(/In your own words, e.g./), { target: { value: 'Keep it short.' } });
    const start = await screen.findByRole('button', { name: /^Start the merge \(likely about \$2\.50 a round\)/ });
    fireEvent.click(screen.getByRole('button', { name: /Use \$10\.00, suggested for 3 rounds/ }));
    fireEvent.click(start);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ action: 'start', intentIds: ['a1'], parameters: { ...CONFIGURING.parameters, budgetUsd: 10 }, guidance: 'Keep it short.' });
  });

  it('keeps an intent unticked when the list changes, and ticks only the one that is new', () => {
    const { update } = show(CONFIGURING);
    const box = (name: string) => screen.getByRole('checkbox', { name: `Include “${name}”` }) as HTMLInputElement;
    const [first, second] = CONFIGURING.intents;
    fireEvent.click(box(first?.summary ?? ''));
    expect(box(first?.summary ?? '').checked).toBe(false);
    // Another intent arrives from the chat while the author configures.
    const arrived = { ...(second ?? CONFIGURING.intents[0]), id: 'n9', summary: 'A late idea' } as MergeRecord['intents'][number];
    update({ ...CONFIGURING, intents: [...CONFIGURING.intents, arrived], waitingIntentIds: [...CONFIGURING.waitingIntentIds, 'n9'] });
    expect(box('A late idea').checked).toBe(true);
    expect(box(first?.summary ?? '').checked).toBe(false);
    expect(box(second?.summary ?? '').checked).toBe(true);
  });

  it('folds the intents away and back, and keeps the choices', () => {
    show(CONFIGURING);
    const total = CONFIGURING.waitingIntentIds.length;
    const summary = screen.getByText(`Intents to include (${total} of ${total})`);
    const group = summary.closest('details');
    expect(group?.open).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Include “Roger speaks French”' }));
    fireEvent.click(summary);
    expect(group?.open).toBe(false);
    expect(screen.getByText(`Intents to include (${total - 1} of ${total})`)).toBeTruthy();
    fireEvent.click(summary);
    expect(group?.open).toBe(true);
    expect((screen.getByRole('checkbox', { name: 'Include “Roger speaks French”' }) as HTMLInputElement).checked).toBe(false);
  });

  it('shows a running merge as the engine describes it, and asks before cancelling', async () => {
    const { sent } = show(RUNNING);
    expect(screen.getByText('Writing the chapter several ways and composing it')).toBeTruthy();
    expect(screen.getByText(/Stage 4 of 9 · Round 1 of at most 3 · \$1\.23 so far/)).toBeTruthy();
    expect(screen.getByText('1 more wait for the next merge.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the merge' }));
    expect(sent).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: ACTION_WORDS.abandon.label }));
    await waitFor(() => expect(sent).toEqual([{ action: 'abandon' }]));
  });

  it('resumes a merge paused at its budget with a bigger one', async () => {
    const { sent } = show(PAUSED.budget as MergeRecord);
    fireEvent.click(await screen.findByRole('button', { name: /Use \$10\.00/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ action: 'resume', parameters: { budgetUsd: 10 } });
  });

  it('shows the summary and the notes, any kind of section the same way', () => {
    show(APPROVING);
    expect(screen.getByText('Done after 2 rounds: the recommendations left are minor.')).toBeTruthy();
    expect(screen.getByText('$4.12')).toBeTruthy();
    expect(screen.getByText('2 in 13 min')).toBeTruthy();
    for (const s of APPROVING.report) {
      expect(screen.getByText(s.title)).toBeTruthy();
      expect(screen.getByText(s.gist)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: /A sensitivity read/ }));
    expect(screen.getByText('All fine.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://example.com/guide' })).toBeTruthy();
  });

  it('keeps the notes folded away: nothing in them needs the author', () => {
    show(APPROVING);
    expect(screen.getByText(/Nothing here needs you/).closest('details')?.open).toBe(false);
  });

  it('asks before leaving a stopped round for the last finished one', async () => {
    const { sent } = show(PAUSED_WITH_RESULT);
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.take_result.label }));
    expect(sent).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: ACTION_WORDS.take_result.label }));
    await waitFor(() => expect(sent).toEqual([{ action: 'take_result' }]));
  });

  it('compares the kinds of merge in a table', () => {
    show(CONFIGURING);
    fireEvent.click(screen.getByRole('button', { name: 'Compare the kinds of merge' }));
    const table = within(screen.getByRole('dialog', { name: 'What each kind of merge does' }));
    expect(table.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(expect.arrayContaining(['Full', 'Squash', 'As is']));
    const grammar = within(table.getByRole('row', { name: /^Grammar/ }));
    expect(grammar.getAllByRole('img').map((m) => m.getAttribute('aria-label'))).toEqual(['Partly', 'Yes', 'No']);
    fireEvent.click(table.getByText('Close'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('saves the author’s own edits as they are, and says what waits', async () => {
    const { sent } = show({ ...CONFIGURING, asIsIntentIds: ['b2'] });
    expect(screen.getByLabelText(/^Rounds at most/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /^As is/ }));
    // Settings for agents mean nothing here.
    expect(screen.queryByLabelText(/^Rounds at most/)).toBeNull();
    expect(screen.queryByText('Guidance for this merge (optional)')).toBeNull();
    expect(screen.getByText(/^1 edit will be saved as v0004, word for word/)).toBeTruthy();
    expect(screen.getByText(/^1 chosen intent needs an agent, so it waits/)).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Save as v0004' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(sent).toMatchObject([{ action: 'start', intentIds: ['b2'], parameters: { kind: 'as-is' } }]));
    cleanup();

    show(CONFIGURING);
    fireEvent.click(screen.getByRole('radio', { name: /^As is/ }));
    expect(screen.getByText('None of the chosen intents can be saved as they are.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Save as v0004' }) as HTMLButtonElement).disabled).toBe(true);
  });

  describe('edits typed but not added (Project N, 2026-12-28: a merge left them behind unseen)', () => {
    const CH1 = 'output/v0003/draft/chapter-01.md';
    const CH2 = 'output/v0003/draft/chapter-02.md';
    const list = () => screen.queryAllByRole('region', { name: 'Unsaved edits' });

    it('lists those of the current draft and sauce, and adds each as an intent', async () => {
      writeUnsaved('p', CH1, 'My fox.');
      writeUnsaved('p', 'assistant/sauce/nature.md', 'Foxes.');
      // An older version's text, another project's, and a file that is no intent are not offered.
      writeUnsaved('p', 'output/v0002/draft/chapter-09.md', 'Old.');
      writeUnsaved('q', CH2, 'Other.');
      writeUnsaved('p', 'assistant/agents/drafter.md', 'Prompt.');
      const { client } = show(NOT_MERGING);
      expect(screen.queryByText(STATE_WORDS.not_merging(NOT_MERGING).title)).toBeNull();
      expect(within(list()[0] as HTMLElement).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['sauce: nature.mdAdd as an intent', 'chapter-01.mdAdd as an intent']);
      fireEvent.click(screen.getAllByRole('button', { name: 'Add as an intent' })[1] as HTMLElement);
      await waitFor(() => expect(readUnsaved('p', CH1)).toBeNull());
      expect(client.saveEdit).toHaveBeenCalledExactlyOnceWith(CH1, 'My fox.');
      expect(readUnsaved('p', 'assistant/sauce/nature.md')).toBe('Foxes.');
      expect(readUnsaved('p', 'output/v0002/draft/chapter-09.md')).toBe('Old.');
    });

    it('asks before a merge starts without them', async () => {
      writeUnsaved('p', CH1, 'One.');
      writeUnsaved('p', CH2, 'Two.');
      const { client, sent } = show(CONFIGURING);
      const start = screen.getByRole('button', { name: new RegExp(`^${ACTION_WORDS.start.label}`) }) as HTMLButtonElement;
      await waitFor(() => expect(start.disabled).toBe(false));
      fireEvent.click(start);
      expect(sent).toHaveLength(0);
      // Added from the question itself: it closes, and nothing starts until the author says so again.
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Add all 2' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(vi.mocked(client.saveEdit).mock.calls).toEqual([[CH1, 'One.'], [CH2, 'Two.']]);
      expect(sent).toHaveLength(0);
      fireEvent.click(start);
      await waitFor(() => expect(sent).toHaveLength(1));
    });

    it('starts without them when the author says so, and keeps text that could not be added', async () => {
      writeUnsaved('p', CH1, 'One.');
      const { client, sent } = show(CONFIGURING);
      vi.mocked(client.saveEdit).mockRejectedValueOnce(new Error('No connection.'));
      fireEvent.click(screen.getByRole('button', { name: 'Add as an intent' }));
      expect(await screen.findByText(/No connection/)).toBeTruthy();
      expect(readUnsaved('p', CH1)).toBe('One.');
      const start = screen.getByRole('button', { name: new RegExp(`^${ACTION_WORDS.start.label}`) }) as HTMLButtonElement;
      await waitFor(() => expect(start.disabled).toBe(false));
      fireEvent.click(start);
      fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Go on without them' }));
      await waitFor(() => expect(sent).toHaveLength(1));
      expect(readUnsaved('p', CH1)).toBe('One.');
    });
  });

  it('continues a merge its budget stopped, with the money the author gives it', async () => {
    const { sent } = show(WANTS_MORE);
    const field = screen.getByLabelText('New budget for the whole merge (US$)') as HTMLInputElement;
    await waitFor(() => expect(field.value).toBe('25'));
    fireEvent.change(field, { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Continue merging' }));
    await waitFor(() => expect(sent).toEqual([{ action: 'continue', parameters: { ...WANTS_MORE.parameters, budgetUsd: 40 } }]));
  });

  it('reviews changes one at a time, then the decisions, then saves; each choice is kept as it is made', async () => {
    const { sent, patches } = show(APPROVING);
    const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
    click(ACTION_WORDS.accept.label);
    // Nothing is accepted by opening the review.
    expect(sent).toHaveLength(0);
    expect(screen.getByText('· passage 1 of 2')).toBeTruthy();
    expect((await screen.findByText('New')).closest('ins')).toBeTruthy();
    // The answer stays in view however long the change is, and no scroll box inside the page catches the wheel.
    const bar = screen.getByRole('group', { name: 'Your answer' });
    expect(bar.className).toContain('sticky');
    expect(within(bar).getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(screen.getByText('New').closest('[class*="overflow-y"]')).toBeNull();
    expect(scrolled).not.toHaveBeenCalled();
    click('Accept');
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(screen.getByText('· passage 2 of 2')).toBeTruthy();
    click('Reject…');
    fireEvent.change(screen.getByRole('textbox', { name: 'Why reject it?' }), { target: { value: 'Too gloomy' } });
    click('Reject this change');
    expect(screen.getByRole('heading', { name: 'characters/jane.md' })).toBeTruthy();
    click('Accept');

    // The last change leads on to the decisions.
    const first = screen.getByRole('listitem', { name: 'Decision 1' });
    fireEvent.click(within(first).getByRole('button', { name: "Do what's suggested" }));
    expect(within(first).getByText('You: do what is suggested')).toBeTruthy();
    const second = screen.getByRole('listitem', { name: 'Decision 2' });
    expect(within(second).queryByRole('button', { name: "Do what's suggested" })).toBeNull();
    fireEvent.click(within(second).getByRole('button', { name: 'Tell the Producer…' }));
    fireEvent.change(within(second).getByRole('textbox'), { target: { value: 'Move it to chapter 3.' } });
    fireEvent.click(within(second).getByRole('button', { name: 'Keep this for the next merge' }));
    await waitFor(() => expect(patches).toHaveLength(5));
    expect(patches).toEqual([
      { mergeId: 'm1', changes: { 'draft/chapter-01.md#0': { accept: true, reason: '' } } },
      { mergeId: 'm1', changes: { 'draft/chapter-01.md#1': { accept: false, reason: 'Too gloomy' } } },
      { mergeId: 'm1', changes: { 'sauce/characters/jane.md': { accept: true, reason: '' } } },
      { mergeId: 'm1', decisions: { 'question-0': { choice: 'suggested', text: '' } } },
      { mergeId: 'm1', decisions: { 'finding-2': { choice: 'tell', text: 'Move it to chapter 3.' } } },
    ]);

    click('Go on to saving');
    expect(screen.getByText(APPROVING.review?.outcome[0] ?? '')).toBeTruthy();
    const save = screen.getByRole('button', { name: 'Accept and save v0004' }) as HTMLButtonElement;
    await waitFor(() => expect(save.disabled).toBe(false));
    fireEvent.click(save);
    await waitFor(() => expect(sent).toEqual([{ action: 'accept' }]));
  });

  it('accepts everything still open at once, and leaves a rejection as it is', async () => {
    const answers = { changes: { 'draft/chapter-01.md#0': { accept: false, reason: '' } }, decisions: {} };
    const { patches } = show({ ...APPROVING, review: APPROVING.review && { ...APPROVING.review, answers } });
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.accept.label }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept all the rest (2)' }));
    await waitFor(() => expect(Object.keys(patches[0]?.changes ?? {})).toEqual(['draft/chapter-01.md#1', 'sauce/characters/jane.md']));
    // It leads on to what is left to decide; nothing is saved yet.
    expect(screen.getByRole('listitem', { name: 'Decision 1' })).toBeTruthy();
  });

  it('learns a pattern with an answer, says what it settled, and goes to the next change still open', async () => {
    const { client, patches, update } = show(APPROVING);
    const id = 'draft/chapter-01.md';
    const taught: MergeRecord = {
      ...APPROVING,
      review: APPROVING.review && {
        ...APPROVING.review,
        answers: { changes: { [`${id}#0`]: { accept: true, reason: '' }, [`${id}#1`]: { accept: true, reason: '', learned: true } }, decisions: {}, learned: { accept: [{ before: '  ', after: ' ' }], reject: [] } },
      },
    };
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.accept.label }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Learn this pattern' }));
    vi.mocked(client.review).mockImplementationOnce(async (patch) => {
      patches.push(patch);
      return taught;
    });
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect((await screen.findByRole('status')).textContent).toBe('Learned. 1 more change matched and was accepted.');
    expect(patches).toEqual([{ mergeId: 'm1', changes: { [`${id}#0`]: { accept: true, reason: '' } }, learn: true }]);
    expect(screen.getByRole('heading', { name: 'characters/jane.md' })).toBeTruthy();
    // What it learned is listed with its spaces visible, and can be taken back.
    update(taught);
    expect(screen.getByText('␣␣ → ␣')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Forget', hidden: true }));
    await waitFor(() => expect(patches.at(-1)).toEqual({ mergeId: 'm1', forget: { before: '  ', after: ' ' } }));
  });

  it('gives a squash no rounds, and its suggestions their own words', () => {
    show(CONFIGURING);
    fireEvent.click(screen.getByRole('radio', { name: /^Squash/ }));
    expect(screen.queryByLabelText(/^Rounds at most/)).toBeNull();
    expect(screen.queryByText('When the merge rounds end')).toBeNull();
    expect(screen.getByLabelText(/^Budget for the whole merge/)).toBeTruthy();
    expect(screen.getByLabelText('What to proofread')).toBeTruthy();
    cleanup();

    show({ ...APPROVING, parameters: { ...APPROVING.parameters, kind: 'squash' } });
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.accept.label }));
    fireEvent.click(screen.getByRole('button', { name: 'Reject…' }));
    expect(screen.getByText(/^This puts back the text of v0003 here/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /2\. Suggestions/ }));
    const first = within(screen.getByRole('listitem', { name: 'Decision 1' }));
    fireEvent.click(first.getByRole('button', { name: 'Approve' }));
    expect(first.getByText('for a full merge')).toBeTruthy();
  });

  it('comes back to where the author left the review', () => {
    const answers = { changes: { 'draft/chapter-01.md#0': { accept: true, reason: '' } }, decisions: {} };
    show({ ...APPROVING, review: APPROVING.review && { ...APPROVING.review, answers } });
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.accept.label }));
    expect(screen.getByText('· passage 2 of 2')).toBeTruthy();
  });

  it('shows a choice that could not be saved as not made', async () => {
    show(APPROVING, true);
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.accept.label }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    expect(await screen.findByText(/no longer waiting for your review/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /1\. Changes 0 of 3/ })).toBeTruthy();
  });
});
