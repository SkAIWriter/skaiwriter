import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Workspace } from '../projects/workspace';
import { LISTEN_ACTIONS, NARRATION_EVENTS } from '@skai/shared';
import { estimateListen, listenCommand, listenNarration, listenSession, startListen } from '../producer/listen';
import { projectLoader } from './projectLoader';

const PathBody = z.object({ path: z.string().min(1) });
const EstimateBody = PathBody.extend({ voice: z.string().min(1).max(100).optional() });
const StartBody = PathBody.extend({ sdp: z.string().min(1), limitUsd: z.number().positive().max(100), confirmed: z.literal(true) });
const NarrationBody = z.object({ event: z.enum(NARRATION_EVENTS), passage: z.number().int().min(1) });
const CommandBody = z.object({ action: z.enum(LISTEN_ACTIONS) });

type P = { Params: { pid: string } };
type S = { Params: { pid: string; sid: string } };

/** Listen and edit (spec §10.1). */
export function registerListenRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);

  app.post<P>('/api/projects/:pid/listen/estimate', async (req) => {
    const body = EstimateBody.parse(req.body);
    return estimateListen(await store(req.params.pid), body.path, body.voice);
  });

  app.post<P>('/api/projects/:pid/listen', async (req) => {
    const body = StartBody.parse(req.body);
    return startListen(await store(req.params.pid), body.path, body.sdp, body.limitUsd);
  });

  app.get<S>('/api/projects/:pid/listen/:sid', async (req) => listenSession(await store(req.params.pid), req.params.sid).snapshot());

  /** The session's state as server-sent events, one per change. */
  app.get<S>('/api/projects/:pid/listen/:sid/events', async (req, reply) => {
    const session = listenSession(await store(req.params.pid), req.params.sid);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    const unsubscribe = session.subscribe((state) => res.write(`data: ${JSON.stringify(state)}\n\n`));
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 20_000);
    req.raw.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  });

  app.post<S>('/api/projects/:pid/listen/:sid/narration', async (req) => {
    const body = NarrationBody.parse(req.body);
    return listenNarration(await store(req.params.pid), req.params.sid, body.event, body.passage);
  });

  app.post<S>('/api/projects/:pid/listen/:sid/command', async (req) =>
    listenCommand(await store(req.params.pid), req.params.sid, CommandBody.parse(req.body).action),
  );
}
