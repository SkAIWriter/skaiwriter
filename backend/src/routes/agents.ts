import type { FastifyInstance } from 'fastify';
import { projectLoader } from './projectLoader';
import { z } from 'zod';
import { AGENT_SETTING_KEYS, PROVIDER_IDS, type AgentSummary } from '@skai/shared';
import { createCandidate, removeAgent, setAgentActive } from '../agents/manage';
import type { Workspace } from '../projects/workspace';
import { listAgents } from '../agents/definitions';
import { changeAgentSettings, resetAgentSettings, summarizeAgent } from '../agents/settings';
import { estimateRegression, listRegressionCases, runRegression } from '../agents/regression';
import { readSauce } from '../projects/content';
import { askViewpoint, listCharacters } from '../sauce/viewpoint';

const SettingsBody = z.object({
  changes: z.array(z.object({ setting: z.enum(AGENT_SETTING_KEYS), value: z.string().max(200) })).min(1),
});

const ViewpointBody = z.object({
  character: z.string().trim().min(1),
  time: z.string().trim().min(1),
  place: z.string().trim().default(''),
  question: z.string().trim().min(1),
});
const ConfirmBody = z.object({ confirmed: z.literal(true) });
const CandidateBody = z.object({ name: z.string().max(40), stance: z.string().max(2000), provider: z.enum(PROVIDER_IDS), model: z.string().max(200) });
const ActiveBody = z.object({ active: z.boolean() });
const ImportBody = z.object({ sourcePid: z.string().min(1), names: z.array(z.string().min(1)).min(1) });

export function registerAgentRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);
  type P = { Params: { pid: string } };
  type A = { Params: { pid: string; name: string } };

  app.get<P>('/api/projects/:pid/agents', async (req): Promise<AgentSummary[]> => {
    const s = await store(req.params.pid);
    return Promise.all((await listAgents(s)).map((a) => summarizeAgent(s, a)));
  });

  app.patch<A>('/api/projects/:pid/agents/:name/settings', async (req) =>
    changeAgentSettings(await store(req.params.pid), req.params.name, SettingsBody.parse(req.body).changes),
  );

  app.post<P>('/api/projects/:pid/agents/candidates', async (req) => ({ name: await createCandidate(await store(req.params.pid), CandidateBody.parse(req.body)) }));

  app.post<A>('/api/projects/:pid/agents/:name/active', async (req) => {
    await setAgentActive(await store(req.params.pid), req.params.name, ActiveBody.parse(req.body).active);
    return { ok: true };
  });

  app.delete<A>('/api/projects/:pid/agents/:name', async (req) => {
    await removeAgent(await store(req.params.pid), req.params.name);
    return { ok: true };
  });

  app.post<A>('/api/projects/:pid/agents/:name/settings/reset', async (req) => resetAgentSettings(await store(req.params.pid), req.params.name));

  app.get<A>('/api/projects/:pid/agents/:name/regression', async (req) => listRegressionCases(await store(req.params.pid), req.params.name));

  app.post<A>('/api/projects/:pid/agents/:name/regression/estimate', async (req) =>
    estimateRegression(await store(req.params.pid), req.params.name),
  );

  app.post<A>('/api/projects/:pid/agents/:name/regression', async (req) => {
    ConfirmBody.parse(req.body);
    return runRegression(await store(req.params.pid), req.params.name);
  });

  app.get<P>('/api/projects/:pid/characters', async (req) => listCharacters(await readSauce(await store(req.params.pid))));

  app.post<P>('/api/projects/:pid/viewpoint', async (req) => askViewpoint(await store(req.params.pid), ViewpointBody.parse(req.body)));

  app.post<P>('/api/projects/:pid/agents/import', async (req) => {
    const target = await store(req.params.pid);
    const body = ImportBody.parse(req.body);
    const source = await store(body.sourcePid);
    return { imported: await workspace.importAgents(target.projectId, source.projectId, body.names) };
  });

  /** Agents of any project, for choosing what to import. */
  app.get<P>('/api/projects/:pid/agents/brief', async (req) => {
    const agents = await listAgents(await store(req.params.pid));
    return agents.map((a) => ({ name: a.name, objective: a.objective, role: a.role }));
  });
}
