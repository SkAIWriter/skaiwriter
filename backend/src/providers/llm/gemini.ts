import { createHash } from 'node:crypto';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type { Effort } from '@skai/shared';
import { createLogger } from '../../logger';
import { httpStatusOf, LlmRefusalError, LlmTruncatedError, type LlmProvider, type LlmRequest, type LlmResponse, joinSystem } from './types';

const log = createLogger('Gemini');

/** Effort as Gemini's thinking level (PROVIDER_CAPABILITIES says the same to the author). */
const THINKING: Record<Effort, ThinkingLevel> = {
  low: ThinkingLevel.LOW,
  medium: ThinkingLevel.MEDIUM,
  high: ThinkingLevel.HIGH,
  xhigh: ThinkingLevel.HIGH,
  max: ThinkingLevel.HIGH,
};

/**
 * Shared system text shorter than this is sent as it is. Gemini refuses to cache a small prompt,
 * and a short one costs little to send. About 5,000 tokens.
 */
export const MIN_CACHED_CHARS = 20_000;
/** How long a cache lives. Storage is billed by the hour, so it is kept short and renewed while it is in use. */
const CACHE_TTL_S = 600;

interface CacheEntry {
  /** The cache's resource name, or null when Gemini would not make one. */
  name: Promise<string | null>;
  expires: number;
}

/**
 * Gemini adapter.
 *
 * **The shared part of the system prompt goes in an explicit cache.** Gemini's automatic caching
 * gives us nothing: a probe on 2026-12-06 sent the same 42K-token prefix to gemini-4-hydrogen six
 * times in a row and read zero cached tokens each time, and a Project N merge paid full price for
 * 2.85M tokens of the same material across 18 Audience checks. So every system segment but the
 * last (the conventions and the shared material; the last is the agent's own role) is stored once
 * as a cache's system instruction, and calls that share it name the cache.
 *
 * A request that names a cache may not carry a system instruction of its own, so the agent's role
 * then goes at the top of its first message. Calls made at the same moment share one cache: the
 * first creates it and the others wait for it. If Gemini will not make a cache, the call is sent
 * whole, as before, and that prefix is not tried again until the entry lapses.
 *
 * **Not every model can.** Asked on 2026-12-06, the service refused a cache for every Gemini 4
 * model (404 with no message; `models.get` lists no `createCachedContent` among their actions),
 * and offered caches only for the 2.5 and 3.x Flash models and 2.5 Pro. A model that answers 404
 * is not asked again while the server runs (`cannotCache`), so it costs one refused request.
 *
 * Not counted in the trace: creating a cache and storing it (billed by token-hour).
 */
export class GeminiProvider implements LlmProvider {
  readonly id = 'gemini' as const;
  readonly maxOutputTokens = 65_536;
  private readonly client: GoogleGenAI;
  private readonly caches = new Map<string, CacheEntry>();
  /** Models the service would not make a cache for at all. */
  private readonly cannotCache = new Set<string>();

  constructor(apiKey: string) {
    this.client = new GoogleGenAI({ apiKey });
  }

  /** The cache holding `shared` for `model`, made now if there is none; null when it can't be cached. */
  private cacheFor(key: string, model: string, shared: string): Promise<string | null> {
    const now = Date.now();
    for (const [k, e] of this.caches) if (e.expires <= now) this.caches.delete(k);
    const have = this.caches.get(key);
    if (have) {
      // Still in use past half its life: keep it alive, so a long merge makes it once.
      if (have.expires - now < (CACHE_TTL_S * 1000) / 2) {
        have.expires = now + CACHE_TTL_S * 1000;
        void have.name
          .then((name) => (name ? this.client.caches.update({ name, config: { ttl: `${CACHE_TTL_S}s` } }) : null))
          .catch((err: unknown) => {
            log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Could not renew a Gemini cache; the next call makes a new one');
            this.caches.delete(key);
          });
      }
      return have.name;
    }
    const entry: CacheEntry = {
      expires: now + CACHE_TTL_S * 1000,
      name: this.client.caches
        .create({ model, config: { systemInstruction: shared, ttl: `${CACHE_TTL_S}s` } })
        .then((c) => c.name ?? null)
        .catch((err: unknown) => {
          const unsupported = httpStatusOf(err) === 404;
          if (unsupported) this.cannotCache.add(model);
          log.warn(
            { model, chars: shared.length, err: err instanceof Error ? err.message : String(err) },
            unsupported ? 'This Gemini model has no prompt caching; its calls are sent whole' : 'Gemini would not cache the shared prompt; sending it whole',
          );
          return null;
        }),
    };
    this.caches.set(key, entry);
    return entry.name;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const segments = req.system.filter(Boolean);
    const shared = joinSystem(segments.slice(0, -1));
    const own = segments.at(-1) ?? '';
    const key = createHash('sha256').update(`${req.model}\n${shared}`).digest('hex');
    const cacheable = segments.length > 1 && shared.length >= MIN_CACHED_CHARS && !this.cannotCache.has(req.model);
    const cache = cacheable ? await this.cacheFor(key, req.model, shared) : null;

    const generate = (cached: string | null) =>
      this.client.models.generateContent({
        model: req.model,
        contents: req.messages.map((m, i) => ({
          role: m.role === 'assistant' ? 'model' : 'user',
          // With a cache, the agent's own role can't be a system instruction, so it heads the first message.
          parts: [...(m.images ?? []).map((img) => ({ inlineData: { mimeType: img.mime, data: img.base64 } })), { text: cached && i === 0 ? `${own}\n\n${m.content}` : m.content }],
        })),
        config: {
          ...(cached ? { cachedContent: cached } : { systemInstruction: joinSystem(req.system) }),
          ...(req.signal ? { abortSignal: req.signal } : {}),
          maxOutputTokens: req.maxTokens,
          ...(req.effort ? { thinkingConfig: { thinkingLevel: THINKING[req.effort] } } : {}),
          ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
          ...(req.json ? { responseMimeType: 'application/json', responseJsonSchema: req.json.schema } : {}),
        },
      });

    const response = await generate(cache).catch((err: unknown) => {
      // The cache lapsed or was removed between making it and using it: send the call whole, once.
      const status = httpStatusOf(err);
      if (!cache || req.signal?.aborted || (status !== 403 && status !== 404)) throw err;
      log.warn({ model: req.model, status }, 'A Gemini cache was gone when used; sending the call whole');
      this.caches.delete(key);
      return generate(null);
    });

    const finish = response.candidates?.[0]?.finishReason;
    const meta = response.usageMetadata;
    const usage = {
      inputTokens: meta?.promptTokenCount ?? 0,
      outputTokens: (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0),
      cacheReadTokens: meta?.cachedContentTokenCount ?? 0,
    };
    if (response.promptFeedback?.blockReason || finish === 'SAFETY' || finish === 'PROHIBITED_CONTENT') {
      throw new LlmRefusalError(`${req.model} declined the request (${response.promptFeedback?.blockReason ?? finish})`, usage);
    }
    if (finish === 'MAX_TOKENS') {
      throw new LlmTruncatedError(`${req.model} hit maxOutputTokens (${req.maxTokens}) before finishing`, usage, response.text ?? '');
    }

    return {
      text: response.text ?? '',
      model: response.modelVersion ?? req.model,
      stopReason: finish ?? 'unknown',
      usage,
    };
  }
}
