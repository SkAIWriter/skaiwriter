import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import type { ConfigUpdate } from '@skai/shared';

const here = path.dirname(fileURLToPath(import.meta.url));
/** The repository root. Config lives here, outside every project folder. */
export const APP_ROOT = path.resolve(here, '..', '..');
/** SKAIWRITER_ENV_FILE points elsewhere; tests use it so a real key can never reach them. */
export const ENV_PATH = process.env.SKAIWRITER_ENV_FILE ?? path.join(APP_ROOT, '.env');
export const PRICES_PATH = path.join(APP_ROOT, 'config', 'prices.json');

const optional = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() ? v.trim() : undefined));

const EnvSchema = z.object({
  PORT: z.coerce.number().int().default(4100),
  SKAIWRITER_PROJECTS_DIR: optional,
  ANTHROPIC_API_KEY: optional,
  ANTHROPIC_DEFAULT_MODEL: optional,
  OPENAI_API_KEY: optional,
  OPENAI_BASE_URL: optional,
  OPENAI_DEFAULT_MODEL: optional,
  GEMINI_API_KEY: optional,
  GEMINI_DEFAULT_MODEL: optional,
  XAI_API_KEY: optional,
  XAI_BASE_URL: optional,
  XAI_DEFAULT_MODEL: optional,
  BRAVE_SEARCH_API_KEY: optional,
  ELEVENLABS_API_KEY: optional,
  ELEVENLABS_VOICE_ID: optional,
  ELEVENLABS_MODEL: optional,
  OPENAI_TTS_VOICE: optional,
  OPENAI_TTS_MODEL: optional,
  OPENAI_REALTIME_MODEL: optional,
  OPENAI_REALTIME_VOICE: optional,
  OPENAI_TRANSCRIBE_MODEL: optional,
  /** The SkAIWriter OAuth app (Device Flow on), registered under the SkAIWriter org. Public by design: device sign-in has no secret. */
  GITHUB_CLIENT_ID: z.string().default('Ov23likBvCT6wTP1dUWu'),
  /** Saved by "Sign in to GitHub"; per install, never inside a project. */
  GITHUB_TOKEN: optional,
});
export type Env = z.infer<typeof EnvSchema>;

function parseEnvFile(): Record<string, string> {
  return existsSync(ENV_PATH) ? dotenv.parse(readFileSync(ENV_PATH, 'utf8')) : {};
}

let current: Env = EnvSchema.parse({ ...parseEnvFile(), ...process.env });

/** The validated config. Re-read after the Config screen saves keys. */
export function env(): Env {
  return current;
}

export function projectsDir(): string {
  return current.SKAIWRITER_PROJECTS_DIR ?? path.join(os.homedir(), 'SkAIWriter', 'projects');
}

/**
 * Write the given keys into .env, keeping every other line as it is.
 * An empty string clears a key.
 */
export function updateEnvFile(update: ConfigUpdate | { GITHUB_TOKEN: string }): void {
  const lines = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf8').split('\n') : [];
  const pending = new Map(Object.entries(update).filter((e): e is [string, string] => e[1] !== undefined));
  const out = lines.map((line) => {
    const match = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    const key = match?.[1];
    if (key && pending.has(key)) {
      const value = pending.get(key) ?? '';
      pending.delete(key);
      return `${key}=${value}`;
    }
    return line;
  });
  for (const [key, value] of pending) out.push(`${key}=${value}`);
  writeFileSync(ENV_PATH, out.join('\n').replace(/\n*$/, '\n'), { mode: 0o600 });

  const fileValues = parseEnvFile();
  for (const [key, value] of Object.entries(update)) {
    if (value === undefined) continue;
    if (value === '') delete process.env[key];
    else process.env[key] = fileValues[key] ?? value;
  }
  current = EnvSchema.parse({ ...parseEnvFile(), ...process.env });
}

/** The app's version, as `backend/package.json` gives it; written into the README of each project saved to GitHub. */
export function appVersion(): string {
  const pkg: unknown = JSON.parse(readFileSync(path.join(APP_ROOT, 'backend', 'package.json'), 'utf8'));
  return pkg && typeof pkg === 'object' && 'version' in pkg && typeof pkg.version === 'string' ? pkg.version : 'unknown';
}
