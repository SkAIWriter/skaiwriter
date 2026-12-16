import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { COVER_ART_CHOICES, CoverSizeSchema, CoverWordsSchema, IMAGE_ID } from '@skai/shared';
import type { Workspace } from '../projects/workspace';
import { chooseCover, coverFile, coverStudio, startCover } from '../build/cover';
import { projectLoader } from './projectLoader';

const RunBody = z.object({
  size: CoverSizeSchema,
  words: CoverWordsSchema,
  design: z.string().max(8000),
  model: z.string().min(1).nullable(),
  references: z.array(z.string().regex(IMAGE_ID)).max(16),
  useStyle: z.boolean(),
  art: z.enum(COVER_ART_CHOICES),
  from: z.number().int().positive().nullable(),
  note: z.string().max(4000),
  confirmed: z.literal(true),
});
const N = z.coerce.number().int().positive();
const Kind = z.enum(['png', 'pdf', 'art']);
const Download = z.object({ download: z.string().optional() });

type P = { Params: { pid: string } };
type C = { Params: { pid: string; n: string } };
type F = { Params: { pid: string; n: string; kind: string } };

/** Covers (spec §10.5). */
export function registerCoverRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);

  app.get<P>('/api/projects/:pid/covers', async (req) => coverStudio(await store(req.params.pid)));

  app.post<P>('/api/projects/:pid/covers', async (req) => startCover(await store(req.params.pid), RunBody.parse(req.body)));

  app.post<C>('/api/projects/:pid/covers/:n/current', async (req) => chooseCover(await store(req.params.pid), N.parse(req.params.n)));

  /** A cover version's PNG, PDF or art. Versions never change once written. */
  app.get<F>('/api/projects/:pid/covers/:n/:kind', async (req, reply) => {
    const file = await coverFile(await store(req.params.pid), N.parse(req.params.n), Kind.parse(req.params.kind));
    const disposition = Download.parse(req.query ?? {}).download ? 'attachment' : 'inline';
    return reply
      .header('Content-Type', file.mime)
      .header('Content-Disposition', `${disposition}; filename="${file.name}"`)
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .send(Buffer.from(file.data));
  });
}
