import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ALL_FIELDS, gitHttpServer, hasSystemGit, tempWorkspace } from './helpers';
import { startJob } from '../projects/jobs';

const run = promisify(execFile);

/*
 * Saving to GitHub against a real git server on this computer: GitHub's own API (account,
 * organizations, making a repository) is faked; commits and pushes are real.
 */

let server: Awaited<ReturnType<typeof gitHttpServer>> | null = null;
let signedIn = true;

vi.mock('../env', async (importOriginal) => {
  const real = await importOriginal<typeof import('../env')>();
  return {
    ...real,
    env: () => ({ ...real.env(), GITHUB_TOKEN: signedIn ? 'test-token' : undefined }),
    // Never write a token into the tests' env file: a later run would read it.
    updateEnvFile: () => {},
  };
});

vi.mock('../providers/github', async (importOriginal) => {
  const real = await importOriginal<typeof import('../providers/github')>();
  return {
    ...real,
    gitHubAccount: async () => ({ id: 7, login: 'author' }),
    gitHubOwners: async () => [
      { login: 'author', kind: 'user' },
      { login: 'Studio', kind: 'org' },
    ],
    createGitHubRepo: async (_token: string, owner: { login: string }, name: string) => {
      if (!server) throw new Error('no server');
      server.makeBare(name);
      return { owner: owner.login, name, htmlUrl: `https://github.com/${owner.login}/${name}`, cloneUrl: server.urlFor(name) };
    },
  };
});

const { projectGitHubStatus, repoNameFor, saveProjectToGitHub } = await import('../projects/github');

describe.skipIf(!hasSystemGit)('saving a project to GitHub', () => {
  let cleanup = () => {};
  beforeAll(async () => {
    server = await gitHttpServer();
  });
  afterAll(async () => {
    await server?.close();
  });
  afterEach(() => {
    cleanup();
    signedIn = true;
  });

  async function project(title = 'Turtle in a Bowl') {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const id = await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: title });
    const store = t.workspace.project(id);
    await store.writeVersion(1, { 'draft/chapter-01.md': 'The tortoise woke.\n' });
    return { ...t, store, dir: path.join(t.root, id) };
  }

  it('says the only copy is here until the first save, then makes the repository and sends everything but the left-out files', async () => {
    const { store, dir, workspace } = await project('Bowl Tortoise');
    const before = await projectGitHubStatus(store);
    expect(before).toMatchObject({ state: 'local-only', message: 'Your work is only on this computer', canSave: true, suggestedRepoName: 'bowl-tortoise' });

    await store.writeAssistant('assistant/audio/cache.mp3', 'not sent');
    await store.saveSnapshot('before');
    const saved = await saveProjectToGitHub(store, { owner: 'Studio', repoName: 'bowl-tortoise', isPrivate: true });
    expect(saved.committed).toBe(true);
    expect(saved.status).toMatchObject({ state: 'saved', message: 'Saved to GitHub', changedFiles: 0, repoUrl: server?.urlFor('bowl-tortoise').replace(/\.git$/, '') });

    const sent = server?.git('bowl-tortoise', 'ls-tree', '-r', '--name-only', 'main').split('\n').filter(Boolean) ?? [];
    expect(sent).toContain('output/v0001/draft/chapter-01.md');
    expect(sent).toContain('README.md');
    expect(sent).toContain('.gitignore');
    expect(sent).toContain('project.json');
    expect(sent.some((f) => f.startsWith('snapshots/'))).toBe(false);
    expect(sent.some((f) => f.startsWith('assistant/audio/'))).toBe(false);
    const readme = server?.git('bowl-tortoise', 'show', 'main:README.md') ?? '';
    expect(readme).toContain('# Bowl Tortoise');
    expect(readme).toContain('output/v0001/draft/');

    // git's folder and the share files are the app's: not in the file tree, not in snapshots.
    expect(existsSync(path.join(dir, '.git'))).toBe(true);
    const names = (await store.tree()).map((n) => n.name);
    expect(names).not.toContain('.git');
    expect(names).not.toContain('README.md');
    const snap = await store.saveSnapshot('after');
    expect(await store.exists(`snapshots/${snap}/.git`)).toBe(false);
    expect((await workspace.tree())[0]?.summary?.github).toEqual({ state: 'saved', message: 'Saved to GitHub' });
  });

  it('shows GitHub behind after the author works, and a second save catches it up', async () => {
    const { store } = await project();
    await saveProjectToGitHub(store, { owner: 'author', repoName: 'second', isPrivate: true });
    await store.recordAuthorInput('chat', 'note', 'Make the tortoise older.');
    const behind = await projectGitHubStatus(store);
    expect(behind).toMatchObject({ state: 'behind', message: '1 change only on this computer', changedFiles: 1, canSave: true });

    const again = await saveProjectToGitHub(store, null);
    expect(again.committed).toBe(true);
    expect(again.status.state).toBe('saved');
    expect(server?.git('second', 'rev-list', '--count', 'main').trim()).toBe('2');

    const nothing = await saveProjectToGitHub(store, null);
    expect(nothing.committed).toBe(false);
  });

  it('refuses to overwrite a save made on another computer', async () => {
    const { store } = await project();
    await saveProjectToGitHub(store, { owner: 'author', repoName: 'elsewhere', isPrivate: true });
    await pushFromAnotherComputer('elsewhere');

    await expect(saveProjectToGitHub(store, null)).rejects.toThrow(/doesn't have/);
    const status = await projectGitHubStatus(store);
    expect(status).toMatchObject({ state: 'newer', canSave: false });
  });

  it('waits for running work, and needs a sign-in and a place for the first save', async () => {
    const { store } = await project();
    await expect(saveProjectToGitHub(store, null)).rejects.toThrow(/Choose where/);
    await expect(saveProjectToGitHub(store, { owner: 'stranger', repoName: 'x', isPrivate: true })).rejects.toThrow(/not your account/);

    let finish = () => {};
    startJob(store.projectId, { kind: 'merge', label: 'Merging' }, () => new Promise<void>((r) => (finish = r)));
    await expect(saveProjectToGitHub(store, { owner: 'author', repoName: 'busy', isPrivate: true })).rejects.toThrow(/running tasks/);
    expect((await projectGitHubStatus(store)).canSave).toBe(false);
    finish();

    signedIn = false;
    await expect(saveProjectToGitHub(store, { owner: 'author', repoName: 'busy', isPrivate: true })).rejects.toThrow(/Sign in/);
  });
});

describe('repository names', () => {
  it('makes a name GitHub accepts from any project name', () => {
    expect(repoNameFor('Custodian- Justice Child Awakens')).toBe('custodian-justice-child-awakens');
    expect(repoNameFor('Café: Ünïcode!')).toBe('cafe-unicode');
    expect(repoNameFor('***')).toBe('writing-project');
  });
});

/** Another computer saves to the same repository. Async: the git server runs in this process, so a blocking git call would wait on itself. */
async function pushFromAnotherComputer(name: string): Promise<void> {
  const work = mkdtempSync(path.join(os.tmpdir(), 'skai-other-computer-'));
  const git = (...args: string[]) => run('git', ['-c', 'user.name=Other', '-c', 'user.email=other@example.com', ...args]);
  try {
    await git('clone', '--quiet', server?.urlFor(name) ?? '', work);
    writeFileSync(path.join(work, 'other.md'), 'From the other computer.\n');
    await git('-C', work, 'add', '.');
    await git('-C', work, 'commit', '--quiet', '-m', 'Saved elsewhere');
    await git('-C', work, 'push', '--quiet', 'origin', 'main');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
