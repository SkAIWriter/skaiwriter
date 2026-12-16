import { mkdirSync } from 'node:fs';
import { env, projectsDir } from './env';
import { createLogger } from './logger';
import { LocalFsStorage } from './storage/localFs';
import { Workspace } from './projects/workspace';
import { buildServer } from './server';

const log = createLogger('Server');

async function main(): Promise<void> {
  const root = projectsDir();
  mkdirSync(root, { recursive: true });
  const app = buildServer(new Workspace(new LocalFsStorage(root)));
  const port = env().PORT;
  // Localhost only: this is a single-user tool with keys in .env.
  await app.listen({ port, host: '127.0.0.1' });
  log.info({ port, projectsDir: root }, 'SkAIWriter API listening');
}

main().catch((err: unknown) => {
  log.error({ err }, 'Server failed to start');
  process.exit(1);
});
