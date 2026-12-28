import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FileEditor } from '../components/FileEditor';

let included: boolean | null = true;
const set = vi.fn(async (_pid: string, _path: string, value: boolean) => {
  included = value;
  return { ok: true };
});
vi.mock('../api/client', () => ({
  api: {
    file: (_pid: string, path: string) => Promise.resolve({ path, content: 'The pond was still.', editMode: 'intent', pendingEdit: null, inPublication: included }),
    setInPublication: (pid: string, path: string, value: boolean) => set(pid, path, value),
    attemptUrl: () => '',
    pictureUrl: () => '',
  },
}));
// The text editor needs a real browser's layout.
vi.mock('@uiw/react-codemirror', async (original) => ({ ...(await original<typeof import('@uiw/react-codemirror')>()), default: () => null }));
vi.stubGlobal('matchMedia', () => ({ matches: false }));

const PATH = 'output/v0002/draft/scratchpad.md';
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FileEditor pid="p" path={PATH} onOpenMerge={vi.fn()} />
    </QueryClientProvider>,
  );
const WARNING = 'NOT INCLUDED IN PUBLICATION';

afterEach(() => {
  cleanup();
  included = true;
});

describe('Included in Publication', () => {
  it('is ticked at first; unticking it warns, and ticking it again takes the warning away', async () => {
    show();
    const box = (await screen.findByRole('checkbox', { name: 'Included in Publication' })) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(screen.queryByText(WARNING)).toBeNull();
    fireEvent.click(box);
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', WARNING);
    await waitFor(() => expect(box.disabled).toBe(false));
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    await waitFor(() => expect(screen.queryByText(WARNING)).toBeNull());
    expect(set.mock.calls).toEqual([['p', PATH, false], ['p', PATH, true]]);
  });

  it('is not offered where it means nothing, such as sauce or an older version', async () => {
    included = null;
    show();
    await screen.findByText('scratchpad.md');
    expect(screen.queryByRole('checkbox', { name: 'Included in Publication' })).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});
