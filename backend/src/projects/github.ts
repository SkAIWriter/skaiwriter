import { SHARE_LICENCES, type GitHubAccountState, type GitHubExample, type GitHubFirstSave,
  type GitHubGetLatestResult, type GitHubOwnerOption, type GitHubProjectStatus, type GitHubRepoOption, type GitHubSaveResult, type GitHubSaveState, type ProjectMeta } from '@skai/shared';
import { isMerging } from '../changesets/service';
import { appVersion, env, updateEnvFile } from '../env';
import { createLogger } from '../logger';
import { cloneInto, commitAll, fetchMain, gitStatus, hasCommit, initGitFolder, isAncestor, isGitFolder, push, remoteHead, remoteUrl, resetTo, type GitAuth } from '../providers/git';
import {
  createGitHubRepo,
  gitHubAccount,
  gitHubOwners,
  gitHubRepos,
  GitHubSignInError,
  noreplyEmail,
  pollDeviceLogin,
  startDeviceLogin,
  type DeviceLogin,
  type GitHubAccount,
} from '../providers/github';
import { ASSISTANT_DIR, AUDIO_DIR, IMAGES_DIR, OUTPUT_DIR, SHARE_IGNORE, SHARE_LICENSE, SHARE_README, SNAPSHOTS_DIR, VERSION_PDF_BUILDS } from './folders';
import type { Workspace } from './workspace';
import { listJobs } from './jobs';
import type { ProjectStore } from './projectStore';

/**
 * Saving a project to GitHub (spec §13; PLAN "GitHub for projects"). The author chooses when:
 * each save is one click, one commit and one push. Between saves the flag says whether GitHub
 * is behind this computer. The project folder itself is the git folder.
 */

const log = createLogger('GitHub');

/** GitHub refuses files over 100 MB. */
const MAX_FILE_BYTES = 100 * 1024 * 1024;
/** How long an answer from GitHub about a project is trusted before asking again. */
const REMOTE_CHECK_MS = 3 * 60_000;

export class GitHubSaveError extends Error {}
export class GitHubNotSignedInError extends Error {}

/* ---------- signing in (one per install) ---------- */

let pending: { login: DeviceLogin; expiresAt: number } | null = null;
let signInError: string | null = null;
let account: { token: string; account: GitHubAccount } | null = null;

function token(): string | null {
  return env().GITHUB_TOKEN ?? null;
}

async function signedInAccount(): Promise<GitHubAccount | null> {
  const t = token();
  if (!t) return null;
  if (account?.token === t) return account.account;
  const a = await gitHubAccount(t);
  account = { token: t, account: a };
  return a;
}

function requireToken(): GitAuth {
  const t = token();
  if (!t) throw new GitHubNotSignedInError('Sign in to GitHub first');
  return { token: t };
}

export async function gitHubAccountState(): Promise<GitHubAccountState> {
  let login: string | null = null;
  try {
    login = (await signedInAccount())?.login ?? null;
  } catch (err) {
    if (err instanceof GitHubSignInError) {
      updateEnvFile({ GITHUB_TOKEN: '' });
      signInError = err.message;
    } else throw err;
  }
  return {
    signedIn: login !== null,
    login,
    pending: pending && pending.expiresAt > Date.now() ? { userCode: pending.login.userCode, verificationUri: pending.login.verificationUri, expiresAt: new Date(pending.expiresAt).toISOString() } : null,
    error: signInError,
  };
}

/** Start GitHub's device sign-in: the user types the code on github.com while this waits for it in the background. */
export async function startGitHubSignIn(): Promise<GitHubAccountState> {
  const clientId = env().GITHUB_CLIENT_ID;
  const login = await startDeviceLogin(clientId);
  const mine = { login, expiresAt: Date.now() + login.expiresInSeconds * 1000 };
  pending = mine;
  signInError = null;
  void waitForSignIn(clientId, mine, login.intervalSeconds);
  return gitHubAccountState();
}

async function waitForSignIn(clientId: string, mine: { login: DeviceLogin; expiresAt: number }, intervalSeconds: number): Promise<void> {
  let interval = intervalSeconds;
  while (pending === mine && Date.now() < mine.expiresAt) {
    await new Promise((r) => setTimeout(r, interval * 1000));
    if (pending !== mine) return;
    try {
      const poll = await pollDeviceLogin(clientId, mine.login.deviceCode);
      if (poll.status === 'slow-down') interval += 5;
      else if (poll.status === 'done') {
        updateEnvFile({ GITHUB_TOKEN: poll.token });
        account = null;
        pending = null;
        return;
      } else if (poll.status === 'expired' || poll.status === 'denied') {
        signInError = poll.status === 'denied' ? 'The sign-in was declined on GitHub.' : 'The code expired before it was entered. Start again.';
        pending = null;
        return;
      }
    } catch (err) {
      log.warn({ err }, 'GitHub sign-in check failed; trying again');
    }
  }
  if (pending === mine) {
    signInError = 'The code expired before it was entered. Start again.';
    pending = null;
  }
}

export function cancelGitHubSignIn(): void {
  pending = null;
}

export function signOutOfGitHub(): void {
  pending = null;
  account = null;
  signInError = null;
  updateEnvFile({ GITHUB_TOKEN: '' });
}

export async function gitHubOwnerOptions(): Promise<GitHubOwnerOption[]> {
  return gitHubOwners(requireToken().token);
}

/* ---------- one project ---------- */

/** What GitHub last said about each project's `main`, so the flag doesn't ask on every poll. */
const remoteChecks = new Map<string, { at: number; head: string | null; error: string | null }>();

/** GitHub allows letters, digits, `.`, `-` and `_` in a repository name. */
export function repoNameFor(projectName: string): string {
  const name = projectName
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._]+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return name || 'writing-project';
}

function webUrl(cloneUrl: string): string {
  return cloneUrl.replace(/\.git$/, '');
}

function busyReason(store: ProjectStore): string | null {
  if (isMerging(store.projectId) || listJobs(store.projectId).some((j) => j.status === 'running')) return 'Wait for the running tasks to finish before saving to GitHub.';
  return null;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** `askGitHub`: ask GitHub when the last answer is older than a few minutes; `fresh`: ask now (opening a project, which must see a save made a minute ago elsewhere). */
export async function projectGitHubStatus(store: ProjectStore, opts: { askGitHub: boolean; fresh?: boolean } = { askGitHub: true }): Promise<GitHubProjectStatus> {
  const name = store.projectId.split('/').pop() ?? store.projectId;
  const none = { canGetLatest: false, cannotGetLatestReason: null, localWork: false };
  const base = { suggestedRepoName: repoNameFor(name), repoUrl: null, changedFiles: 0, savedAt: null, ...none };
  const dir = store.localDir();
  if (!dir) return { ...base, state: 'unavailable', message: 'Projects are not stored on this computer', canSave: false, cannotSaveReason: 'GitHub saving needs projects in a folder on this computer.' };
  const busy = busyReason(store);
  const signedIn = token() !== null;
  if (!(await isGitFolder(dir))) {
    return { ...base, state: 'local-only', message: 'Your work is only on this computer', canSave: !busy, cannotSaveReason: busy };
  }
  const url = await remoteUrl(dir);
  if (!url) return { ...base, state: 'unavailable', message: 'This folder is a git folder of its own', canSave: false, cannotSaveReason: 'The project folder is already a git folder with no GitHub repository set; SkAIWriter leaves it alone.' };

  const local = await gitStatus(dir);
  const localWork = local.changed.length > 0 || (local.head !== null && (local.pushed === null || !(await isAncestor(dir, local.head, local.pushed))));
  const common = { ...base, repoUrl: webUrl(url), changedFiles: local.changed.length, savedAt: local.pushedAt, localWork };

  // A public repository answers without a sign-in, so the flag works for an example opened by anyone.
  let check = remoteChecks.get(store.projectId) ?? null;
  if (opts.fresh || (opts.askGitHub && (!check || Date.now() - check.at > REMOTE_CHECK_MS))) {
    try {
      const t = token();
      check = { at: Date.now(), head: await remoteHead(dir, t ? { token: t } : null), error: null };
    } catch (err) {
      check = { at: Date.now(), head: null, error: err instanceof Error ? err.message : String(err) };
    }
    remoteChecks.set(store.projectId, check);
  }

  const newer = check !== null && !check.error && check.head !== null && !(await hasCommit(dir, check.head));
  let state: GitHubSaveState;
  let message: string;
  if (newer) {
    state = 'newer';
    message = 'Newer version on GitHub';
  } else if (localWork && !signedIn) {
    state = 'signed-out';
    message = 'Sign in to GitHub: your latest work is only on this computer';
  } else if (localWork && check?.error) {
    state = 'unreachable';
    message = "Can't reach GitHub: your latest work is only on this computer";
  } else if (localWork) {
    state = 'behind';
    message = local.changed.length ? `${plural(local.changed.length, 'change')} only on this computer` : 'Changes only on this computer';
  } else {
    state = 'saved';
    message = 'Saved to GitHub';
  }
  const cannotSaveReason = (signedIn ? null : 'Sign in to GitHub first.') ?? busy ?? (newer ? 'GitHub has a newer version. Get the latest first, so this save does not overwrite it.' : null);
  const cannotGetLatestReason = newer ? busy : null;
  return { ...common, state, message, canSave: cannotSaveReason === null, cannotSaveReason, canGetLatest: newer && !busy, cannotGetLatestReason };
}

/**
 * Get the latest from GitHub (PLAN "Get latest"). When this computer has nothing GitHub lacks, the
 * project simply becomes GitHub's version. When both changed, combining them is not built yet:
 * with `setAsideLocal` the project becomes GitHub's version and this computer's work is kept in a
 * snapshot first; without it, nothing changes.
 */
export async function getLatestFromGitHub(store: ProjectStore, setAsideLocal: boolean): Promise<GitHubGetLatestResult> {
  const dir = store.localDir();
  if (!dir || !(await isGitFolder(dir)) || !(await remoteUrl(dir))) throw new GitHubSaveError('This project is not saved to GitHub.');
  const busy = busyReason(store);
  if (busy) throw new GitHubSaveError(busy.replace('saving to GitHub', 'getting the latest from GitHub'));
  const t = token();
  const latest = await fetchMain(dir, t ? { token: t } : null);
  remoteChecks.set(store.projectId, { at: Date.now(), head: latest, error: null });
  if (!latest || (await hasCommit(dir, latest))) return { status: await projectGitHubStatus(store, { askGitHub: false }), snapshot: null };

  const local = await gitStatus(dir);
  const localWork = local.changed.length > 0 || (local.head !== null && !(await isAncestor(dir, local.head, latest)));
  if (localWork && !setAsideLocal) {
    throw new GitHubSaveError("This computer has work that isn't on GitHub, and GitHub has a newer version. Combining the two isn't built yet: you can take GitHub's version, and this computer's work is kept in a snapshot.");
  }
  const snapshot = localWork ? await store.saveSnapshot('before-get-latest') : null;
  await resetTo(dir, latest);
  await store.ensureFolders();
  log.info({ project: store.projectId, commit: latest, snapshot }, 'Got the latest from GitHub');
  return { status: await projectGitHubStatus(store, { askGitHub: false }), snapshot };
}

/**
 * Save the project to GitHub: commit everything that changed and push. The first save makes the
 * repository (owner, name, private or public) and turns the project folder into its git folder.
 */
export async function saveProjectToGitHub(store: ProjectStore, first: GitHubFirstSave | null): Promise<GitHubSaveResult> {
  const auth = requireToken();
  const dir = store.localDir();
  if (!dir) throw new GitHubSaveError('GitHub saving needs projects in a folder on this computer.');
  const busy = busyReason(store);
  if (busy) throw new GitHubSaveError(busy);
  const me = await signedInAccount();
  if (!me) throw new GitHubNotSignedInError('Sign in to GitHub first');

  if (!(await isGitFolder(dir))) {
    if (!first) throw new GitHubSaveError('Choose where on GitHub to save this project.');
    const owner = (await gitHubOwners(auth.token)).find((o) => o.login.toLowerCase() === first.owner.toLowerCase());
    if (!owner) throw new GitHubSaveError(`"${first.owner}" is not your account or one of your organizations on GitHub.`);
    const repo = await createGitHubRepo(auth.token, owner, first.repoName.trim(), first.isPrivate, `A writing project made with SkAIWriter`);
    await initGitFolder(dir, repo.cloneUrl);
    const licence = !first.isPrivate && first.licence ? SHARE_LICENCES.find((l) => l.id === first.licence) : undefined;
    if (licence) await store.writeShareFile(SHARE_LICENSE, licenceText(licence, await store.readMeta(), store.projectId));
    log.info({ project: store.projectId, repo: repo.htmlUrl }, 'Made a GitHub repository for the project');
  } else {
    if (!(await remoteUrl(dir))) throw new GitHubSaveError('The project folder is already a git folder with no GitHub repository set; SkAIWriter leaves it alone.');
    const head = await remoteHead(dir, auth);
    remoteChecks.set(store.projectId, { at: Date.now(), head, error: null });
    if (head && !(await hasCommit(dir, head))) throw new GitHubSaveError("GitHub has a save this computer doesn't have, so this save would overwrite it. Nothing was sent.");
  }

  await writeShareFiles(store);
  const latest = await store.latestVersion();
  const { oid, skipped } = await commitAll(dir, `Saved from SkAIWriter${latest ? ` at v${String(latest).padStart(4, '0')}` : ''}`, { name: me.login, email: noreplyEmail(me) }, MAX_FILE_BYTES);
  const before = await gitStatus(dir);
  if (before.head && before.head !== before.pushed) await push(dir, auth);
  const after = await gitStatus(dir);
  remoteChecks.set(store.projectId, { at: Date.now(), head: after.pushed, error: null });
  return { status: await projectGitHubStatus(store, { askGitHub: false }), committed: oid !== null, skipped };
}

/** The flag for the project list. GitHub is asked at most every few minutes per project, so a newer version shows here too. */
export async function projectGitHubFlag(store: ProjectStore): Promise<{ state: GitHubSaveState; message: string }> {
  try {
    const s = await projectGitHubStatus(store);
    return { state: s.state, message: s.message };
  } catch (err) {
    log.warn({ err, project: store.projectId }, 'Could not read the project’s GitHub state');
    return { state: 'unavailable', message: 'GitHub state unknown' };
  }
}

/* ---------- the files a save writes ---------- */

/**
 * What a save leaves out (PLAN): snapshots, audio caches, picture attempts (the chosen pictures
 * are in each version's images/), and PDF builds. Anything over 100 MB is left out and named.
 */
const IGNORE = `# Written by SkAIWriter on every save to GitHub; edits here are replaced.
/${SNAPSHOTS_DIR}/
/${AUDIO_DIR}/
/${IMAGES_DIR}/
/${OUTPUT_DIR}/*/${VERSION_PDF_BUILDS}/
/${OUTPUT_DIR}/*/build-*.pdf
.DS_Store
`;

async function writeShareFiles(store: ProjectStore): Promise<void> {
  const meta = await store.readMeta();
  const name = store.projectId.split('/').pop() ?? store.projectId;
  const title = meta.fields.workingTitle?.trim() || name;
  const latest = await store.latestVersion();
  const draft = latest ? `${OUTPUT_DIR}/v${String(latest).padStart(4, '0')}/draft/` : null;
  const readme = `---
tool: SkAIWriter
toolRepo: https://github.com/SkAIWriter/skaiwriter
toolVersion: ${appVersion()}
---

# ${title}

A writing project made with [SkAIWriter](https://github.com/SkAIWriter/skaiwriter), where one author and a team of AI agents take a written work from idea to publication.

${draft ? `The latest version is v${String(latest).padStart(4, '0')}: its text is in [\`${draft}\`](${encodeURI(draft)}).` : 'No version of the text has been made yet.'}

- \`author/\`: everything the author wrote or uploaded, exactly as given.
- \`${ASSISTANT_DIR}/\`: the story's notes ("sauce"), the agents and their working files.
- \`${OUTPUT_DIR}/\`: every version of the text, each with the notes that matched it and a record of who and what made it.
- \`trace/\`: every call to an AI service, and what it cost.

Open it in SkAIWriter to keep working on it.
`;
  await store.writeShareFile(SHARE_README, readme);
  await store.writeShareFile(SHARE_IGNORE, IGNORE);
}

/** The notice Creative Commons asks for, naming the work and its author; the legal code is at the link. */
function licenceText(licence: (typeof SHARE_LICENCES)[number], meta: ProjectMeta, projectId: string): string {
  const title = meta.fields.workingTitle?.trim() || projectId.split('/').pop() || projectId;
  return `"${title}" is licensed under the ${licence.name} licence (${licence.label}).

${licence.summary}.

To view a copy of this licence, visit ${licence.url}

This covers the project's writing and pictures. SkAIWriter, the tool it was made with, has its own licence: https://github.com/SkAIWriter/skaiwriter
`;
}

/* ---------- opening a project from GitHub ---------- */

/** Projects anyone can open to try SkAIWriter (PLAN "Going public"). */
export const EXAMPLES: readonly Omit<GitHubExample, 'openedAs'>[] = [
  {
    name: 'Circle Pond',
    description: 'An illustrated read-aloud storybook, published on Amazon: the whole way from first idea to printed book.',
    url: 'https://github.com/SkAIWriter/circle-pond',
  },
  {
    name: 'Bowl Tortoise',
    description: 'A short, literary book of philosophy, still being written.',
    url: 'https://github.com/SkAIWriter/bowl-tortoise',
  },
];

/** `https://github.com/owner/repo` in any of the ways people paste it; null for anything else. Only GitHub: the server never fetches other hosts. */
export function gitHubCloneUrl(input: string): string | null {
  const text = input.trim().replace(/\/+$/, '');
  const m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?(?:\/.*)?$/.exec(text) ?? /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?$/.exec(text);
  return m ? `https://github.com/${m[1]}/${m[2]}.git` : null;
}

const sameRepo = (a: string, b: string) => a.replace(/\.git$/, '').toLowerCase() === b.replace(/\.git$/, '').toLowerCase();

/** Which project in the workspace came from `url`, if one did. */
async function openedFrom(workspace: Workspace, url: string): Promise<string | null> {
  for (const id of await workspace.projectIds()) {
    const dir = workspace.project(id).localDir();
    if (dir && (await isGitFolder(dir))) {
      const origin = await remoteUrl(dir);
      if (origin && sameRepo(origin, url)) return id;
    }
  }
  return null;
}

export async function gitHubExamples(workspace: Workspace): Promise<GitHubExample[]> {
  return Promise.all(EXAMPLES.map(async (e) => ({ ...e, openedAs: await openedFrom(workspace, e.url) })));
}

export async function gitHubRepoOptions(): Promise<GitHubRepoOption[]> {
  return (await gitHubRepos(requireToken().token)).map((r) => ({ fullName: r.fullName, url: r.htmlUrl, isPrivate: r.isPrivate, updatedAt: r.updatedAt }));
}

/**
 * Open a project saved on GitHub as a new project here (into `parent`): restore, view and fork
 * are all this. It arrives in a hidden folder and is named only once it is whole and is a
 * SkAIWriter project; its name is its working title, else the repository's.
 */
export async function openProjectFromGitHub(workspace: Workspace, parent: string, input: string): Promise<string> {
  const url = gitHubCloneUrl(input);
  if (!url) throw new GitHubSaveError('Paste a GitHub address, like https://github.com/SkAIWriter/circle-pond');
  return openProjectFromRepo(workspace, parent, url);
}

/** The work of `openProjectFromGitHub`, for any git address (tests use a local server). */
export async function openProjectFromRepo(workspace: Workspace, parent: string, url: string): Promise<string> {
  const already = await openedFrom(workspace, url);
  if (already) throw new GitHubSaveError(`It is already open here, as "${already}".`);
  const staged = await workspace.stagingFolder(parent);
  try {
    const dir = workspace.project(staged).localDir();
    if (!dir) throw new GitHubSaveError('Opening from GitHub needs projects in a folder on this computer.');
    const t = token();
    await cloneInto(dir, url, t ? { token: t } : null);
    if (!(await workspace.isProject(staged))) throw new GitHubSaveError('That repository is not a SkAIWriter project: it has no project.json at the top.');
    const meta = await workspace.project(staged).readMeta();
    const repoName = url.replace(/\.git$/, '').split('/').pop() ?? 'Project';
    // An example arrives under its own name: Circle Pond's working title is written "circle pond".
    const example = EXAMPLES.find((e) => sameRepo(e.url, url));
    const path = await workspace.placeProject(staged, example?.name ?? (meta.fields.workingTitle?.trim() || repoName));
    log.info({ project: path, url }, 'Opened a project from GitHub');
    return path;
  } catch (err) {
    await workspace.discardStaged(staged);
    throw err;
  }
}
