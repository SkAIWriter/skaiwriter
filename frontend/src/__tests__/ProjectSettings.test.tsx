import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import type { NarrationSettings, ProjectState } from '@skai/shared';
import { ProjectSettings } from '../components/ProjectSettings';

const calls: string[] = [];
const saved: { narration?: NarrationSettings } = {};
vi.mock('../api/client', () => ({
  api: {
    saveFields: (pid: string, _fields: unknown, _budget: unknown, narration: NarrationSettings) => {
      calls.push(`fields ${pid}`);
      saved.narration = narration;
      return Promise.resolve({});
    },
    rename: (pid: string, name: string, workingTitle: boolean) => {
      calls.push(`rename ${pid} → ${name}${workingTitle ? ' (and title)' : ''}`);
      return Promise.resolve({ pid: 'new-pid', path: name });
    },
  },
}));

// Only what the settings window reads.
const PROJECT = {
  id: 'Pond Book',
  meta: { fields: { workingTitle: 'Pond Book' }, extraRequiredFields: {}, budget: { alertUsd: 100, capUsd: 250 }, narration: { style: 'Warm.', chapterWord: 'Chapter' } },
  missingFields: [],
  cost: { totalUsd: 12 },
} as unknown as ProjectState;

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

let closed = false;
function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/p/old-pid']}>
        <Routes>
          <Route path="*" element={<Where />} />
        </Routes>
        <ProjectSettings pid="old-pid" project={PROJECT} onClose={() => (closed = true)} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  calls.length = 0;
  closed = false;
});
afterEach(cleanup);

describe('project settings', () => {
  it('saves the fields and does not rename when the name is unchanged', async () => {
    show();
    expect(screen.getByRole('heading', { name: 'Sound' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(closed).toBe(true));
    expect(calls).toEqual(['fields old-pid']);
  });

  it('renames last, with the working title when it went with the old name, and follows the project', async () => {
    show();
    fireEvent.change(screen.getByLabelText(/Project name/), { target: { value: 'Circle Book' } });
    expect((screen.getByLabelText(/Also change the working title/) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/p/new-pid'));
    expect(calls).toEqual(['fields old-pid', 'rename old-pid → Circle Book (and title)']);
  });

  it('saves how the voice reads the project', async () => {
    show();
    fireEvent.change(screen.getByLabelText('Reading style'), { target: { value: 'Dry and slow.' } });
    fireEvent.change(screen.getByLabelText(/Say before a chapter/), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(closed).toBe(true));
    expect(saved.narration).toEqual({ style: 'Dry and slow.', chapterWord: '' });
  });

  it('Back closes without saving', () => {
    show();
    fireEvent.click(screen.getByRole('button', { name: /Back/ }));
    expect(closed).toBe(true);
    expect(calls).toEqual([]);
  });
});
