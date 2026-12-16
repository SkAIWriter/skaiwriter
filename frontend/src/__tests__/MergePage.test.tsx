import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MergeActionRequest, MergeRecord } from '@skai/shared';
import { MergePage } from '../components/merge/MergePage';
import type { MergeClient } from '../components/merge/mergeClient';
import { ACTION_WORDS, REASON_TITLES, STATE_WORDS } from '../components/merge/mergeWords';
import { ALL_SAMPLES, APPROVING, CONFIGURING, PAUSED, RUNNING } from './mergeSamples';

afterEach(() => cleanup());

/** Render the page from a record alone, with a stub in place of the server. */
function show(record: MergeRecord) {
  const sent: MergeActionRequest[] = [];
  const client: MergeClient = {
    act: vi.fn(async (req: MergeActionRequest) => {
      sent.push(req);
      return record;
    }),
    estimate: vi.fn(async () => ({ likelyUsd: 2.5, mostUsd: 11, suggestedBudgetUsd: 10, exceedsCap: false, calls: 30 })),
    change: vi.fn(async (path: string) => ({ change: { path, kind: 'draft' as const, before: 'Old.\n', after: 'New.\n', intentIds: [], rewritesVerbatim: [], writtenBy: [] }, ensemble: null })),
    setIntentDropped: vi.fn(async () => ({})),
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
  return { client, sent, onAskProducer, update };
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
    expect(screen.getByText('13 min')).toBeTruthy();
    for (const s of APPROVING.report) {
      expect(screen.getByText(s.title)).toBeTruthy();
      expect(screen.getByText(s.gist)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('button', { name: /A sensitivity read/ }));
    expect(screen.getByText('All fine.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://example.com/guide' })).toBeTruthy();
  });

  it('accepts with a change unticked, and its reason', async () => {
    const { sent } = show(APPROVING);
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.accept.label }));
    const dialog = screen.getByRole('dialog', { name: 'Accept the merge as v0004' });
    fireEvent.click(within(dialog).getByRole('checkbox', { name: 'Include chapter-01.md' }));
    fireEvent.change(within(dialog).getByPlaceholderText(/Why\?/), { target: { value: 'Too gloomy' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Accept and save v0004' }));
    await waitFor(() => expect(sent).toEqual([{ action: 'accept', excludedChanges: [{ path: 'draft/chapter-01.md', reason: 'Too gloomy' }] }]));
  });

  it('merges again with comments and the recommendations', async () => {
    const { sent } = show(APPROVING);
    fireEvent.click(screen.getByRole('button', { name: ACTION_WORDS.merge_again.label }));
    const dialog = screen.getByRole('dialog', { name: 'Merge again' });
    fireEvent.change(within(dialog).getByPlaceholderText('In your own words.'), { target: { value: 'The public beach.' } });
    fireEvent.click(await within(dialog).findByRole('button', { name: /^Merge again \(likely/ }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ action: 'merge_again', comments: 'The public beach.', recommendations: true });
  });
});
