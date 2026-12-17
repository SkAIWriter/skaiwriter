import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { encodeProjectId, SHARE_LICENCES, type GitHubAccountState, type GitHubExample, type GitHubGetLatestResult, type GitHubOwnerOption, type GitHubProjectStatus, type GitHubRepoOption, type GitHubSaveResult, type ShareLicenceId } from '@skai/shared';
import type { Workspace } from '../projects/workspace';
import {
  cancelGitHubSignIn,
  gitHubAccountState,
  getLatestFromGitHub,
  gitHubExamples,
  gitHubOwnerOptions,
  gitHubRepoOptions,
  openProjectFromGitHub,
  projectGitHubStatus,
  saveProjectToGitHub,
  signOutOfGitHub,
  startGitHubSignIn,
} from '../projects/github';
import { projectLoader } from './projectLoader';

/** GitHub allows letters, digits, ".", "-" and "_", up to 100 characters. */
const SaveBody = z.object({
  first: z
    .object({
      owner: z.string().min(1),
      repoName: z.string().regex(/^[A-Za-z0-9._-]{1,100}$/, 'Use letters, digits, ".", "-" or "_"'),
      isPrivate: z.boolean(),
      licence: z.enum(SHARE_LICENCES.map((l) => l.id) as [ShareLicenceId, ...ShareLicenceId[]]).nullable(),
    })
    .nullable()
    .default(null),
});

const StatusQuery = z.object({ fresh: z.string().optional() });
const GetLatestBody = z.object({ setAsideLocal: z.boolean().default(false) });
const OpenBody = z.object({ url: z.string().min(1), parent: z.string().default('') });

/** Saving projects to GitHub (spec §13): one sign-in per install, then a save per click. */
export function registerGitHubRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);
  type P = { Params: { pid: string } };

  app.get('/api/github', async (): Promise<GitHubAccountState> => gitHubAccountState());
  app.post('/api/github/sign-in', async (): Promise<GitHubAccountState> => startGitHubSignIn());
  app.post('/api/github/sign-in/cancel', async (): Promise<GitHubAccountState> => {
    cancelGitHubSignIn();
    return gitHubAccountState();
  });
  app.post('/api/github/sign-out', async (): Promise<GitHubAccountState> => {
    signOutOfGitHub();
    return gitHubAccountState();
  });
  app.get('/api/github/owners', async (): Promise<GitHubOwnerOption[]> => gitHubOwnerOptions());
  app.get('/api/github/repos', async (): Promise<GitHubRepoOption[]> => gitHubRepoOptions());
  app.get('/api/github/examples', async (): Promise<GitHubExample[]> => gitHubExamples(workspace));
  app.post('/api/github/open', async (req) => {
    const body = OpenBody.parse(req.body);
    const path = await openProjectFromGitHub(workspace, body.parent, body.url);
    return { path, pid: encodeProjectId(path) };
  });

  app.get<P>('/api/projects/:pid/github', async (req): Promise<GitHubProjectStatus> =>
    projectGitHubStatus(await store(req.params.pid), { askGitHub: true, fresh: StatusQuery.parse(req.query).fresh === '1' }),
  );
  app.post<P>('/api/projects/:pid/github/get-latest', async (req): Promise<GitHubGetLatestResult> =>
    getLatestFromGitHub(await store(req.params.pid), GetLatestBody.parse(req.body ?? {}).setAsideLocal),
  );
  app.post<P>('/api/projects/:pid/github/save', async (req): Promise<GitHubSaveResult> => saveProjectToGitHub(await store(req.params.pid), SaveBody.parse(req.body ?? {}).first));
}
