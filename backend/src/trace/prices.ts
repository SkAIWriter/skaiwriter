import { readFileSync, existsSync } from 'node:fs';
import { z } from 'zod';
import { PRICES_PATH } from '../env';

/** Model prices are per million tokens; search per call; speech per thousand characters. */
const PriceSchema = z.object({
  input: z.number().nonnegative().default(0),
  output: z.number().nonnegative().default(0),
  cacheRead: z.number().nonnegative().optional(),
  /** Writing a prompt to the cache; Anthropic charges 1.25× input for the 5-minute cache. */
  cacheWrite: z.number().nonnegative().optional(),
  perCall: z.number().nonnegative().optional(),
  perThousandChars: z.number().nonnegative().optional(),
  /** Realtime models price audio tokens apart from text; input/output/cacheRead are their text prices. */
  audioInput: z.number().nonnegative().optional(),
  audioOutput: z.number().nonnegative().optional(),
  audioCacheRead: z.number().nonnegative().optional(),
  /** Transcription billed by audio duration. */
  perMinute: z.number().nonnegative().optional(),
  /** Image models: reference pictures in, and the picture out, per million tokens (input/output are text). */
  imageInput: z.number().nonnegative().optional(),
  imageOutput: z.number().nonnegative().optional(),
  /** About what one picture costs, for the estimate shown before generating; the trace prices tokens. */
  perImage: z.number().nonnegative().optional(),
  /** The same for a picture at the model's largest size (`large`, a whole cover at print size). */
  perLargeImage: z.number().nonnegative().optional(),
});
export type Price = z.infer<typeof PriceSchema>;

/** Read on every call so edits to config/prices.json apply at once. */
export function loadPrices(): Map<string, Price> {
  const prices = new Map<string, Price>();
  if (!existsSync(PRICES_PATH)) return prices;
  const raw: unknown = JSON.parse(readFileSync(PRICES_PATH, 'utf8'));
  if (typeof raw !== 'object' || raw === null) return prices;
  for (const [key, value] of Object.entries(raw)) {
    const parsed = PriceSchema.safeParse(value);
    if (parsed.success) prices.set(key, parsed.data);
  }
  return prices;
}

export function priceFor(prices: Map<string, Price>, provider: string, model: string): Price | undefined {
  const exact = prices.get(`${provider}/${model}`);
  if (exact) return exact;
  // Responses often name a dated snapshot of the requested model; match the longest priced prefix.
  let best: Price | undefined;
  let bestLen = 0;
  for (const [key, price] of prices) {
    const [p, m] = key.split('/', 2);
    if (p === provider && m && model.startsWith(m) && m.length > bestLen) {
      best = price;
      bestLen = m.length;
    }
  }
  return best;
}

/** inputTokens is the whole prompt; the cached parts of it are priced at their own rates. */
export function usdFor(price: Price, inputTokens: number, outputTokens: number, cacheReadTokens: number, cacheWriteTokens = 0): number {
  const uncached = Math.max(0, inputTokens - cacheReadTokens - cacheWriteTokens);
  return (
    (uncached * price.input +
      cacheReadTokens * (price.cacheRead ?? price.input) +
      cacheWriteTokens * (price.cacheWrite ?? price.input) +
      outputTokens * price.output) /
    1_000_000
  );
}

/** Token counts of one realtime response (text and audio priced apart). */
export interface RealtimeTokens {
  textIn: number;
  audioIn: number;
  cachedTextIn: number;
  cachedAudioIn: number;
  textOut: number;
  audioOut: number;
}

/** A realtime response's cost, or null when the price table has no audio prices for the model. */
export function realtimeUsd(price: Price, t: RealtimeTokens): number | null {
  if (price.audioInput === undefined || price.audioOutput === undefined) return null;
  const cachedText = price.cacheRead ?? price.input;
  const cachedAudio = price.audioCacheRead ?? price.cacheRead ?? price.audioInput;
  return (
    (Math.max(0, t.textIn - t.cachedTextIn) * price.input +
      t.cachedTextIn * cachedText +
      Math.max(0, t.audioIn - t.cachedAudioIn) * price.audioInput +
      t.cachedAudioIn * cachedAudio +
      t.textOut * price.output +
      t.audioOut * price.audioOutput) /
    1_000_000
  );
}

/** A transcription's cost: by duration when the model is priced per minute, else by tokens. */
export function transcriptionUsd(price: Price, u: { seconds: number; inputTokens: number; outputTokens: number }): number | null {
  if (price.perMinute !== undefined && u.seconds) return (u.seconds / 60) * price.perMinute;
  if (u.inputTokens || u.outputTokens) return (u.inputTokens * (price.audioInput ?? price.input) + u.outputTokens * price.output) / 1_000_000;
  return price.perMinute !== undefined ? 0 : null;
}

/** Token counts of one generated picture. */
export interface ImageTokens {
  textIn: number;
  imageIn: number;
  textOut: number;
  imageOut: number;
}

/** A picture's cost from its tokens, or the per-picture estimate when the vendor reported none; null when unpriced. */
export function imageUsd(price: Price, t: ImageTokens): number | null {
  if (price.imageOutput === undefined) return price.perImage ?? null;
  if (!t.textIn && !t.imageIn && !t.textOut && !t.imageOut) return price.perImage ?? null;
  return (t.textIn * price.input + t.imageIn * (price.imageInput ?? price.input) + t.textOut * price.output + t.imageOut * price.imageOutput) / 1_000_000;
}
