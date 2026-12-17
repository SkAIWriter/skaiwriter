import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { GitHubAccountState, GitHubProjectStatus } from '@skai/shared';
import { MemoryRouter } from 'react-router';
import { ExampleProjects, GitHubDialog, GitHubFlag } from '../components/GitHub';

const LOCAL: GitHubProjectStatus = {
  state: 'local-only',
  message: 'Your work is only on this computer',
  repoUrl: null,
  changedFiles: 0,
  savedAt: null,
  suggestedRepoName: 'bowl-tortoise',
  canSave: true,
  cannotSaveReason: null,
};
const SAVED: GitHubProjectStatus = { ...LOCAL, state: 'saved', message: 'Saved to GitHub', repoUrl: 'https://github.com/Studio/bowl-tortoise', savedAt: new Date().toISOString() };

let account: GitHubAccountState;
let status: GitHubProjectStatus;
const saves: unknown[] = [];
const opened: string[] = [];

vi.mock('../api/client', () => ({
  api: {
    gitHubAccount: () => Promise.resolve(account),
    gitHubSignIn: () => {
      account = { ...account, pending: { userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device', expiresAt: '' } };
      return Promise.resolve(account);
    },
    gitHubCancelSignIn: () => Promise.resolve(account),
    gitHubSignOut: () => Promise.resolve(account),
    gitHubStatus: () => Promise.resolve(status),
    gitHubExamples: () =>
      Promise.resolve([
        { name: 'Circle Pond', description: 'A storybook.', url: 'https://github.com/SkAIWriter/circle-pond', openedAs: null },
        { name: 'Bowl Tortoise', description: 'Philosophy.', url: 'https://github.com/SkAIWriter/bowl-tortoise', openedAs: 'Bowl Tortoise' },
      ]),
    openFromGitHub: (url: string) => {
      opened.push(url);
      return Promise.resolve({ path: 'Circle Pond', pid: 'cp' });
    },
    gitHubOwners: () =>
      Promise.resolve([
        { login: 'author', kind: 'user' },
        { login: 'Studio', kind: 'org' },
      ]),
    saveToGitHub: (_pid: string, first: unknown) => {
      saves.push(first);
      status = SAVED;
      return Promise.resolve({ status: SAVED, committed: true, skipped: ['output/v0001/huge.wav'] });
    },
  },
}));

beforeEach(() => {
  account = { signedIn: false, login: null, pending: null, error: null };
  status = LOCAL;
  saves.length = 0;
});
afterEach(() => cleanup());

function show(node: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <MemoryRouter>
      <QueryClientProvider client={qc}>{node}</QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('saving to GitHub (spec §13)', () => {
  it('shows the code to type on GitHub when signing in', async () => {
    show(<GitHubDialog pid="p" onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('button', { name: /Sign in to GitHub/ }));
    expect(await screen.findByText('ABCD-1234')).toBeTruthy();
    expect(screen.getByRole('button', { name: /Click to open GitHub/ })).toBeTruthy();
    expect(screen.getByText(/Come back here/)).toBeTruthy();
  });

  it('asks where the first time, sends the choice, and names what was too large', async () => {
    account = { signedIn: true, login: 'author', pending: null, error: null };
    show(<GitHubDialog pid="p" onClose={() => undefined} />);
    const repo = await screen.findByLabelText<HTMLInputElement>(/^Repository name/);
    expect(repo.value).toBe('bowl-tortoise');
    await screen.findByRole('option', { name: 'Studio (organization)' });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Studio' } });
    fireEvent.click(screen.getByRole('button', { name: /Make the repository and save/ }));
    await screen.findByText(/too large for GitHub/);
    expect(saves).toEqual([{ owner: 'Studio', repoName: 'bowl-tortoise', isPrivate: true, licence: null }]);
    await screen.findByText(/Everything in this project is on GitHub/);
    expect(screen.queryByRole('button', { name: /Save to GitHub/ })).toBeNull();
  });

  it('stays open when the click that brings the tab back lands outside it', async () => {
    let closed = false;
    show(<GitHubDialog pid="p" onClose={() => (closed = true)} />);
    await screen.findByRole('button', { name: /Sign in to GitHub/ });
    const backdrop = screen.getByRole('dialog').parentElement;
    if (backdrop) fireEvent.mouseDown(backdrop);
    expect(closed).toBe(false);
  });

  it('offers a public project a licence, and sends it', async () => {
    account = { signedIn: true, login: 'author', pending: null, error: null };
    show(<GitHubDialog pid="p" onClose={() => undefined} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Private/ }));
    fireEvent.change(screen.getByLabelText(/^Licence/), { target: { value: 'cc-by-nc-nd-4.0' } });
    fireEvent.click(screen.getByRole('button', { name: /Make the repository and save/ }));
    await waitFor(() => expect(saves).toEqual([{ owner: 'author', repoName: 'bowl-tortoise', isPrivate: false, licence: 'cc-by-nc-nd-4.0' }]));
  });

  it('offers the examples not already open here', async () => {
    show(<ExampleProjects />);
    fireEvent.click(await screen.findByRole('button', { name: /Open/ }));
    await waitFor(() => expect(opened).toEqual(['https://github.com/SkAIWriter/circle-pond']));
    expect(screen.queryByText('Bowl Tortoise')).toBeNull();
  });

  it('puts the backend’s words in the top bar', async () => {
    status = { ...LOCAL, state: 'behind', message: '3 changes only on this computer', repoUrl: SAVED.repoUrl, changedFiles: 3 };
    show(<GitHubFlag pid="p" onOpen={() => undefined} />);
    expect(await screen.findByText('3 changes only on this computer')).toBeTruthy();
  });
});
