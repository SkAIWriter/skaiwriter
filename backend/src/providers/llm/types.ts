import type { ProviderId } from '@skai/shared';

export type { Effort } from '@skai/shared';
import type { Effort } from '@skai/shared';

/** A picture sent with a message, e.g. a rendered PDF page for a reviewer to look at. */
export interface LlmImage {
  mime: 'image/png' | 'image/jpeg';
  base64: string;
}

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Pictures that go ahead of the text. User messages only. */
  images?: LlmImage[];
}

export interface LlmRequest {
  model: string;
  /**
   * The system prompt in segments, most widely shared first (conventions, then the
   * project material many calls share, then the agent's own role). Prompt caching is a
   * prefix match, so adapters that cache mark each segment's end; others join them.
   * Every message but the last is earlier conversation, so it is stable too.
   */
  system: string[];
  messages: LlmMessage[];
  maxTokens: number;
  effort?: Effort;
  /** Sent only by adapters whose provider accepts it. */
  temperature?: number;
  /** Ask for a JSON reply that matches this schema. The caller still validates it. */
  json?: { name: string; schema: Record<string, unknown> };
  /** Aborts the HTTP request; the caller decides what a cancelled call means. */
  signal?: AbortSignal;
}

/** inputTokens is the whole prompt, cached parts included; the cache fields say how much of it was read from or written to a cache. */
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
}

/** Joins system segments for providers that take one string; their caching is automatic on the prefix. */
export function joinSystem(segments: string[]): string {
  return segments.filter(Boolean).join('\n\n');
}

export interface LlmResponse {
  text: string;
  /** The model that actually answered (may differ after a fallback). */
  model: string;
  stopReason: string;
  usage: LlmUsage;
}

/** One adapter per provider. Add a provider by adding an adapter and a registry entry. */
export interface LlmProvider {
  readonly id: ProviderId;
  /** The most output (thinking included) a single call may ask for. A truncated call is retried once at this ceiling. */
  readonly maxOutputTokens: number;
  complete(request: LlmRequest): Promise<LlmResponse>;
}

/** A call the provider stopped. It is still billed for what was read and written, so it carries the usage. */
export class LlmStoppedError extends Error {
  constructor(
    message: string,
    readonly usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 },
  ) {
    super(message);
  }
}

/** The model or its safety classifier declined. */
export class LlmRefusalError extends LlmStoppedError {}
/** The model ran out of output budget. `partial` is what it wrote before it stopped, to see why. */
export class LlmTruncatedError extends LlmStoppedError {
  constructor(
    message: string,
    usage?: LlmUsage,
    readonly partial = '',
  ) {
    super(message, usage);
  }
}
/**
 * The connection dropped mid-call: nothing came back. Seen 2026-12-04 on calls that ran 15 to 28
 * minutes ("terminated"); the provider may still bill part of it.
 */
export class LlmConnectionError extends Error {}
export class ProviderNotConfiguredError extends Error {}

/** No provider has a key at all. The page answers it with a dialog to add one, then retries. */
export class NoModelKeyError extends ProviderNotConfiguredError {
  constructor() {
    super('This step needs an AI model. Add a key for any one model provider (Anthropic, OpenAI, Google Gemini or xAI) with the key icon (top right).');
  }
}

/** The HTTP status an SDK put on an error, or on any error it wraps; null when there is none. */
export function httpStatusOf(err: unknown): number | null {
  for (let e: unknown = err; e && typeof e === 'object'; e = 'cause' in e ? e.cause : null) {
    if ('status' in e && typeof e.status === 'number') return e.status;
  }
  return null;
}

/**
 * The service is busy or briefly down (rate limited, overloaded, 5xx), as opposed to refusing the
 * request. Such errors usually clear within a minute: Gemini's 503 "high demand" stopped Circle
 * Pond's Audience checker on 2026-12-07, and the merge went on without it.
 */
export function isBusy(err: unknown): boolean {
  const status = httpStatusOf(err);
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504 || status === 529;
}
