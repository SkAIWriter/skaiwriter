import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { IMAGE_ID, IMAGE_SHAPES } from '@skai/shared';
import type { Workspace } from '../projects/workspace';
import { chooseImage, generateImage, imageStudio, saveStyle } from '../producer/images';
import { readAttempt, readImage, readPicture } from '../projects/pictures';
import { projectLoader } from './projectLoader';

const Id = z.string().regex(IMAGE_ID);
const GenerateBody = z.object({
  id: Id.optional(),
  caption: z.string().max(200).optional(),
  prompt: z.string().min(1).max(8000),
  model: z.string().min(1),
  shape: z.enum(IMAGE_SHAPES),
  references: z.array(Id).max(16),
  confirmed: z.literal(true),
});
const StyleBody = z.object({ style: z.string().max(4000) });
const ChooseBody = z.object({ attempt: z.number().int().positive() });
const VersionQuery = z.object({ version: z.coerce.number().int().positive().optional() });

type P = { Params: { pid: string } };
type I = { Params: { pid: string; id: string } };
type A = { Params: { pid: string; id: string; n: string } };

/** Pictures in the draft (spec §10.2). */
export function registerImageRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);

  app.get<P>('/api/projects/:pid/images', async (req) => imageStudio(await store(req.params.pid)));

  app.put<P>('/api/projects/:pid/images/style', async (req) => ({ style: await saveStyle(await store(req.params.pid), StyleBody.parse(req.body).style) }));

  app.post<P>('/api/projects/:pid/images', async (req) => generateImage(await store(req.params.pid), GenerateBody.parse(req.body)));

  app.get<I>('/api/projects/:pid/images/:id', async (req) => readImage(await store(req.params.pid), Id.parse(req.params.id)));

  app.post<I>('/api/projects/:pid/images/:id/choose', async (req) => chooseImage(await store(req.params.pid), Id.parse(req.params.id), ChooseBody.parse(req.body).attempt));

  /** The picture as a version shows it, or as it stands now. */
  app.get<I>('/api/projects/:pid/images/:id/picture', async (req, reply) => {
    const { version } = VersionQuery.parse(req.query);
    const picture = await readPicture(await store(req.params.pid), Id.parse(req.params.id), version);
    return reply.header('Content-Type', picture.mime).header('Cache-Control', 'no-cache').send(Buffer.from(picture.data));
  });

  /** One attempt; attempts never change once made. */
  app.get<A>('/api/projects/:pid/images/:id/attempts/:n', async (req, reply) => {
    const picture = await readAttempt(await store(req.params.pid), Id.parse(req.params.id), z.coerce.number().int().positive().parse(req.params.n));
    return reply.header('Content-Type', picture.mime).header('Cache-Control', 'private, max-age=31536000, immutable').send(Buffer.from(picture.data));
  });
}
