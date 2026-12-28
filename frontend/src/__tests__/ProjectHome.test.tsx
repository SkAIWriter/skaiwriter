import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { MergeRecord, ProjectState } from '@skai/shared';
import { ProjectHome } from '../components/ProjectHome';
import { ALL_SAMPLES, CONFIGURING, NOT_MERGING } from './mergeSamples';

vi.mock('../api/client', () => ({
  api: {
    publishZipUrl: () => '/zip',
    overview: () =>
      Promise.resolve({ version: 1, chapters: 3, words: 1200, pictures: 0, lastWorkedAt: null, outputs: { pdfs: [], pdfsOutdated: false, covers: 0, currentCover: null, ebookProblem: null, audio: false } }),
  },
}));

const openMerge = vi.fn();
const openChat = vi.fn();
function show(merge: MergeRecord, latestVersion: number, chatOpen = false, excludedFiles: string[] = []) {
  // Only what the home page reads.
  const project = { id: 'Pond Book', meta: { fields: {} }, latestVersion, cost: { totalUsd: 12, capUsd: 50 }, excludedFiles, merge } as unknown as ProjectState;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProjectHome pid="p" project={project} chatOpen={chatOpen} onOpenChat={openChat} onOpenMerge={openMerge} onOpenFile={vi.fn()} onAskProducer={vi.fn()} />
    </QueryClientProvider>,
  );
}
const mergeButtons = () => screen.queryAllByRole('button', { name: /merge/i });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const withMerge = ALL_SAMPLES.filter(([, r]) => r.state !== 'not_merging');

describe('the project home page', () => {
  it('has a sample of every state that offers the merge', () => {
    expect(new Set(withMerge.map(([, r]) => r.state))).toEqual(new Set(['configuring', 'running', 'paused', 'approving']));
  });

  it.each(withMerge)('offers the merge once (%s), above what can be published', async (_name, record) => {
    show(record, 1);
    const publish = await screen.findByText('Ready to publish');
    expect(mergeButtons()).toHaveLength(1);
    const button = screen.getByRole('button', { name: 'Review and merge changes' });
    expect(button.compareDocumentPosition(publish) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/to get started/)).toBeNull();
    fireEvent.click(button);
    expect(openMerge).toHaveBeenCalledOnce();
  });

  it('offers only publishing when nothing waits', async () => {
    show(NOT_MERGING, 1);
    await screen.findByText('Ready to publish');
    expect(mergeButtons()).toHaveLength(0);
    expect(screen.queryByText(/to get started/)).toBeNull();
  });

  it('names the excluded files before publishing, and goes on only when told to', async () => {
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    show(NOT_MERGING, 1, false, ['notes.md', 'scratchpad.md']);
    const zip = await screen.findByRole('button', { name: /Download everything/ });
    fireEvent.click(zip);
    expect(screen.getByText('The following files are excluded from publication:')).toBeTruthy();
    expect(screen.getByText('scratchpad.md')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(download).not.toHaveBeenCalled();
    fireEvent.click(zip);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(download).toHaveBeenCalledOnce();
    cleanup();

    // With every file included there is nothing to warn about.
    show(NOT_MERGING, 1);
    fireEvent.click(await screen.findByRole('button', { name: /Download everything/ }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(download).toHaveBeenCalledTimes(2);
    download.mockRestore();
  });

  it('offers a first merge without publishing when there is no version', () => {
    show(CONFIGURING, 0);
    expect(mergeButtons()).toHaveLength(1);
    expect(screen.queryByText('Ready to publish')).toBeNull();
  });

  it('says to chat with the Producer when there is nothing to merge or publish', () => {
    show(NOT_MERGING, 0);
    expect(screen.getByText('Chat with the Producer to get started')).toBeTruthy();
    expect(screen.getByText('Words in publication')).toBeTruthy();
    expect(mergeButtons()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Open the Producer' }));
    expect(openChat).toHaveBeenCalledOnce();
  });
});
