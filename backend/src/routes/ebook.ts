import type { FastifyInstance } from 'fastify';
import type { Workspace } from '../projects/workspace';
import { buildEbook, ebookInfo } from '../build/ebook';
import { publishZip } from '../build/publish';
import { projectLoader } from './projectLoader';

type P = { Params: { pid: string } };

/** The ebook (spec §10.6): what it will hold, and the EPUB itself; and the zip of everything published. */
export function registerEbookRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);

  app.get<P>('/api/projects/:pid/ebook', async (req) => ebookInfo(await store(req.params.pid)));

  app.get<P>('/api/projects/:pid/ebook/file', async (req, reply) => {
    const book = await buildEbook(await store(req.params.pid));
    return reply
      .header('Content-Type', 'application/epub+zip')
      .header('Content-Disposition', `attachment; filename="${book.name}"`)
      .header('Cache-Control', 'no-store')
      .send(Buffer.from(book.data));
  });

  app.get<P>('/api/projects/:pid/publish/zip', async (req, reply) => {
    const pack = await publishZip(await store(req.params.pid));
    return reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="${pack.name}"`)
      .header('Cache-Control', 'no-store')
      .send(Buffer.from(pack.data));
  });
}
