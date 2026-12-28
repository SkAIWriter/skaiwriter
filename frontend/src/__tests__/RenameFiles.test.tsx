import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api/client';
import { RenameFiles } from '../components/RenameFiles';
import { readUnsaved, writeUnsaved } from '../lib/drafts';

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const show = (over: { merging?: boolean } = {}) => {
  const onRenamed = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RenameFiles pid="p" version={3} names={['chapter-10.md', 'chapter-2.md', 'chapter-1.md']} merging={over.merging ?? false} requestsWaiting={false} onRenamed={onRenamed} onClose={() => {}} />
    </QueryClientProvider>,
  );
  return onRenamed;
};
const name = (file: string, to: string) => fireEvent.change(screen.getByLabelText(`New name for ${file}`), { target: { value: to } });
const save = () => screen.getByRole('button', { name: 'Save as v0004' }) as HTMLButtonElement;

describe('renaming draft files', () => {
  it('swaps two chapters, shows their new places, and moves unsaved typing with them', async () => {
    const rename = vi.spyOn(api, 'renameDraft').mockResolvedValue({ version: 4 });
    writeUnsaved('p', 'output/v0003/draft/chapter-1.md', 'typing in one');
    writeUnsaved('p', 'output/v0003/draft/chapter-2.md', 'typing in two');
    const onRenamed = show();
    expect(save().disabled).toBe(true);
    name('chapter-1.md', 'chapter-2');
    expect(screen.getByText('Two files would be named chapter-2.md.')).toBeTruthy();
    expect(save().disabled).toBe(true);
    name('chapter-2.md', 'chapter-1');
    expect(screen.getByText('1 → 2')).toBeTruthy();
    expect(screen.getByText('2 → 1')).toBeTruthy();
    fireEvent.click(save());
    await waitFor(() => expect(screen.getByText(/^Saved as v0004/)).toBeTruthy());
    expect(rename).toHaveBeenCalledWith('p', {
      version: 3,
      files: [
        { from: 'chapter-1.md', to: 'chapter-2.md' },
        { from: 'chapter-2.md', to: 'chapter-1.md' },
      ],
      updateSauce: true,
    });
    expect(readUnsaved('p', 'output/v0004/draft/chapter-2.md')).toBe('typing in one');
    expect(readUnsaved('p', 'output/v0004/draft/chapter-1.md')).toBe('typing in two');
    expect(readUnsaved('p', 'output/v0003/draft/chapter-1.md')).toBeNull();
    expect(onRenamed).toHaveBeenCalledWith(expect.arrayContaining([{ from: 'output/v0003/draft/chapter-10.md', to: 'output/v0004/draft/chapter-10.md' }]));
  });

  it('waits for a merge to finish', () => {
    show({ merging: true });
    name('chapter-1.md', 'prologue');
    expect(save().disabled).toBe(true);
    expect(screen.getByText(/A merge is in progress/)).toBeTruthy();
  });
});
