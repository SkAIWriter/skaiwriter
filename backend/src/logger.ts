import pino from 'pino';

const root = pino({
  // logger.ts is the one module that reads process.env directly, to avoid an import cycle with env.ts.
  level: process.env.LOG_LEVEL ?? 'info',
  transport: process.stdout.isTTY ? { target: 'pino-pretty', options: { colorize: true } } : undefined,
});

export function createLogger(module: string) {
  return root.child({ module });
}
