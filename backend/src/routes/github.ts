import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GitHubAccountState, GitHubOwnerOption, GitHubProjectStatus, GitHubSaveResult } from '@skai/shared';
import type { Workspace } from '../projects/workspace';
import {
  cancelGitHubSignIn,
  gitHubAccountState,
  gitHubOwnerOptions,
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
    })
    .nullable()
    .default(null),
});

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

  app.get<P>('/api/projects/:pid/github', async (req): Promise<GitHubProjectStatus> => projectGitHubStatus(await store(req.params.pid)));
  app.post<P>('/api/projects/:pid/github/save', async (req): Promise<GitHubSaveResult> => saveProjectToGitHub(await store(req.params.pid), SaveBody.parse(req.body ?? {}).first));
}
