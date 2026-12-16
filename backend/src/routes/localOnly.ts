import type { FastifyInstance } from 'fastify';

/**
 * The API listens on 127.0.0.1 only, but a web page can still reach it by DNS rebinding (its
 * own name made to resolve to 127.0.0.1) or by a cross-site request. Either could read every
 * project, start paid work, or repoint a provider's base URL to take the key. So a request is
 * served only when its Host is this machine and, when the browser sends an Origin, that is too.
 */
const LOCAL_NAMES = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLocal(hostAndPort: string): boolean {
  try {
    return LOCAL_NAMES.has(new URL(`http://${hostAndPort}`).hostname);
  } catch {
    return false;
  }
}

function isLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLocal(url.host);
  } catch {
    return false;
  }
}

export function registerLocalOnly(app: FastifyInstance): void {
  app.addHook('onRequest', async (req, reply) => {
    const host = req.headers.host ?? '';
    const origin = req.headers.origin;
    if (!isLocal(host) || (origin !== undefined && !isLocalOrigin(origin))) {
      return reply.code(403).send({ error: 'SkAIWriter answers only pages on this computer.' });
    }
  });
}
