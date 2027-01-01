import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { SearchResults, UnsavedTexts } from '@skai/shared';
import { SearchDialog, type SearchState } from '../components/SearchDialog';
import { writeUnsaved } from '../lib/drafts';
import { locate } from '../lib/findText';

const hit = (from: number) => ({ from, before: 'A red ', text: 'fox', after: ` number ${from}` });
const RESULTS: SearchResults = {
  total: 7,
  files: [
    { path: 'output/v0002/draft/chapter-01.md', group: 'draft', name: 'chapter-01.md', at: null, version: 2, total: 6, hits: [1, 2, 3, 4, 5, 6].map(hit) },
    { path: 'author/chat/x.md', group: 'notes', name: 'make the fox smarter', at: '2026-12-28T12:00:00.000Z', version: null, total: 1, hits: [hit(9)] },
  ],
};
const search = vi.fn(async (_pid: string, words: string, _older: boolean, _unsaved: UnsavedTexts) => (words === 'fox' ? RESULTS : { files: [], total: 0 }));
vi.mock('../api/client', () => ({ api: { search: (pid: string, words: string, older: boolean, unsaved: UnsavedTexts) => search(pid, words, older, unsaved) } }));

const opened = vi.fn();
function Page() {
  const [state, setState] = useState<SearchState>({ words: '', older: false });
  return <SearchDialog pid="p" state={state} onChange={setState} onOpenHit={opened} onClose={vi.fn()} />;
}
const type = (words: string) => fireEvent.change(screen.getByLabelText('Words to find'), { target: { value: words } });

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe('search', () => {
  it('lists links by group; a click opens the file at those words', async () => {
    render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
    type('fox');
    expect(await screen.findByText('7 places in 2 files')).toBeTruthy();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Draft', 'What you said and uploaded']);
    expect(screen.queryByRole('button', { name: /number 6/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    fireEvent.click(screen.getByRole('button', { name: /number 6/ }));
    expect(opened).toHaveBeenCalledWith('output/v0002/draft/chapter-01.md', hit(6));
  });

  it('sends typing that is not saved yet, for this project only', async () => {
    writeUnsaved('p', 'output/v0002/draft/chapter-01.md', 'A badger.');
    writeUnsaved('other', 'output/v0001/draft/x.md', 'Not this.');
    render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
    type('badger');
    await waitFor(() => expect(search).toHaveBeenCalledWith('p', 'badger', false, { 'output/v0002/draft/chapter-01.md': 'A badger.' }));
  });

  it('says when nothing was found, and that older versions were left out', async () => {
    render(<QueryClientProvider client={new QueryClient()}><Page /></QueryClientProvider>);
    type('heron');
    expect(await screen.findByText(/Nothing found for “heron”\. Older versions were not searched/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Also search older versions/));
    await waitFor(() => expect(search).toHaveBeenLastCalledWith('p', 'heron', true, {}));
  });
});

describe('going to the words', () => {
  it('uses the place found, or the nearest one when the text has moved', () => {
    const doc = 'fox and fox and fox';
    expect(locate(doc, { from: 8, text: 'fox' })).toBe(8);
    expect(locate(doc, { from: 10, text: 'fox' })).toBe(8);
    expect(locate(doc, { from: 14, text: 'fox' })).toBe(16);
    expect(locate(doc, { from: 90, text: 'fox' })).toBe(16);
    expect(locate(doc, { from: 0, text: 'heron' })).toBeNull();
  });
});
