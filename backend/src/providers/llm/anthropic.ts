import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { LlmConnectionError, LlmRefusalError, LlmTruncatedError, type LlmProvider, type LlmRequest, type LlmResponse } from './types';

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
const FALLBACK_MODELS = new Set([
  'claude-fable-5-2',
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
]);
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

const CACHE = { type: 'ephemeral' } as const;
const MAX_BREAKPOINTS = 4;
/** How long a call waits for an earlier one with the same prefix to start streaming before going anyway. */
const PREFIX_WAIT_MS = 90_000;

export class AnthropicProvider implements LlmProvider {
  readonly id = 'anthropic' as const;
  /** Current Claude models allow 128K output tokens. */
  readonly maxOutputTokens = 128_000;
  private readonly client: Anthropic;

  /** Calls whose shared prefix is being written to the cache right now, by prefix. */
  private readonly warming = new Map<string, Promise<void>>();

  constructor(apiKey: string) {
    this.client = new Anthropic({ apiKey });
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const outputConfig: Anthropic.Beta.BetaOutputConfig = {};
    if (req.effort) outputConfig.effort = req.effort;
    // No output_config.format, on purpose. A structured-output schema invalidates the whole
    // prompt cache when it differs, and every agent and step has its own schema, so with it no
    // call could read another's cache: a merge wrote ~100k tokens of the same material four
    // times and read none (measured 2026-12-01; same schema: read 7,925 of 7,941 tokens;
    // different schema or none: read 0). Effort levels don't break it. The schema is in every
    // brief, and runAgent extracts, validates and re-asks once, so replies stay checked.

    // Prompt caching: a breakpoint at the end of each system segment (conventions, shared
    // project material, the agent's role) and on the last earlier message, so calls that
    // share a prefix read it from the cache. At most 4 breakpoints are allowed.
    const segments = req.system.filter(Boolean).slice(-(MAX_BREAKPOINTS - 1));
    const system: Anthropic.Beta.BetaTextBlockParam[] = segments.map((text) => ({ type: 'text', text, cache_control: CACHE }));
    // Claude refuses an empty text block, and a cache breakpoint on one. An earlier turn with
    // no text (a reply that came back empty) is left out, rather than failing every later call
    // that carries it, and the breakpoint goes on the last earlier turn that has text.
    const sendable = req.messages.filter((m, i) => i === req.messages.length - 1 || m.content.trim() !== '' || m.images?.length);
    const messages: Anthropic.Beta.BetaMessageParam[] = sendable.map((m, i) => ({
      role: m.role,
      content: [
        ...(m.images ?? []).map((img) => ({ type: 'image' as const, source: { type: 'base64' as const, media_type: img.mime, data: img.base64 } })),
        ...(m.content.trim() !== '' ? [{ type: 'text' as const, text: m.content, ...(i === sendable.length - 2 ? { cache_control: CACHE } : {}) }] : []),
      ],
    }));

    // Parallel calls with the same prefix can't read each other's cache until one starts
    // streaming, so a call waits for an earlier one with its prefix to begin.
    const prefix = createHash('sha256').update(`${req.model}\0${segments.slice(0, -1).join('\0')}`).digest('hex');
    // Only a request with shared material (three segments) is worth waiting for.
    const started = await this.waitForPrefix(prefix, segments.length >= 3);

    // Streaming keeps long drafts clear of HTTP timeouts.
    let message: Anthropic.Beta.BetaMessage;
    const startedAt = Date.now();
    // What came down the stream, so a dropped connection can say whether it had stalled.
    const progress: StreamProgress = { events: 0, lastAt: startedAt, outputTokens: 0, thinkingChars: 0, textChars: 0 };
    // A stream that goes quiet has stalled: with thinking summarized, a healthy one sends data
    // every few seconds. Calls on 2026-12-05 streamed for a while, went silent for 16 and 47
    // minutes, and were then cut off; now a stall ends the call after STALL_MS, and runAgent
    // tries it once more.
    const watch = new AbortController();
    const onCancel = () => watch.abort();
    req.signal?.addEventListener('abort', onCancel);
    let stalled = false;
    const watchdog = setInterval(() => {
      if (Date.now() - progress.lastAt < STALL_MS) return;
      stalled = true;
      watch.abort();
    }, STALL_CHECK_MS);
    try {
      const stream = this.client.beta.messages.stream(
        {
          model: req.model,
          max_tokens: req.maxTokens,
          system,
          messages,
          ...(Object.keys(outputConfig).length ? { output_config: outputConfig } : {}),
          ...(THINKS.test(req.model) ? { thinking: { type: 'adaptive' as const, display: 'summarized' as const } } : {}),
          ...(FALLBACK_MODELS.has(req.model) ? { betas: [FALLBACK_BETA], fallbacks: 'default' as const } : {}),
        },
        { signal: watch.signal },
      );
      stream.on('streamEvent', (event) => {
        started();
        progress.events += 1;
        progress.lastAt = Date.now();
        if (event.type === 'message_delta') progress.outputTokens = event.usage.output_tokens;
        if (event.type === 'content_block_delta' && event.delta.type === 'thinking_delta') progress.thinkingChars += event.delta.thinking.length;
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') progress.textChars += event.delta.text.length;
      });
      message = await stream.finalMessage();
    } catch (err) {
      if (stalled && !req.signal?.aborted) {
        throw new LlmConnectionError(`${req.model} stopped sending anything for ${Math.round(STALL_MS / 60_000)} minutes, so the call was ended (${describe(progress, startedAt)}).`);
      }
      throw dropped(err, req.model, startedAt, progress) ?? err;
    } finally {
      clearInterval(watchdog);
      req.signal?.removeEventListener('abort', onCancel);
      started();
    }

    const read = message.usage.cache_read_input_tokens ?? 0;
    const written = message.usage.cache_creation_input_tokens ?? 0;
    const usage = {
      // input_tokens is only the uncached remainder; the whole prompt is the sum.
      inputTokens: message.usage.input_tokens + written + read,
      outputTokens: message.usage.output_tokens,
      cacheReadTokens: read,
      cacheWriteTokens: written,
    };
    if (message.stop_reason === 'refusal') {
      const category = message.stop_details?.category ?? 'unspecified';
      throw new LlmRefusalError(`${req.model} declined the request (category: ${category})`, usage);
    }
    const text = message.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map((b) => b.text)
      .join('');
    if (message.stop_reason === 'max_tokens') {
      throw new LlmTruncatedError(`${req.model} hit max_tokens (${req.maxTokens}) before finishing`, usage, text);
    }

    return {
      text,
      model: message.model,
      stopReason: message.stop_reason ?? 'unknown',
      usage,
    };
  }

  /**
   * If a call with this prefix is still writing it to the cache, wait until it starts
   * streaming (or a time limit passes). Returns the function that marks this call as
   * started, which releases any calls waiting on it.
   */
  private async waitForPrefix(prefix: string, shared: boolean): Promise<() => void> {
    if (!shared) return () => {};
    const earlier = this.warming.get(prefix);
    if (earlier) {
      await Promise.race([earlier, new Promise((r) => setTimeout(r, PREFIX_WAIT_MS))]);
      return () => {};
    }
    let release = () => {};
    const ready = new Promise<void>((r) => {
      release = r;
    });
    this.warming.set(prefix, ready);
    return () => {
      release();
      if (this.warming.get(prefix) === ready) this.warming.delete(prefix);
    };
  }
}

/**
 * A connection that dropped mid-stream, as an LlmConnectionError that says when and why (the
 * low-level cause, which fetch's bare "terminated" hides). Null for any other error, and for
 * the author's own cancel.
 */
function dropped(err: unknown, model: string, startedAt: number, progress: StreamProgress): LlmConnectionError | null {
  if (!(err instanceof Error) || err.name === 'AbortError' || err instanceof Anthropic.APIUserAbortError) return null;
  const cause = err.cause instanceof Error ? `${err.cause.name}: ${err.cause.message}` : '';
  const text = `${err.message} ${cause}`;
  if (!(err instanceof Anthropic.APIConnectionError) && !/terminated|ECONNRESET|socket hang up|other side closed|UND_ERR/i.test(text)) return null;
  return new LlmConnectionError(`The connection to ${model} dropped with no finished reply (${describe(progress, startedAt)}; ${err.message}${cause ? `; ${cause}` : ''}).`);
}

/** What the stream had done, for an error message. */
function describe(progress: StreamProgress, startedAt: number): string {
  const seconds = Math.round((Date.now() - startedAt) / 1000);
  const quiet = Math.round((Date.now() - progress.lastAt) / 1000);
  return `after ${seconds} s: ${progress.events} stream events, the last ${quiet} s before; ${progress.thinkingChars.toLocaleString('en-US')} characters of thinking and ${progress.textChars.toLocaleString('en-US')} of answer`;
}

/** Silence after which a stream counts as stalled, and how often that is checked. */
export const STALL_MS = 4 * 60_000;
const STALL_CHECK_MS = 15_000;

interface StreamProgress {
  events: number;
  lastAt: number;
  outputTokens: number;
  thinkingChars: number;
  textChars: number;
}

/**
 * Models that think adaptively. Their thinking is hidden by default, so a long think sent
 * nothing readable down the stream for many minutes; every call that dropped on 2026-12-04/05
 * (15 to 47 minutes in) was one of these. Summarized display keeps data flowing while they
 * think, and shows how far they got.
 */
const THINKS = /^claude-(opus|sonnet|fable|mythos)-5/;
