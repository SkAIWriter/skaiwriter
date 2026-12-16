import Fastify from 'fastify';
import type { Workspace } from './projects/workspace';
import { registerErrorHandler } from './routes/errors';
import { registerLocalOnly } from './routes/localOnly';
import { registerWorkspaceRoutes } from './routes/workspace';
import { registerProjectRoutes } from './routes/projects';
import { registerLifecycleRoutes } from './routes/lifecycle';
import { registerAgentRoutes } from './routes/agents';
import { registerListenRoutes } from './routes/listen';
import { registerImageRoutes } from './routes/images';
import { registerCoverRoutes } from './routes/covers';
import { registerEbookRoutes } from './routes/ebook';
import { registerGitHubRoutes } from './routes/github';

export function buildServer(workspace: Workspace) {
  const app = Fastify({ logger: false, bodyLimit: 20 * 1024 * 1024 });
  registerLocalOnly(app);
  registerErrorHandler(app);
  registerWorkspaceRoutes(app, workspace);
  registerProjectRoutes(app, workspace);
  registerLifecycleRoutes(app, workspace);
  registerAgentRoutes(app, workspace);
  registerListenRoutes(app, workspace);
  registerImageRoutes(app, workspace);
  registerCoverRoutes(app, workspace);
  registerEbookRoutes(app, workspace);
  registerGitHubRoutes(app, workspace);
  return app;
}
