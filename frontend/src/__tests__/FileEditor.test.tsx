import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FileEditor } from '../components/FileEditor';
import { currentPathOf, readUnsaved, writeUnsaved } from '../lib/drafts';

let included: boolean | null = true;
const set = vi.fn(async (_pid: string, _path: string, value: boolean) => {
  included = value;
  return { ok: true };
});
const TEXTS: Record<string, string> = {};
vi.mock('../api/client', () => ({
  api: {
    file: (_pid: string, path: string) => Promise.resolve({ path, content: TEXTS[path] ?? 'The pond was still.', editMode: 'intent', pendingEdit: null, inPublication: included }),
    setInPublication: (pid: string, path: string, value: boolean) => set(pid, path, value),
    attemptUrl: () => '',
    pictureUrl: () => '',
  },
}));
// The text editor needs a real browser's layout.
vi.mock('@uiw/react-codemirror', async (original) => ({ ...(await original<typeof import('@uiw/react-codemirror')>()), default: () => null }));
vi.stubGlobal('matchMedia', () => ({ matches: false }));

const PATH = 'output/v0002/draft/scratchpad.md';
const opened = vi.fn();
const show = (path = PATH, current: string | null = null) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <FileEditor pid="p" path={path} current={current} onOpenMerge={vi.fn()} onOpenFile={opened} />
    </QueryClientProvider>,
  );
const WARNING = 'NOT INCLUDED IN PUBLICATION';

afterEach(() => {
  cleanup();
  included = true;
  localStorage.clear();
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

describe('taking text from an older version into the current one', () => {
  const OLD = 'output/v0001/draft/one.md';
  const NOW = 'output/v0002/draft/one.md';
  const FOX = 'A fox leaps, and reads the north to do it.';
  TEXTS[OLD] = 'A fox leaps.\n\nIt was  cold.\n\nThe end.\n';
  TEXTS[NOW] = 'A fox leaps.\n\nIt was cold.\n\nThe end.\n';
  const compare = async () => {
    show(OLD, NOW);
    fireEvent.click(await screen.findByRole('button', { name: 'Compare with v0002' }));
    return within(await screen.findByRole('dialog', { name: 'one.md: v0001 compared with v0002' }));
  };

  it('is offered for a draft document of an older version only', () => {
    expect(currentPathOf(OLD, 2)).toBe(NOW);
    expect(currentPathOf(NOW, 2)).toBeNull();
    expect(currentPathOf('output/v0001/sauce/style.md', 2)).toBeNull();
  });

  it('marks typing never added, and puts only what is ticked into the current document as unsaved text', async () => {
    writeUnsaved('p', OLD, `${FOX}\n\nIt was  cold.\n\nThe end.\n`);
    const dialog = await compare();
    // The second difference is only what the later version changed.
    expect(dialog.getAllByRole('listitem').map((l) => l.textContent?.includes('your unsaved edit'))).toEqual([true, false]);
    expect((dialog.getByRole('button', { name: /^Apply/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(dialog.getByRole('button', { name: 'Tick my unsaved edits (1)' }));
    fireEvent.click(dialog.getByRole('button', { name: 'Apply 1 to v0002' }));
    expect(readUnsaved('p', NOW)).toBe(`${FOX}\n\nIt was cold.\n\nThe end.\n`);
    // The old copy is left alone, and saving is still the author's step.
    expect(readUnsaved('p', OLD)).toContain(FOX);
    fireEvent.click(screen.getByRole('button', { name: 'Open one.md in v0002' }));
    expect(opened).toHaveBeenCalledWith(NOW);
  });

  it('adds to what is already typed in the current document, and never over typing it has not seen', async () => {
    writeUnsaved('p', OLD, `${FOX}\n\nIt was  cold.\n\nThe end.\n`);
    writeUnsaved('p', NOW, 'A fox leaps.\n\nIt was cold.\n\nThe very end.\n');
    const dialog = await compare();
    fireEvent.click(dialog.getAllByRole('checkbox')[0] as HTMLElement);
    writeUnsaved('p', NOW, 'Typed in another tab.');
    fireEvent.click(dialog.getByRole('button', { name: 'Apply 1 to v0002' }));
    expect(dialog.getByText(/was changed while this was open/)).toBeTruthy();
    expect(readUnsaved('p', NOW)).toBe('Typed in another tab.');
    cleanup();

    writeUnsaved('p', NOW, 'A fox leaps.\n\nIt was cold.\n\nThe very end.\n');
    const again = await compare();
    fireEvent.click(again.getAllByRole('checkbox')[0] as HTMLElement);
    fireEvent.click(again.getByRole('button', { name: 'Apply 1 to v0002' }));
    expect(readUnsaved('p', NOW)).toBe(`${FOX}\n\nIt was cold.\n\nThe very end.\n`);
  });
});
