import { inflateRawSync } from 'node:zlib';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { MergeActionRequest, MergeParameters, MergeRecord } from '@skai/shared';
import type { LlmProvider, LlmRequest, LlmResponse } from '../providers/llm/types';
import type { ProjectStore } from '../projects/projectStore';
import { performMergeAction } from '../changesets/mergeControl';
import { currentMergeRecord } from '../changesets/mergeRecord';
import { isMerging } from '../changesets/service';
import { LocalFsStorage } from '../storage/localFs';
import { Workspace } from '../projects/workspace';

export function tempWorkspace(): { workspace: Workspace; storage: LocalFsStorage; root: string; cleanup: () => void } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'skai-test-'));
  const storage = new LocalFsStorage(root);
  return { workspace: new Workspace(storage), storage, root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

/** A canned reply; it may be async, to hold a call open (e.g. to cancel mid-call). */
export type Responder = (req: LlmRequest) => unknown;

/** Keywords Anthropic's strict structured outputs reject (found against the real API, 2026-11-28). */
const REJECTED_KEYWORDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems'];

/** Throw on anything a strict-mode provider would refuse, so every test that calls an agent checks its schema. */
export function assertStrictSchema(node: unknown, path = '$'): void {
  if (Array.isArray(node)) return node.forEach((n, i) => assertStrictSchema(n, `${path}[${i}]`));
  if (typeof node !== 'object' || node === null) return;
  const obj = node as Record<string, unknown>;
  for (const k of REJECTED_KEYWORDS) if (k in obj) throw new Error(`Schema has unsupported "${k}" at ${path}`);
  if (obj.type === 'object' && typeof obj.properties === 'object' && obj.properties !== null) {
    if (obj.additionalProperties !== false) throw new Error(`Schema object at ${path} is not closed`);
    const keys = Object.keys(obj.properties);
    const required = Array.isArray(obj.required) ? obj.required : [];
    if (keys.some((k) => !required.includes(k))) throw new Error(`Schema object at ${path} has optional properties`);
  }
  for (const [k, v] of Object.entries(obj)) assertStrictSchema(v, `${path}.${k}`);
}

/**
 * Fill top-level fields a scripted reply leaves out with empty values, from the request's
 * schema. A reply states only what a test cares about, and a new output field does not
 * break every test. (scripts/fake-openai.mjs does the same.)
 */
export function fillFromSchema(reply: unknown, schema: Record<string, unknown> | undefined): unknown {
  if (!schema) return reply;
  if (Array.isArray(reply)) return reply.map((r) => fillFromSchema(r, schema.items as Record<string, unknown> | undefined));
  if (typeof reply !== 'object' || reply === null) return reply;
  const props = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  const out = { ...(reply as Record<string, unknown>) };
  for (const [k, p] of Object.entries(props)) {
    if (k in out) out[k] = fillFromSchema(out[k], p);
    else out[k] = Array.isArray(p.enum) ? p.enum[0] : p.type === 'array' ? [] : p.type === 'boolean' ? false : p.type === 'object' ? fillFromSchema({}, p) : p.type === 'number' || p.type === 'integer' ? 0 : '';
  }
  return out;
}

/** Everything a call put in front of the model: system segments (shared material included) and every message. */
export function promptOf(req: LlmRequest | undefined): string {
  return req ? [...req.system, ...req.messages.map((m) => m.content)].join('\n\n') : '';
}

/** Like a real adapter, an aborted call stops waiting for its reply. */
function abortable(reply: unknown, signal: AbortSignal | undefined): Promise<unknown> {
  if (!signal) return Promise.resolve(reply);
  return Promise.race([
    Promise.resolve(reply),
    new Promise((_, reject) => {
      if (signal.aborted) reject(new Error('aborted'));
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    }),
  ]);
}

/** Steps every merge runs whose replies rarely matter to a test. */
/**
 * Tests script the sauce update by the files it changes, as they did before it was split into a
 * plan and one call per file. The fake turns such a reply into the plan, carrying each file's
 * write in its brief, and `continuity_sauce-edit` answers each file's call from it. A file
 * with empty content and no edits is planned as a deletion.
 */
const FAKE_WRITE = 'FAKE-WRITE ';
function asSaucePlan(reply: unknown): unknown {
  if (typeof reply !== 'object' || reply === null || !('files' in reply) || !Array.isArray(reply.files)) return reply;
  const { files, ...rest } = reply as { files: { path: string; content?: string; edits?: unknown[]; intentIds?: string[] }[] };
  return {
    ...rest,
    sauceChanges: files.map((f) => ({
      path: f.path,
      change: !f.content && !f.edits?.length ? 'delete' : 'edit',
      brief: `${FAKE_WRITE}${JSON.stringify({ path: f.path, edits: f.edits ?? [], content: f.content ?? '', remove: false, intentIds: [] })}`,
      chapters: [],
      intentIds: f.intentIds ?? [],
    })),
  };
}

const DEFAULT_RESPONDERS: Record<string, Responder> = {
  'continuity_sauce-edit': (req) => {
    const own = new RegExp(`## Your file: [^\\n]+\\n\\n${FAKE_WRITE}(.+)`).exec(req.messages.at(-1)?.content ?? '');
    return { files: own?.[1] ? [JSON.parse(own[1])] : [] };
  },
  'continuity_sauce-catchup': () => ({ files: [], notes: '' }),
  // Steps of every merge that tests rarely care about: chapter summaries, and choosing what to read.
  'continuity_chapter-summary': () => ({ summary: 'A chapter.' }),
  'continuity_read-files': () => ({ read: [], why: '' }),
  maverick_ideas: () => ({ options: [{ idea: 'Let the storm arrive a day early.', why: 'Everything has to happen at once.' }], pick: 'The early storm.' }),
  'drafter_read-files': () => ({ read: [], why: '' }),
  'composer_read-files': () => ({ read: [], why: '' }),
  'producer_read-files': () => ({ read: [], why: '' }),
};

/** A reply sent exactly as written, for testing malformed or incomplete answers. */
export class RawText {
  constructor(readonly text: string) {}
}

/** A scripted model: answers by the JSON schema name, which is "<agent>_<purpose>". */
export class FakeProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  readonly maxOutputTokens = 128_000;
  readonly calls: LlmRequest[] = [];
  private readonly responders: Record<string, Responder>;
  /**
   * Tests script the chapter plan inside the sauce update, as it was until 2026-12-13; the fake
   * keeps it and answers `continuity_chapter-plan` with it, unless a test scripts that call.
   */
  private chapterPlan: unknown[] = [];

  constructor(responders: Record<string, Responder>) {
    this.responders = { 'continuity_chapter-plan': () => ({ chapterPlan: this.chapterPlan }), ...DEFAULT_RESPONDERS, ...responders };
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.calls.push(req);
    if (req.json) assertStrictSchema(req.json.schema);
    const name = req.json?.name ?? '';
    const responder = this.responders[name];
    if (!responder) throw new Error(`FakeProvider has no responder for "${name}"`);
    let reply = await abortable(responder(req), req.signal);
    if (name === 'continuity_sauce-update') {
      if (typeof reply === 'object' && reply !== null && 'chapterPlan' in reply && Array.isArray(reply.chapterPlan)) this.chapterPlan = reply.chapterPlan;
      reply = asSaucePlan(reply);
    }
    return {
      text: reply instanceof RawText ? reply.text : JSON.stringify(fillFromSchema(reply, req.json?.schema)),
      model: 'claude-opus-5-5',
      stopReason: 'end_turn',
      usage: { inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0 },
    };
  }

  names(): string[] {
    return this.calls.map((c) => c.json?.name ?? '');
  }
}

export const ALL_FIELDS = {
  workingTitle: 'The Furnace',
  targetFormat: 'novella',
  audienceEducation: 'general adult',
  audienceMaturity: 'adult',
  targetLength: '30,000 words',
  genreAndSubject: 'near-future domestic drama about home fusion',
  sophistication: 'literary',
};

/** One pass, waiting for approval: the old single merge run, as merge parameters. */
export const ONE_ROUND: MergeParameters = { kind: 'full', proofread: 'whole', maxRounds: 1, stopAt: 'minor', budgetUsd: 50, stopWhenStuck: true, atEnd: 'wait' };

/** Wait until the project's merge job (a round, or accepting) has ended. */
export async function waitForMerge(projectId: string): Promise<void> {
  for (let i = 0; i < 400 && isMerging(projectId); i++) await new Promise((r) => setTimeout(r, 10));
  if (isMerging(projectId)) throw new Error('the merge did not finish');
}

/** Start a merge of every waiting intent (or the ones named) and wait for it to stop. */
export async function mergeNow(store: ProjectStore, parameters: MergeParameters = ONE_ROUND, intentIds?: string[]): Promise<MergeRecord> {
  await performMergeAction(store, { action: 'start', parameters, intentIds });
  await waitForMerge(store.projectId);
  return currentMergeRecord(store);
}

/** Run one merge action and wait for any job it starts. */
export async function actNow(store: ProjectStore, req: MergeActionRequest): Promise<MergeRecord> {
  await performMergeAction(store, req);
  await waitForMerge(store.projectId);
  return currentMergeRecord(store);
}

/** Merge every waiting intent in one round and accept the result: the old "merge, then commit". */
export async function mergeAndAccept(store: ProjectStore): Promise<MergeRecord> {
  const merged = await mergeNow(store);
  if (merged.state !== 'approving') throw new Error(`The merge did not finish: ${merged.reason?.detail ?? merged.state}`);
  return actNow(store, { action: 'accept' });
}

/**
 * A git server on this computer for GitHub tests: the system's `git http-backend` behind a small
 * HTTP server, so pushes and fetches go over HTTP exactly as they do to GitHub. Needs git installed;
 * `hasSystemGit` says whether it is.
 */
export const hasSystemGit = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

export async function gitHttpServer(): Promise<{
  urlFor: (name: string) => string;
  makeBare: (name: string) => string;
  git: (name: string, ...args: string[]) => string;
  /** Stay silent this long before answering a push, as GitHub does while it checks a large one. */
  quietBeforePushReply: (ms: number) => void;
  close: () => Promise<void>;
}> {
  let quietMs = 0;
  const root = mkdtempSync(path.join(os.tmpdir(), 'skai-git-server-'));
  const server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://localhost');
    const child = spawn('git', ['http-backend'], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: '1',
        REQUEST_METHOD: req.method ?? 'GET',
        PATH_INFO: decodeURIComponent(u.pathname),
        QUERY_STRING: u.search.slice(1),
        CONTENT_TYPE: req.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: req.headers['content-encoding'] ?? '',
        REMOTE_USER: 'tester',
        REMOTE_ADDR: '127.0.0.1',
      },
    });
    req.pipe(child.stdin);
    const isPush = u.pathname.endsWith('/git-receive-pack');
    let head = Buffer.alloc(0);
    let started = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (started) {
        res.write(chunk);
        return;
      }
      head = Buffer.concat([head, chunk]);
      const crlf = head.indexOf('\r\n\r\n');
      const lf = head.indexOf('\n\n');
      const end = crlf >= 0 ? crlf : lf;
      if (end < 0) return;
      const sep = crlf >= 0 ? 4 : 2;
      let status = 200;
      for (const line of head.subarray(0, end).toString().split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const key = line.slice(0, i).trim();
        const value = line.slice(i + 1).trim();
        if (key.toLowerCase() === 'status') status = Number(value.split(' ')[0]);
        else res.setHeader(key, value);
      }
      res.statusCode = status;
      started = true;
      res.write(head.subarray(end + sep));
    });
    // Hold the whole reply to a push back for `quietMs`, so the client hears nothing meanwhile.
    if (isPush && quietMs > 0) {
      const held: Buffer[] = [];
      child.stdout.removeAllListeners('data');
      child.stdout.on('data', (chunk: Buffer) => held.push(chunk));
      child.stdout.on('end', () => {
        setTimeout(() => {
          const all = Buffer.concat(held);
          const end = all.indexOf('\r\n\r\n') >= 0 ? all.indexOf('\r\n\r\n') : all.indexOf('\n\n');
          const sep = all.indexOf('\r\n\r\n') >= 0 ? 4 : 2;
          for (const line of all.subarray(0, end).toString().split(/\r?\n/)) {
            const i = line.indexOf(':');
            if (i > 0 && line.slice(0, i).trim().toLowerCase() !== 'status') res.setHeader(line.slice(0, i).trim(), line.slice(i + 1).trim());
          }
          res.end(all.subarray(end + sep));
        }, quietMs);
      });
      return;
    }
    child.stdout.on('end', () => res.end());
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    urlFor: (name) => `http://127.0.0.1:${port}/${name}.git`,
    makeBare: (name) => {
      const dir = path.join(root, `${name}.git`);
      execFileSync('git', ['init', '--bare', '--quiet', '-b', 'main', dir]);
      return dir;
    },
    quietBeforePushReply: (ms) => {
      quietMs = ms;
    },
    git: (name, ...args) => execFileSync('git', ['--git-dir', path.join(root, `${name}.git`), ...args], { encoding: 'utf8' }),
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

/** Read a zip back: each entry's name, method and text, in order. */
export function unzip(data: Uint8Array): { name: string; stored: boolean; data: Buffer }[] {
  const b = Buffer.from(data);
  const out: { name: string; stored: boolean; data: Buffer }[] = [];
  let i = 0;
  while (b.readUInt32LE(i) === 0x04034b50) {
    const method = b.readUInt16LE(i + 8);
    const size = b.readUInt32LE(i + 18);
    const nameLength = b.readUInt16LE(i + 26);
    const extra = b.readUInt16LE(i + 28);
    const name = b.subarray(i + 30, i + 30 + nameLength).toString('utf8');
    const body = b.subarray(i + 30 + nameLength + extra, i + 30 + nameLength + extra + size);
    out.push({ name, stored: method === 0, data: method === 0 ? Buffer.from(body) : inflateRawSync(body) });
    i += 30 + nameLength + extra + size;
  }
  return out;
}
