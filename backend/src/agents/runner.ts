import { checkCancelled, currentJob, JobCancelledError } from '../projects/jobs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ProjectStore } from '../projects/projectStore';
import { resolveModel } from '../providers/llm/registry';
import { isBusy, LlmConnectionError, LlmRefusalError, LlmStoppedError, LlmTruncatedError, type LlmImage, type LlmMessage, type LlmResponse } from '../providers/llm/types';
import { costSummary, recordLlmCall } from '../trace/tracer';
import { keepAwake } from '../providers/power';
import { createLogger } from '../logger';
import { CONVENTIONS } from './conventions';
import { loadAgent, readCoaching } from './definitions';
import type { Consultation, WebSource } from '@skai/shared';
import { isWebSearchConfigured, searchWeb } from '../providers/search';

const log = createLogger('AgentRunner');

export class BudgetExceededError extends Error {}

/**
 * Refuse paid work the project's spend cap doesn't allow: when it is already reached, or when
 * `nextUsd` (what the work should cost) would pass it. Every paid call checks here.
 */
export async function checkSpendCap(store: ProjectStore, nextUsd = 0, what = 'This'): Promise<void> {
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  if (spent.overCap) {
    throw new BudgetExceededError(`This project has spent $${spent.totalUsd.toFixed(2)}, at or over its cap of $${spent.capUsd.toFixed(2)}. Raise the cap in project settings to continue.`);
  }
  if (spent.totalUsd + nextUsd > spent.capUsd) {
    throw new BudgetExceededError(`${what} (about $${nextUsd.toFixed(2)}) would pass the project's spend cap of $${spent.capUsd.toFixed(2)} (spent $${spent.totalUsd.toFixed(2)}). Raise the cap in project settings to continue.`);
  }
}

/** Errors that end the whole run, even where one agent's failure would only be reported: the spend cap and a cancel. */
export function stopsTheRun(err: unknown): boolean {
  return err instanceof BudgetExceededError || err instanceof JobCancelledError;
}
export class AgentOutputError extends Error {}

/** How many times a reply whose form is wrong is asked for again. Each re-ask reads the conversation from the cache. */
export const FORM_REASKS = 2;

const UNSUPPORTED_SCHEMA_KEYWORDS = [
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
] as const;

/**
 * Make a JSON schema acceptable to every provider's strict mode: every object
 * closed and every property required. LLM-facing schemas therefore avoid
 * optional fields.
 */
export function strictJsonSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { target: 'draft-7', io: 'output' }) as Record<string, unknown>;
  delete json.$schema;
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (typeof node !== 'object' || node === null) return;
    const obj = node as Record<string, unknown>;
    // Strict modes reject numeric and length bounds (zod adds them to every .int()); zod still checks them on the reply.
    for (const key of UNSUPPORTED_SCHEMA_KEYWORDS) delete obj[key];
    if (obj.type === 'object' && typeof obj.properties === 'object' && obj.properties !== null) {
      obj.additionalProperties = false;
      obj.required = Object.keys(obj.properties);
    }
    Object.values(obj).forEach(visit);
  };
  visit(json);
  return json;
}

/** Where a reply's JSON breaks, shown to the agent so it can fix that spot rather than guess. */
function brokenAt(body: string, err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const at = /position (\d+)/.exec(message);
  if (!at) return message;
  const pos = Number(at[1]);
  return `${message}. The JSON breaks here (marked »«): …${body.slice(Math.max(0, pos - 160), pos)}»«${body.slice(pos, pos + 80)}…`;
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  const body = fenced?.[1] ?? trimmed;
  try {
    return JSON.parse(body);
  } catch (err) {
    const start = body.indexOf('{');
    const end = body.lastIndexOf('}');
    if (start < 0 || end <= start) throw new AgentOutputError('Reply was not JSON');
    const inner = body.slice(start, end + 1);
    try {
      return JSON.parse(inner);
    } catch (innerErr) {
      throw new AgentOutputError(inner === body ? brokenAt(body, err) : brokenAt(inner, innerErr));
    }
  }
}

/**
 * Fill fields the reply left out with their empty value: '' for text, [] for a list, false for a
 * flag. Every field is required (strict schemas), and "empty when none" is what each means, so a
 * left-out field is read as empty rather than throwing the whole answer away: on 2026-12-05 a
 * Project N catch-up left out only its notes, and the re-ask to add them broke the JSON, failing an
 * auto round that had cost $10. Numbers, choices and objects are never guessed.
 */
export function fillLeftOut(value: unknown, schema: unknown, path = '', filled: string[] = []): string[] {
  if (typeof schema !== 'object' || schema === null) return filled;
  const s = schema as { type?: unknown; properties?: Record<string, unknown>; items?: unknown };
  if (Array.isArray(value)) {
    value.forEach((v, i) => fillLeftOut(v, s.items, `${path}[${i}]`, filled));
    return filled;
  }
  if (typeof value !== 'object' || value === null || !s.properties) return filled;
  const obj = value as Record<string, unknown>;
  for (const [key, prop] of Object.entries(s.properties)) {
    const where = path ? `${path}.${key}` : key;
    if (key in obj) {
      fillLeftOut(obj[key], prop, where, filled);
      continue;
    }
    const type = (prop as { type?: unknown }).type;
    const empty = type === 'string' ? '' : type === 'array' ? [] : type === 'boolean' ? false : undefined;
    if (empty === undefined) continue;
    obj[key] = empty;
    filled.push(where);
  }
  return filled;
}

export interface RunAgentOptions<T> {
  store: ProjectStore;
  agent: string;
  /** Short label for the trace and the run log, e.g. "chat" or "sauce-update". */
  purpose: string;
  traceId: string;
  /** The task: objective, the slice of sauce and draft needed, and what to return. */
  brief: string;
  /**
   * Project material many calls share byte for byte (fields, intents, sauce, the draft).
   * It goes ahead of the agent's role in the prompt, so every call with the same material
   * reads it from the provider's prompt cache. Keep anything that varies in the brief.
   */
  context?: string;
  schema: z.ZodType<T>;
  /** Earlier turns of a conversation with this agent. */
  history?: LlmMessage[];
  /** Pictures sent with the brief, e.g. rendered pages for a reviewer. The run file notes how many. */
  images?: LlmImage[];
  /** Folder in assistant/runs/ where this exchange is saved for the author to read. */
  runPath?: string;
  /**
   * Files the agent may open before it does the task. The material holds an index of them
   * (chapter summaries, say); the agent first names the ones it needs in full, gets them, and
   * then answers. Reading on demand keeps every prompt to what the task needs: whole-book
   * prompts grow with the book, and accuracy falls as prompts grow ("context rot").
   */
  library?: Record<string, string>;
  /**
   * A creative partner the agent may consult once before it answers (the Producer's Maverick).
   * The schema must have a string `consult` field: empty means no; a question means "ask it
   * first". The agent then answers with the partner's ideas in hand, free to ignore them.
   */
  partner?: string;
  /**
   * The agent may search the web once before it answers. The schema must have a `search` list of
   * queries: empty means no; queries mean "search first". It gets the results (titles, links,
   * snippets) and answers again. Without a search key it is told search is not set up.
   */
  search?: boolean;
}

/** At most this many queries for one search step. */
export const MAX_SEARCHES = 3;

/** What the agent asked to search for, if anything: a non-empty `search` list. */
function searchesOf(value: unknown): string[] {
  if (typeof value !== 'object' || value === null || !('search' in value) || !Array.isArray(value.search)) return [];
  return value.search.filter((q): q is string => typeof q === 'string' && q.trim() !== '').map((q) => q.trim()).slice(0, MAX_SEARCHES);
}

function searchNote(configured: boolean): string {
  return configured
    ? `## Web search\n\nYou can search the web before you answer: put up to ${MAX_SEARCHES} queries in search and give nothing else yet. You will get each query's results (title, link, snippet), and then you answer. Search when the author asks you to look something up, or when your answer rests on real-world facts you are unsure of or that may have changed. Name the links you used. Otherwise leave search empty.`
    : '## Web search\n\nWeb search is not set up: there is no Brave, Gemini or Anthropic key on the Config screen. Leave search empty. If the author asks you to look something up, say that, and answer from what you know, saying it is unchecked.';
}

/** What a partner returns when consulted. */
export const IdeasOut = z.object({
  options: z
    .array(z.object({ idea: z.string().describe('The option, specific: what happens, the image, the line'), why: z.string().describe('Its case, in a line') }))
    .describe('Three to five distinct options, from the natural choice to the daring one'),
  pick: z.string().describe('Your pick, and why'),
});

/** What the agent asked its partner, if anything: a non-empty `consult` field. */
function consultOf(value: unknown): string {
  if (typeof value !== 'object' || value === null || !('consult' in value) || typeof value.consult !== 'string') return '';
  return value.consult.trim();
}

/** How an agent is told about its partner. */
function partnerNote(partner: { name: string; objective: string }): string {
  return [
    '## Your creative partner',
    `${partner.name}: ${partner.objective} When the author has left a creative choice to you and given little to go on, when you are torn between options, or when you want richer ideas than your own, you may ask it first: put one question in consult, naming the decision, the options you see and what you need, and give nothing else yet. You will get its ideas, and then you answer. Otherwise leave consult empty, as you will most of the time. Its ideas are suggestions: use, adapt or ignore them; the decision is yours.`,
  ].join('\n\n');
}

function renderIdeas(ideas: z.infer<typeof IdeasOut>): string {
  return `${ideas.options.map((o, i) => `${i + 1}. ${o.idea}\n   *Why:* ${o.why}`).join('\n')}\n\n**Pick:** ${ideas.pick}`;
}

/** The first step of a call with a library: which files to read before answering. */
export const ReadFilesOut = z.object({
  all: z.boolean().describe('True only when the task needs every file in full, such as a check or proofread of the whole book; read is then ignored.'),
  read: z.array(z.string()).describe('Files to read in full before you do the task, by the exact names listed. Empty when what you have is enough.'),
  why: z.string().describe('In a sentence, why these files.'),
});

/**
 * At most this many files are opened for one call when the agent picks them, so a request can't
 * pull in the whole book by accident. A task that needs every file says so (`all`): Circle Pond's
 * full proofreading sweep (v0009, 2026-12-07) had 14 sections, and Continuity planned it without
 * reading two of them because the limit was reached.
 */
export const MAX_LIBRARY_FILES = 12;

export interface RunAgentResult<T> {
  output: T;
  model: string;
  /** Set when the agent consulted its partner for this answer. */
  consulted?: Consultation;
  /** Set when the agent searched the web for this answer: every page the searches returned. */
  searched?: { queries: string[]; sources: WebSource[] };
}

let sequence = 0;

/** Parallel calls share material; each file is written by the first of them only. */
const materialWrites = new Map<string, Promise<void>>();
function writeOnce(file: string, write: () => Promise<void>): Promise<void> {
  let pending = materialWrites.get(file);
  if (!pending) {
    pending = write().finally(() => materialWrites.delete(file));
    materialWrites.set(file, pending);
  }
  return pending;
}

/**
 * How long to wait before each new try when a model service is busy (429, 5xx, overloaded).
 * Anthropic's and OpenAI's SDKs already retry for a few seconds; Gemini's does not, and its 503
 * "high demand" lasts longer than that. Two tries over about a minute, then the error stands.
 */
export const BUSY_WAITS_MS = [20_000, 45_000];

/** Wait, ending early (as a cancel) if the job is cancelled. */
function waitOrCancel(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new JobCancelledError());
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(new JobCancelledError());
    };
    signal?.addEventListener('abort', stop, { once: true });
  });
}

/** Brief one agent, call its model, trace the call, and validate the answer. */
/** Output room added to every request for the model's thinking, beyond the agent's answer budget. */
export const THINKING_ROOM = 64_000;

export async function runAgent<T>(opts: RunAgentOptions<T>): Promise<RunAgentResult<T>> {
  // Inside a background job, a cancel stops new calls and aborts those in flight.
  const job = currentJob();
  checkCancelled();
  await checkSpendCap(opts.store);

  const def = await loadAgent(opts.store, opts.agent);
  const resolved = resolveModel(def.provider, def.model);
  if (resolved.substitutedFrom) {
    log.warn({ agent: def.name, wanted: resolved.substitutedFrom, using: resolved.model }, 'Agent model unavailable; using fallback');
  }

  const jsonSchema = strictJsonSchema(opts.schema);
  // The partner, when this agent has one and the author has it switched on.
  const partner = opts.partner ? await loadAgent(opts.store, opts.partner).catch(() => null) : null;
  const partnerOn = partner?.active ? partner : null;
  const searchable = opts.search ? isWebSearchConfigured() : false;
  const brief = [
    opts.brief,
    opts.partner ? (partnerOn ? partnerNote(partnerOn) : '## Your creative partner\n\nIt is switched off. Leave consult empty.') : '',
    opts.search ? searchNote(searchable) : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const coaching = await readCoaching(opts.store, def.name);
  // Most widely shared first, for prompt caching: conventions, the shared material, then this agent's role.
  const role = [
    `# Your role: ${def.name}\nObjective: ${def.objective}\n\n${def.prompt}`,
    coaching ? `# Coaching from the author\nPrinciples the author has taught you. Apply them in spirit; they are not text to reuse.\n\n${coaching}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const system = [CONVENTIONS, opts.context ? `# Project material\n\nShared by every agent working on this step. Your role and task follow.\n\n${opts.context}` : '', role].filter(Boolean);
  const messages: LlmMessage[] = [
    ...(opts.history ?? []),
    {
      role: 'user',
      content: `${brief}\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(jsonSchema)}`,
      ...(opts.images?.length ? { images: opts.images } : {}),
    },
  ];

  // The model in use; a refusal can move the call to the provider's default model.
  let model = resolved.model;
  // What the call is for: the task, or first choosing files to read (a different schema).
  let phase = { purpose: opts.purpose, schema: jsonSchema };
  const call = async (msgs: LlmMessage[], maxTokens = def.maxTokens): Promise<LlmResponse> => {
    checkCancelled();
    const startMs = Date.now();
    const ended = job?.call({ agent: def.name, purpose: phase.purpose, model: `${resolved.provider.id}/${model}` });
    // Each call keeps the computer awake until it ends, not only while its job runs. On 2026-12-13
    // Project N's merge paused when one call failed, its job released the hold, and the Mac slept five
    // seconds later while the other candidates' calls were still running; they hung and failed.
    const awake = keepAwake(`${def.name} · ${phase.purpose}`);
    try {
      const res = await resolved.provider.complete({
        model,
        system,
        messages: msgs,
        maxTokens,
        effort: def.effort,
        temperature: def.temperature,
        json: { name: `${def.name}_${phase.purpose}`.replace(/[^a-zA-Z0-9_-]/g, '_'), schema: phase.schema },
        signal: job?.signal,
      });
      await recordLlmCall(opts.store, {
        traceId: opts.traceId,
        agent: def.name,
        purpose: phase.purpose,
        provider: resolved.provider.id,
        requestModel: model,
        responseModel: res.model,
        startMs,
        endMs: Date.now(),
        inputTokens: res.usage.inputTokens,
        outputTokens: res.usage.outputTokens,
        cacheReadTokens: res.usage.cacheReadTokens,
        cacheWriteTokens: res.usage.cacheWriteTokens,
      });
      return res;
    } catch (err) {
      await recordLlmCall(opts.store, {
        traceId: opts.traceId,
        agent: def.name,
        purpose: phase.purpose,
        provider: resolved.provider.id,
        requestModel: model,
        responseModel: model,
        startMs,
        endMs: Date.now(),
        // A truncated or declined call is still billed; other failures report no usage.
        inputTokens: err instanceof LlmStoppedError ? err.usage.inputTokens : 0,
        outputTokens: err instanceof LlmStoppedError ? err.usage.outputTokens : 0,
        cacheReadTokens: err instanceof LlmStoppedError ? err.usage.cacheReadTokens : 0,
        cacheWriteTokens: err instanceof LlmStoppedError ? err.usage.cacheWriteTokens : 0,
        error: job?.signal.aborted ? 'Cancelled by the author' : err instanceof Error ? err.message : String(err),
      });
      if (job?.signal.aborted) throw new JobCancelledError();
      throw err;
    } finally {
      ended?.();
      awake();
    }
  };

  // An agent's maxTokens is its answer budget. Claude (and OpenAI's reasoning models) count
  // thinking against the same output limit, so each request adds THINKING_ROOM on top, up to
  // the provider's ceiling; a limit costs nothing until it is used. On 2026-12-05 a Project N
  // rework's sauce update thought for about 55K of its 64K tokens and was cut off nine
  // thousand tokens into a well-formed answer; the same task had fit at 43K the run before.
  // A cut-off reply is not retried: the room is already there, and a retry repeats all the
  // thinking (a 128K retry on 2026-12-04 streamed 28 minutes and then dropped).
  const ceiling = resolved.provider.maxOutputTokens;
  const limit = Math.min(ceiling, def.maxTokens + THINKING_ROOM);
  const callSized = async (msgs: LlmMessage[]): Promise<LlmResponse> => {
    try {
      return await call(msgs, limit);
    } catch (err) {
      if (!(err instanceof LlmTruncatedError)) throw err;
      throw new LlmTruncatedError(
        `The ${def.name} agent's reply (${opts.purpose}) was too long: it was cut off at ${limit.toLocaleString('en-US')} tokens, thinking included, before it finished. Nothing it wrote was used.`,
        err.usage,
        err.partial,
      );
    }
  };

  // Safety classifiers can decline legitimate fiction. On 2026-11-29 Fable declined all four
  // compositions of a chapter about an AI hiding its reasoning, each a minute or two into
  // writing, so retrying the same model only spends time and money. Fall back to the
  // provider's default model at once; the reply says which model answered.
  const providerDefault = (() => {
    try {
      const r = resolveModel(def.provider, '');
      return !r.substitutedFrom && r.provider.id === resolved.provider.id ? r.model : '';
    } catch {
      return '';
    }
  })();
  // A connection that drops mid-call is tried once more: losing a whole merge to it is worse
  // than paying for a second call (two dropped on 2026-12-04, after 15 and 28 minutes).
  let redialed = false;
  // A busy service is waited for and asked again, a little longer each time (BUSY_WAITS_MS).
  let busyTries = 0;
  const callWithRoom = async (msgs: LlmMessage[]): Promise<LlmResponse> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await callSized(msgs);
      } catch (err) {
        if (err instanceof LlmConnectionError && !redialed && !job?.signal.aborted) {
          redialed = true;
          log.warn({ agent: def.name, purpose: opts.purpose, err: err.message }, 'Connection dropped; trying the call once more');
          continue;
        }
        const wait = BUSY_WAITS_MS[busyTries];
        if (isBusy(err) && wait !== undefined && !job?.signal.aborted) {
          busyTries += 1;
          log.warn({ agent: def.name, purpose: opts.purpose, waitMs: wait, err: err instanceof Error ? err.message : String(err) }, 'Model service busy; waiting, then asking again');
          await waitOrCancel(wait, job?.signal);
          continue;
        }
        if (!(err instanceof LlmRefusalError)) throw err;
        if (attempt === 0 && providerDefault && providerDefault !== model) {
          log.warn({ agent: def.name, purpose: opts.purpose, from: model, to: providerDefault, err: err.message }, 'Model declined; using the provider default model');
          model = providerDefault;
          continue;
        }
        throw err;
      }
    }
  };

  const saveRun = async (model: string, reply: string) => {
    if (!opts.runPath) return;
    sequence += 1;
    const file = `${opts.runPath}/${String(Date.now())}-${String(sequence).padStart(3, '0')}-${def.name}-${opts.purpose}.md`;
    // Shared material is saved once per run, and each exchange points to it.
    let material = '';
    if (opts.context) {
      const materialFile = `${opts.runPath}/material-${createHash('sha256').update(opts.context).digest('hex').slice(0, 8)}.md`;
      await writeOnce(materialFile, async () => {
        if (!(await opts.store.exists(materialFile))) await opts.store.writeAssistant(materialFile, `# Project material shared by the agents\n\n${opts.context}\n`);
      });
      material = `Shared material: ${materialFile.split('/').pop() ?? materialFile}\n\n`;
    }
    await opts.store.writeAssistant(file, `# ${def.name} · ${opts.purpose}\n\nModel: ${resolved.provider.id}/${model}\n\n${material}## Brief\n\n${opts.images?.length ? `(${opts.images.length} picture(s) sent with this brief)\n\n` : ''}${brief}\n\n## Reply\n\n${reply}\n`);
  };

  // With a library, the agent first says which files it needs, and gets them.
  let reading = '';
  if (opts.library && Object.keys(opts.library).length) {
    const names = Object.keys(opts.library).sort();
    const readSchema = strictJsonSchema(ReadFilesOut);
    const first = messages.pop() as LlmMessage;
    const ask: LlmMessage = {
      ...first,
      content: `${brief}\n\n## Before you start: what to read\n\nThe material summarizes these files; you can read any of them in full first, up to ${MAX_LIBRARY_FILES}: ${names.join(', ')}. Ask for every file you need to do this task well, and only those. When the task needs every one of them (a check or proofread of the whole book), set all instead. Do not do the task yet.\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(readSchema)}`,
    };
    phase = { purpose: 'read-files', schema: readSchema };
    let wanted: string[] = [];
    let all = false;
    let why = '';
    try {
      const look = await callWithRoom([...messages, ask]);
      const parsed = parseOutput(look.text, ReadFilesOut, strictJsonSchema(ReadFilesOut));
      if (parsed.ok) {
        all = parsed.value.all;
        wanted = all ? names : [...new Set(parsed.value.read)];
        why = parsed.value.why;
      } else log.warn({ agent: def.name, purpose: opts.purpose, error: parsed.error }, 'Unreadable list of files to read; going on without');
      messages.push(ask, { role: 'assistant', content: look.text });
    } finally {
      phase = { purpose: opts.purpose, schema: jsonSchema };
    }
    const limit = all ? names.length : MAX_LIBRARY_FILES;
    const opened = wanted.filter((n) => n in (opts.library ?? {})).slice(0, limit);
    const unknown = wanted.filter((n) => !(n in (opts.library ?? {})));
    const skipped = wanted.filter((n) => n in (opts.library ?? {})).slice(limit);
    reading = `Read: ${all ? `all ${opened.length} files` : opened.join(', ') || 'nothing'}${why ? ` (${why})` : ''}${unknown.length ? `. Not found: ${unknown.join(', ')}` : ''}${skipped.length ? `. Over the limit: ${skipped.join(', ')}` : ''}\n\n`;
    messages.push({
      role: 'user',
      content: [
        opened.length ? `## The files you asked to read\n\n${opened.map((n) => `### ${n}\n\n${opts.library?.[n] ?? ''}`).join('\n\n')}` : 'You asked to read nothing more.',
        unknown.length ? `These are not files you can open: ${unknown.join(', ')}.` : '',
        skipped.length ? `Only ${MAX_LIBRARY_FILES} files can be opened; not opened: ${skipped.join(', ')}.` : '',
        `Now do the task. Reply with one JSON object only, matching this JSON schema:\n${JSON.stringify(jsonSchema)}`,
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
  }

  // One answer: the call, its form checked, and one re-ask if the form is wrong.
  const answer = async (msgs: LlmMessage[]) => {
    let response: LlmResponse;
    try {
      response = await callWithRoom(msgs);
    } catch (err) {
      // A failed call is when the brief matters most, so it is saved too.
      // A cut-off reply is kept, so the run file shows what the agent was writing when it ran out.
      const partial = err instanceof LlmTruncatedError && err.partial ? `\n\nWhat it wrote before it was cut off:\n\n\`\`\`\n${err.partial}\n\`\`\`` : '';
      await saveRun(model, `(failed) ${err instanceof Error ? err.message : String(err)}${partial}`);
      throw err;
    }
    let parsed = parseOutput(response.text, opts.schema, jsonSchema);
    let rejected = '';
    // Fixing the reply's form needs the reply, not the pictures again: they are most of the cost
    // (2026-12-04: a PDF review re-sent 51 page images, about 30k tokens, to fix its JSON).
    const asked = msgs.map(({ images: _images, ...m }) => m);
    for (let ask = 1; !parsed.ok && ask <= FORM_REASKS; ask += 1) {
      log.warn({ agent: def.name, purpose: opts.purpose, error: parsed.error, ask }, 'Invalid agent output; asking again');
      rejected += `Rejected (${parsed.error}):\n\n\`\`\`\n${response.text}\n\`\`\`\n\nAsked again:\n\n`;
      asked.push(
        { role: 'assistant', content: response.text },
        { role: 'user', content: `That reply did not match the schema: ${parsed.error}. Reply again with the whole JSON object only, every field inside its one outer object.` },
      );
      response = await callWithRoom(asked);
      parsed = parseOutput(response.text, opts.schema, jsonSchema);
    }
    if (parsed.ok && parsed.filled.length) rejected += `Left out, taken as empty: ${parsed.filled.join(', ')}\n\n`;
    return { response, parsed, rejected };
  };

  let { response, parsed, rejected } = await answer(messages);

  // The agent asked to search first: run the searches, then its real answer.
  let searched: RunAgentResult<T>['searched'];
  const queries = searchable && parsed.ok ? searchesOf(parsed.value) : [];
  if (queries.length) {
    job?.step(`Searching the web: ${queries.join(' · ')}`);
    const results = await Promise.all(
      queries.map(async (q) => {
        checkCancelled();
        return { q, res: await searchWeb(opts.store, opts.traceId, q) };
      }),
    );
    searched = { queries, sources: results.flatMap(({ q, res }) => (res.ok ? res.results.map((r) => ({ url: r.url, title: r.title, query: q, use: 'consulted' as const })) : [])) };
    const found = results
      .map(({ q, res }) => `### ${q}\n\n${res.ok ? res.results.map((r) => `- [${r.title}](${r.url}): ${r.snippet}`).join('\n') || '(no results)' : `The search failed: ${res.errorMessage}`}`)
      .join('\n\n');
    messages.push(
      { role: 'assistant', content: response.text },
      { role: 'user', content: `## What the web search found\n\n${found}\n\nNow give your whole answer, with search empty. Say what you found and name the links you relied on; where the results don't settle it, say so.\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(jsonSchema)}` },
    );
    rejected = `${rejected}Searched: ${queries.join(' · ')}\n\n\`\`\`json\n${response.text}\n\`\`\`\n\n${found}\n\nThen answered:\n\n`;
    let second = await answer(messages);
    // Asked to search again, it has left its answer empty ("give nothing else yet"): searching
    // is done, so it answers now with what it has. A Producer reply left empty this way failed
    // every later chat call on Claude, which refuses an empty turn.
    if (second.parsed.ok && searchesOf(second.parsed.value).length) {
      messages.push(
        { role: 'assistant', content: second.response.text },
        { role: 'user', content: `The search is done: there are no more searches this turn. Give your whole answer now from what you have, with search empty, and say what is still unchecked.\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(jsonSchema)}` },
      );
      rejected += `${second.rejected}Asked to search again:\n\n\`\`\`json\n${second.response.text}\n\`\`\`\n\nTold to answer now:\n\n`;
      second = await answer(messages);
    }
    response = second.response;
    parsed = second.parsed;
    rejected += second.rejected;
  }

  // The agent asked its partner first: get the ideas, then its real answer, which is its own.
  let consulted: Consultation | undefined;
  const question = partnerOn && parsed.ok ? consultOf(parsed.value) : '';
  if (partnerOn && question) {
    const partner = partnerOn;
    let ideas = '';
    let partnerModel = '';
    try {
      const run = await runAgent({
        store: opts.store,
        agent: partner.name,
        purpose: 'ideas',
        traceId: opts.traceId,
        runPath: opts.runPath,
        schema: IdeasOut,
        context: opts.context,
        history: opts.history,
        brief: `# ${def.name} asks you\n\n${question}\n\n## What ${def.name} is working on\n\n${opts.brief}`,
      });
      ideas = renderIdeas(run.output);
      partnerModel = run.model;
    } catch (err) {
      if (stopsTheRun(err)) throw err;
      log.warn({ agent: def.name, partner: partner.name, err: err instanceof Error ? err.message : String(err) }, 'The partner could not answer; going on without');
    }
    if (ideas) consulted = { agent: partner.name, model: partnerModel, question, ideas };
    messages.push(
      { role: 'assistant', content: response.text },
      {
        role: 'user',
        content: `${
          ideas
            ? `## ${partner.name}'s ideas\n\n${ideas}\n\nThey are yours to use, adapt or ignore: you decide, and the answer is yours.`
            : `${partner.name} could not answer this time, so decide on your own.`
        } Now give your whole answer, with consult empty.\n\nReply with one JSON object only, matching this JSON schema:\n${JSON.stringify(jsonSchema)}`,
      },
    );
    rejected = `${rejected}Asked ${partner.name}: ${question}\n\n\`\`\`json\n${response.text}\n\`\`\`\n\n${ideas ? `${partner.name}'s ideas:\n\n${ideas}` : `${partner.name} could not answer.`}\n\nThen answered:\n\n`;
    const second = await answer(messages);
    response = second.response;
    parsed = second.parsed;
    rejected += second.rejected;
  }

  await saveRun(response.model, `${reading}${rejected}\`\`\`json\n${response.text}\n\`\`\``);

  if (!parsed.ok) throw new AgentOutputError(`${def.name} returned invalid output ${FORM_REASKS + 1} times: ${parsed.error}`);
  return { output: parsed.value, model: `${resolved.provider.id}/${response.model}`, ...(consulted ? { consulted } : {}), ...(searched ? { searched } : {}) };
}

function parseOutput<T>(text: string, schema: z.ZodType<T>, jsonSchema?: unknown): { ok: true; value: T; filled: string[] } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'not JSON' };
  }
  const filled = jsonSchema ? fillLeftOut(raw, jsonSchema) : [];
  const result = schema.safeParse(raw);
  if (result.success) return { ok: true, value: result.data, filled };
  return { ok: false, error: result.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
}
