import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const { getLatestFromGitHub, gitHubCloneUrl, gitHubExamples, openProjectFromRepo, projectGitHubStatus, repoNameFor, saveProjectToGitHub } = await import('../projects/github');

describe.skipIf(!hasSystemGit)('saving a project to GitHub', () => {
  let cleanup = () => {};
  beforeAll(async () => {
    server = await gitHttpServer();
  });
  afterAll(async () => {
    await server?.close();
    server = null;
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
    const saved = await saveProjectToGitHub(store, { owner: 'Studio', repoName: 'bowl-tortoise', isPrivate: true, licence: null });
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
    await saveProjectToGitHub(store, { owner: 'author', repoName: 'second', isPrivate: true, licence: null });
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

  it('waits while GitHub checks a large push before answering (Node gives up after 5 s of silence)', async () => {
    const { store } = await project();
    server?.quietBeforePushReply(6000);
    try {
      const saved = await saveProjectToGitHub(store, { owner: 'author', repoName: 'slow', isPrivate: true, licence: null });
      expect(saved.status.state).toBe('saved');
    } finally {
      server?.quietBeforePushReply(0);
    }
  }, 20_000);

  it('refuses to overwrite a save made on another computer, and gets it when this one has nothing new', async () => {
    const { store, dir } = await project();
    await saveProjectToGitHub(store, { owner: 'author', repoName: 'elsewhere', isPrivate: true, licence: null });
    await pushFromAnotherComputer('elsewhere');

    await expect(saveProjectToGitHub(store, null)).rejects.toThrow(/doesn't have/);
    const status = await projectGitHubStatus(store);
    expect(status).toMatchObject({ state: 'newer', message: 'Newer version on GitHub', canSave: false, canGetLatest: true, localWork: false });

    const got = await getLatestFromGitHub(store, false);
    expect(got.snapshot).toBeNull();
    expect(got.status).toMatchObject({ state: 'saved', canSave: true, canGetLatest: false });
    expect(readFileSync(path.join(dir, 'other.md'), 'utf8')).toBe('From the other computer.\n');
    expect((await getLatestFromGitHub(store, false)).snapshot).toBeNull();
  });

  it('when both computers changed, gets the latest only on request, keeping this computer\'s work in a snapshot', async () => {
    const { store, dir } = await project();
    await saveProjectToGitHub(store, { owner: 'author', repoName: 'both', isPrivate: true, licence: null });
    await pushFromAnotherComputer('both');
    const mine = await store.recordAuthorInput('chat', 'note', 'Written here, not yet saved.');

    expect(await projectGitHubStatus(store, { askGitHub: true, fresh: true })).toMatchObject({ state: 'newer', localWork: true, canGetLatest: true });
    await expect(getLatestFromGitHub(store, false)).rejects.toThrow(/Combining the two isn't built yet/);
    expect(await store.exists(mine)).toBe(true);

    const got = await getLatestFromGitHub(store, true);
    expect(got.snapshot).toMatch(/before-get-latest/);
    expect(await store.exists(`snapshots/${got.snapshot}/${mine}`)).toBe(true);
    expect(await store.exists(mine)).toBe(false);
    expect(readFileSync(path.join(dir, 'other.md'), 'utf8')).toBe('From the other computer.\n');
    expect(got.status).toMatchObject({ state: 'saved', localWork: false });
    expect(await store.listSnapshots()).toEqual([got.snapshot]);
  });

  it('sees a newer version of a public project without a sign-in', async () => {
    const { store } = await project();
    await saveProjectToGitHub(store, { owner: 'author', repoName: 'public-newer', isPrivate: false, licence: null });
    await pushFromAnotherComputer('public-newer');
    signedIn = false;
    expect(await projectGitHubStatus(store, { askGitHub: true, fresh: true })).toMatchObject({ state: 'newer', canSave: false, canGetLatest: true });
    expect((await getLatestFromGitHub(store, false)).status.state).toBe('saved');
  });

  it('waits for running work, and needs a sign-in and a place for the first save', async () => {
    const { store } = await project();
    await expect(saveProjectToGitHub(store, null)).rejects.toThrow(/Choose where/);
    await expect(saveProjectToGitHub(store, { owner: 'stranger', repoName: 'x', isPrivate: true, licence: null })).rejects.toThrow(/not your account/);

    let finish = () => {};
    startJob(store.projectId, { kind: 'merge', label: 'Merging' }, () => new Promise<void>((r) => (finish = r)));
    await expect(saveProjectToGitHub(store, { owner: 'author', repoName: 'busy', isPrivate: true, licence: null })).rejects.toThrow(/running tasks/);
    expect((await projectGitHubStatus(store)).canSave).toBe(false);
    finish();

    signedIn = false;
    await expect(saveProjectToGitHub(store, { owner: 'author', repoName: 'busy', isPrivate: true, licence: null })).rejects.toThrow(/Sign in/);
  });
});

describe.skipIf(!hasSystemGit)('opening a project from GitHub', () => {
  let cleanups: (() => void)[] = [];
  beforeAll(async () => {
    server = await gitHttpServer();
  });
  afterAll(async () => {
    await server?.close();
    server = null;
  });
  afterEach(() => {
    for (const c of cleanups) c();
    cleanups = [];
  });

  it('brings a saved project in whole, under its working title, connected to its repository', async () => {
    const here = tempWorkspace();
    cleanups.push(here.cleanup);
    const store = here.workspace.project(await here.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'Bowl Tortoise' }));
    await store.writeVersion(1, { 'draft/chapter-01.md': 'The tortoise woke.\n' });
    await saveProjectToGitHub(store, { owner: 'Studio', repoName: 'opened', isPrivate: false, licence: 'cc-by-nc-nd-4.0' });
    const licence = server?.git('opened', 'show', 'main:LICENSE') ?? '';
    expect(licence).toContain('"Bowl Tortoise" is licensed under the Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International licence');
    expect(licence).toContain('https://creativecommons.org/licenses/by-nc-nd/4.0/');

    // Another computer, with a project of the same name already there.
    const there = tempWorkspace();
    cleanups.push(there.cleanup);
    await there.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'Bowl Tortoise' });
    const path = await openProjectFromRepo(there.workspace, '', server?.urlFor('opened') ?? '');
    expect(path).toBe('Bowl Tortoise 2');
    const opened = there.workspace.project(path);
    expect(await opened.read('output/v0001/draft/chapter-01.md')).toBe('The tortoise woke.\n');
    expect(await opened.exists('trace')).toBe(true);
    expect((await projectGitHubStatus(opened, { askGitHub: false })).state).toBe('saved');
    expect((await there.workspace.tree()).map((n) => n.name).sort()).toEqual(['Bowl Tortoise', 'Bowl Tortoise 2']);
    await expect(openProjectFromRepo(there.workspace, '', server?.urlFor('opened') ?? '')).rejects.toThrow(/already open here, as "Bowl Tortoise 2"/);
  });

  it('refuses a repository that is not a project, and leaves nothing behind', async () => {
    const t = tempWorkspace();
    cleanups.push(t.cleanup);
    server?.makeBare('not-a-project');
    await pushFromAnotherComputer('not-a-project');
    await expect(openProjectFromRepo(t.workspace, '', server?.urlFor('not-a-project') ?? '')).rejects.toThrow(/not a SkAIWriter project/);
    expect(await t.storage.list('')).toEqual([]);
  });

  it('lists the examples, and which one is already open', async () => {
    const t = tempWorkspace();
    cleanups.push(t.cleanup);
    const examples = await gitHubExamples(t.workspace);
    expect(examples.map((e) => e.url)).toEqual(['https://github.com/SkAIWriter/circle-pond', 'https://github.com/SkAIWriter/bowl-tortoise']);
    expect(examples.every((e) => e.openedAs === null)).toBe(true);
  });
});

describe('GitHub addresses', () => {
  it('takes a repository however it is pasted, and nothing but GitHub', () => {
    const want = 'https://github.com/SkAIWriter/circle-pond.git';
    for (const input of ['https://github.com/SkAIWriter/circle-pond', 'github.com/SkAIWriter/circle-pond/', 'https://github.com/SkAIWriter/circle-pond.git', 'SkAIWriter/circle-pond', 'https://github.com/SkAIWriter/circle-pond/tree/main/output'])
      expect(gitHubCloneUrl(input)).toBe(want);
    for (const input of ['https://gitlab.com/a/b', 'http://127.0.0.1:4100/a/b', 'https://github.com.evil.com/a/b', 'circle pond']) expect(gitHubCloneUrl(input)).toBeNull();
  });
});

describe('repository names', () => {
  it('makes a name GitHub accepts from any project name', () => {
    expect(repoNameFor('Circle Pond- The First Year')).toBe('circle-pond-the-first-year');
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
