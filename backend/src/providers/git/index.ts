import fs from 'node:fs';
import git, { type HttpClient } from 'isomorphic-git';
import nodeHttp from 'node:http';
import nodeHttps from 'node:https';
import gitHttp from 'isomorphic-git/http/node';

/**
 * Git for a folder on this computer, carried by the app (isomorphic-git), so the user needs no
 * git installed. It knows folders, commits and one remote, `origin`, on one branch, `main`;
 * nothing about projects. A git folder works on real files, which is why it takes a directory
 * on this computer and not the storage service: callers get one from `StorageService.localPath`.
 */

/**
 * How long GitHub may stay silent before a request is given up. Node's own connections give up
 * after 5 s of silence, and after a large push GitHub checks the upload for longer than that
 * before it answers: Circle Pond's first save (90 MB) failed with "Request timed out" (2026-12-17).
 */
const QUIET_MS = 10 * 60_000;
// A fresh connection per request: a reused one keeps the limit the server's Keep-Alive hint set
// (the server's timeout less a second; 4 s on the test server), whatever `timeout` says.
const agents = { http: new nodeHttp.Agent({ keepAlive: false, timeout: QUIET_MS }), https: new nodeHttps.Agent({ keepAlive: false, timeout: QUIET_MS }) };
const http: HttpClient = { request: (req) => gitHttp.request({ ...req, agent: req.url.startsWith('https:') ? agents.https : agents.http }) };

const BRANCH = 'main';
const REMOTE = 'origin';

export interface GitAuth {
  token: string;
}

export interface GitAuthor {
  name: string;
  email: string;
}

export interface GitFolderStatus {
  /** The last commit here; null before the first. */
  head: string | null;
  /** The commit GitHub had after this folder's last push or fetch; null if never pushed. */
  pushed: string | null;
  /** When `pushed` was committed, as an ISO time. */
  pushedAt: string | null;
  /** Files added, changed or removed since the last commit (ignored files left out). */
  changed: string[];
}

export interface GitCommitResult {
  /** The new commit, or null when nothing had changed. */
  oid: string | null;
  /** Files left out because they are larger than the limit. */
  skipped: string[];
}

/** A connection problem: GitHub could not be reached, or refused the sign-in. */
export class GitRemoteError extends Error {}

const onAuth = (auth: GitAuth) => () => ({ username: auth.token, password: 'x-oauth-basic' });

async function remoteError<T>(what: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new GitRemoteError(`${what}: ${msg}`);
  }
}

async function resolve(dir: string, ref: string): Promise<string | null> {
  try {
    return await git.resolveRef({ fs, dir, ref });
  } catch {
    return null;
  }
}

export async function isGitFolder(dir: string): Promise<boolean> {
  // findRoot climbs to the nearest folder with .git; only this folder's own counts.
  try {
    return (await git.findRoot({ fs, filepath: dir })) === dir;
  } catch {
    return false;
  }
}

/** Copy a repository's `main` into `dir` (which must be empty), with its whole history. A public repository needs no sign-in. */
export async function cloneInto(dir: string, url: string, auth: GitAuth | null): Promise<void> {
  try {
    await git.clone({ fs, http, dir, url, ref: BRANCH, singleBranch: true, ...(auth ? { onAuth: onAuth(auth) } : {}) });
  } catch (err) {
    // Seen with github.com/octocat/Hello-World, whose branch is `master`.
    if (err instanceof git.Errors.NotFoundError) throw new GitRemoteError(`That repository has no "${BRANCH}" branch, so it was not saved by SkAIWriter.`);
    if (err instanceof git.Errors.HttpError && err.data.statusCode === 401) throw new GitRemoteError('GitHub would not show that repository: it is private, or it does not exist. Sign in to GitHub to open your own private ones.');
    throw new GitRemoteError(`Could not get it from GitHub: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Make `dir` a git folder whose `origin` is `url`. */
export async function initGitFolder(dir: string, url: string): Promise<void> {
  await git.init({ fs, dir, defaultBranch: BRANCH });
  await git.addRemote({ fs, dir, remote: REMOTE, url, force: true });
}

export async function remoteUrl(dir: string): Promise<string | null> {
  const url: unknown = await git.getConfig({ fs, dir, path: `remote.${REMOTE}.url` });
  return typeof url === 'string' ? url : null;
}

export async function gitStatus(dir: string): Promise<GitFolderStatus> {
  const head = await resolve(dir, 'HEAD');
  const pushed = await resolve(dir, `refs/remotes/${REMOTE}/${BRANCH}`);
  let pushedAt: string | null = null;
  if (pushed) {
    try {
      pushedAt = new Date((await git.readCommit({ fs, dir, oid: pushed })).commit.committer.timestamp * 1000).toISOString();
    } catch {
      pushedAt = null;
    }
  }
  // Rows are [file, HEAD, working folder, index]; 1 1 1 is unchanged.
  const rows = await git.statusMatrix({ fs, dir });
  const changed = rows.filter(([, h, w, s]) => !(h === 1 && w === 1 && s === 1)).map(([f]) => f);
  return { head, pushed, pushedAt, changed };
}

/** Stage every change, including removed files, and commit it. Files over `maxBytes` are left out and named. */
export async function commitAll(dir: string, message: string, author: GitAuthor, maxBytes: number): Promise<GitCommitResult> {
  const rows = await git.statusMatrix({ fs, dir });
  const skipped: string[] = [];
  let staged = 0;
  for (const [file, h, w, s] of rows) {
    if (h === 1 && w === 1 && s === 1) continue;
    if (w === 0) {
      if (h === 1) {
        await git.remove({ fs, dir, filepath: file });
        staged++;
      }
      continue;
    }
    const size = (await fs.promises.stat(`${dir}/${file}`)).size;
    if (size > maxBytes) {
      skipped.push(file);
      continue;
    }
    await git.add({ fs, dir, filepath: file });
    staged++;
  }
  if (!staged) return { oid: null, skipped };
  const oid = await git.commit({ fs, dir, message, author });
  return { oid, skipped };
}

/** Push `main` to `origin`. Refused by the remote when it has commits this folder lacks. */
export async function push(dir: string, auth: GitAuth): Promise<void> {
  const result = await remoteError('Could not send to GitHub', () => git.push({ fs, http, dir, remote: REMOTE, ref: BRANCH, onAuth: onAuth(auth) }));
  if (!result.ok) throw new GitRemoteError(`GitHub refused the save: ${result.error ?? 'unknown reason'}`);
}

/** The commit `main` points at on the remote; null when the remote is still empty. */
export async function remoteHead(dir: string, auth: GitAuth | null): Promise<string | null> {
  const url = await remoteUrl(dir);
  if (!url) return null;
  const refs = await remoteError('Could not reach GitHub', () => git.listServerRefs({ http, url, prefix: `refs/heads/${BRANCH}`, ...(auth ? { onAuth: onAuth(auth) } : {}) }));
  return refs.find((r) => r.ref === `refs/heads/${BRANCH}`)?.oid ?? null;
}

/** Bring `main` from the remote into this folder's record of it (not into the files). Returns the commit; null when the remote is empty. */
export async function fetchMain(dir: string, auth: GitAuth | null): Promise<string | null> {
  const r = await remoteError('Could not get it from GitHub', () => git.fetch({ fs, http, dir, remote: REMOTE, ref: BRANCH, singleBranch: true, tags: false, ...(auth ? { onAuth: onAuth(auth) } : {}) }));
  return r.fetchHead ?? null;
}

/** Whether `ancestor` is `oid` or in its history (both must be in this folder). */
export async function isAncestor(dir: string, ancestor: string, oid: string): Promise<boolean> {
  if (ancestor === oid) return true;
  try {
    return await git.isDescendent({ fs, dir, oid, ancestor, depth: -1 });
  } catch {
    return false;
  }
}

/**
 * Make the folder's files and `main` exactly commit `oid`: changed tracked files are overwritten,
 * tracked files it lacks are removed, and files git has never seen (not ignored) are removed too.
 * Ignored files stay. Callers keep anything they need first.
 */
export async function resetTo(dir: string, oid: string): Promise<{ removedUntracked: string[] }> {
  await git.writeRef({ fs, dir, ref: `refs/heads/${BRANCH}`, value: oid, force: true });
  await git.checkout({ fs, dir, ref: BRANCH, force: true });
  const rows = await git.statusMatrix({ fs, dir });
  const removedUntracked: string[] = [];
  for (const [file, h, w] of rows) {
    if (h === 0 && w !== 0) {
      await fs.promises.rm(`${dir}/${file}`, { force: true });
      removedUntracked.push(file);
    }
  }
  return { removedUntracked };
}

/** Whether `oid` is this folder's HEAD or one of its ancestors: GitHub then has nothing this folder lacks. */
export async function hasCommit(dir: string, oid: string): Promise<boolean> {
  const head = await resolve(dir, 'HEAD');
  if (!head) return false;
  if (head === oid) return true;
  try {
    return await git.isDescendent({ fs, dir, oid: head, ancestor: oid, depth: -1 });
  } catch {
    // Not in this folder at all: someone else saved to GitHub.
    return false;
  }
}
