/**
 * GitHub's own services: signing in with the device flow (the user types a short code on
 * github.com, so no password or callback page is needed), the signed-in account, and making a
 * repository. Git itself (commit, push) is `providers/git`.
 */

const API = 'https://api.github.com';
const LOGIN = 'https://github.com/login';
/** `repo` to create and push private repositories; `read:org` to list the organizations one can save into. */
const SCOPES = 'repo read:org';

export class GitHubError extends Error {}
/** The saved sign-in no longer works (revoked or expired). */
export class GitHubSignInError extends GitHubError {}

export interface DeviceLogin {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresInSeconds: number;
  intervalSeconds: number;
}

export type DeviceLoginPoll = { status: 'waiting' | 'slow-down' } | { status: 'expired' | 'denied' } | { status: 'done'; token: string };

export interface GitHubAccount {
  id: number;
  login: string;
}

export interface GitHubOwner {
  login: string;
  kind: 'user' | 'org';
}

export interface GitHubRepo {
  owner: string;
  name: string;
  htmlUrl: string;
  cloneUrl: string;
}

async function form(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  } catch (err) {
    throw new GitHubError(`Could not reach GitHub: ${err instanceof Error ? err.message : String(err)}`);
  }
  const json: unknown = await res.json().catch(() => ({}));
  if (!res.ok || typeof json !== 'object' || json === null) throw new GitHubError(`GitHub sign-in failed (${res.status})`);
  return json as Record<string, unknown>;
}

async function api<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      method: init.method ?? 'GET',
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
    });
  } catch (err) {
    throw new GitHubError(`Could not reach GitHub: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status === 401) throw new GitHubSignInError('GitHub no longer accepts this sign-in. Sign in again.');
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const detail = json && typeof json === 'object' ? (json as { message?: string; errors?: { message?: string }[] }) : null;
    const reason = [detail?.message, ...(detail?.errors ?? []).map((e) => e.message)].filter(Boolean).join(': ');
    throw new GitHubError(`GitHub said no (${res.status})${reason ? `: ${reason}` : ''}`);
  }
  return json as T;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown, fallback: number): number => (typeof v === 'number' ? v : fallback);

export async function startDeviceLogin(clientId: string): Promise<DeviceLogin> {
  const r = await form(`${LOGIN}/device/code`, { client_id: clientId, scope: SCOPES });
  if (r.error) throw new GitHubError(`GitHub sign-in failed: ${str(r.error_description) || str(r.error)}`);
  return {
    deviceCode: str(r.device_code),
    userCode: str(r.user_code),
    verificationUri: str(r.verification_uri),
    expiresInSeconds: num(r.expires_in, 900),
    intervalSeconds: num(r.interval, 5),
  };
}

export async function pollDeviceLogin(clientId: string, deviceCode: string): Promise<DeviceLoginPoll> {
  const r = await form(`${LOGIN}/oauth/access_token`, { client_id: clientId, device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  const token = str(r.access_token);
  if (token) return { status: 'done', token };
  switch (r.error) {
    case 'authorization_pending':
      return { status: 'waiting' };
    case 'slow_down':
      return { status: 'slow-down' };
    case 'expired_token':
      return { status: 'expired' };
    case 'access_denied':
      return { status: 'denied' };
    default:
      throw new GitHubError(`GitHub sign-in failed: ${str(r.error_description) || str(r.error) || 'no token'}`);
  }
}

export async function gitHubAccount(token: string): Promise<GitHubAccount> {
  const u = await api<{ id: number; login: string }>(token, '/user');
  return { id: u.id, login: u.login };
}

/** The signed-in account, then every organization it belongs to. */
export async function gitHubOwners(token: string): Promise<GitHubOwner[]> {
  const me = await gitHubAccount(token);
  const orgs = await api<{ login: string }[]>(token, '/user/orgs?per_page=100');
  return [{ login: me.login, kind: 'user' }, ...orgs.map((o) => ({ login: o.login, kind: 'org' as const }))];
}

/** The repositories the account can read, most recently changed first. */
export async function gitHubRepos(token: string): Promise<{ fullName: string; cloneUrl: string; htmlUrl: string; isPrivate: boolean; updatedAt: string }[]> {
  const repos = await api<{ full_name: string; clone_url: string; html_url: string; private: boolean; updated_at: string }[]>(token, '/user/repos?per_page=100&sort=updated');
  return repos.map((r) => ({ fullName: r.full_name, cloneUrl: r.clone_url, htmlUrl: r.html_url, isPrivate: r.private, updatedAt: r.updated_at }));
}

/** Make an empty repository under the account or one of its organizations. */
export async function createGitHubRepo(token: string, owner: GitHubOwner, name: string, isPrivate: boolean, description: string): Promise<GitHubRepo> {
  const path = owner.kind === 'user' ? '/user/repos' : `/orgs/${encodeURIComponent(owner.login)}/repos`;
  const r = await api<{ name: string; owner: { login: string }; html_url: string; clone_url: string }>(token, path, {
    method: 'POST',
    body: { name, private: isPrivate, description, auto_init: false, has_issues: false, has_wiki: false, has_projects: false },
  });
  return { owner: r.owner.login, name: r.name, htmlUrl: r.html_url, cloneUrl: r.clone_url };
}

/** The noreply address GitHub links to the account, so a commit names the person without showing their email. */
export function noreplyEmail(account: GitHubAccount): string {
  return `${account.id}+${account.login}@users.noreply.github.com`;
}
