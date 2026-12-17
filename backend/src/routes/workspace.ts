import { ttsProvider } from '../providers/tts';
import { requireModelKey } from '../agents/modelKey';
import { webSearchProviders } from '../providers/search';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ConfigUpdateSchema, ProjectFieldsSchema, type ConfigStatus } from '@skai/shared';
import { appVersion, env, projectsDir, updateEnvFile } from '../env';
import { providerStatuses, resetProviders } from '../providers/llm/registry';
import type { Workspace } from '../projects/workspace';
import { encodeProjectId } from '@skai/shared';
import { researchFormatInBackground } from '../producer/formatResearch';

const FolderBody = z.object({ parent: z.string().default(''), name: z.string().min(1) });
const ProjectBody = z.object({ parent: z.string().default(''), fields: ProjectFieldsSchema });

function configStatus(): ConfigStatus {
  const e = env();
  const tts = ttsProvider();
  const search = webSearchProviders();
  return {
    version: appVersion(),
    projectsDir: projectsDir(),
    providers: providerStatuses(),
    webSearchConfigured: search.length > 0,
    webSearchProvider: search.length ? search.map((s) => s.label).join(', then ') : null,
    ttsConfigured: tts !== null,
    ttsProvider: tts?.label ?? null,
  };
}

export function registerWorkspaceRoutes(app: FastifyInstance, workspace: Workspace): void {
  app.get('/api/config', async () => configStatus());

  app.put('/api/config', async (req) => {
    updateEnvFile(ConfigUpdateSchema.parse(req.body));
    resetProviders();
    return configStatus();
  });

  app.get('/api/workspace', async () => workspace.tree());

  app.post('/api/workspace/folders', async (req) => {
    const body = FolderBody.parse(req.body);
    return { path: await workspace.createFolder(body.parent, body.name) };
  });

  app.post('/api/workspace/projects', async (req) => {
    const body = ProjectBody.parse(req.body);
    const format = body.fields.targetFormat?.trim();
    // Researching the format needs a model: ask for a key before the project exists, not after.
    if (format) requireModelKey();
    const path = await workspace.createProject(body.parent, body.fields);
    if (format) {
      const store = workspace.project(path);
      const [fieldsRef] = await store.listFiles('author/fields');
      researchFormatInBackground(store, format, fieldsRef ?? 'author/fields');
    }
    return { path, pid: encodeProjectId(path) };
  });
}
