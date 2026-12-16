import { randomBytes } from 'node:crypto';
import { createLogger } from '../logger';
import type { CostSummary, ModelCost, ProjectMeta } from '@skai/shared';
import { imageUsd, loadPrices, priceFor, realtimeUsd, transcriptionUsd, usdFor, type ImageTokens, type Price, type RealtimeTokens } from './prices';

const log = createLogger('Tracer');

/** Where spans go. The tracer knows nothing about projects; a project store is one sink. */
export interface TraceSink {
  appendSpan(json: string): Promise<void>;
  /** Every span written so far, one JSON object per line. */
  readSpans(): Promise<string>;
}

/**
 * One OpenTelemetry span, in OTLP/JSON shape, using the GenAI semantic
 * conventions. Written one per line to trace/spans.jsonl.
 */
export interface OtlpSpan {
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind: 3;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes: { key: string; value: { stringValue: string } | { intValue: string } }[];
  status: { code: 1 | 2; message?: string };
}

export function newTraceId(): string {
  return randomBytes(16).toString('hex');
}

function nanos(ms: number): string {
  return (BigInt(ms) * 1_000_000n).toString();
}

export interface LlmCallRecord {
  traceId: string;
  agent: string;
  purpose: string;
  provider: string;
  requestModel: string;
  responseModel: string;
  startMs: number;
  endMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
  error?: string;
}

/** Every external call becomes one span through here, so the span format lives in one place. */
async function recordSpan(
  sink: TraceSink,
  span: { traceId?: string; name: string; startMs: number; endMs: number; attributes: Record<string, string | number>; error?: string },
): Promise<void> {
  const otlp: OtlpSpan = {
    traceId: span.traceId ?? newTraceId(),
    spanId: randomBytes(8).toString('hex'),
    name: span.name,
    kind: 3,
    startTimeUnixNano: nanos(span.startMs),
    endTimeUnixNano: nanos(span.endMs),
    attributes: Object.entries(span.attributes).map(([key, v]) =>
      typeof v === 'number' ? { key, value: { intValue: String(v) } } : { key, value: { stringValue: v } },
    ),
    status: span.error ? { code: 2, message: span.error } : { code: 1 },
  };
  await sink.appendSpan(JSON.stringify(otlp));
}

export async function recordLlmCall(sink: TraceSink, call: LlmCallRecord): Promise<void> {
  await recordSpan(sink, {
    traceId: call.traceId,
    name: `chat ${call.requestModel}`,
    startMs: call.startMs,
    endMs: call.endMs,
    error: call.error,
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.system': call.provider,
      'gen_ai.request.model': call.requestModel,
      'gen_ai.response.model': call.responseModel,
      'gen_ai.usage.input_tokens': call.inputTokens,
      'gen_ai.usage.output_tokens': call.outputTokens,
      'gen_ai.usage.cache_read_input_tokens': call.cacheReadTokens,
      'gen_ai.usage.cache_creation_input_tokens': call.cacheWriteTokens ?? 0,
      'skai.agent': call.agent,
      'skai.purpose': call.purpose,
    },
  });
}

export async function recordWebSearch(
  sink: TraceSink,
  call: { traceId: string; provider: string; query: string; results: number; startMs: number; endMs: number; error?: string },
): Promise<void> {
  await recordSpan(sink, {
    traceId: call.traceId,
    name: `web_search ${call.provider}`,
    startMs: call.startMs,
    endMs: call.endMs,
    error: call.error,
    attributes: { 'skai.operation': 'web_search', 'skai.search.provider': call.provider, 'skai.search.query': call.query, 'skai.search.results': call.results },
  });
}

export async function recordSpeech(
  sink: TraceSink,
  call: { provider: string; model: string; voice: string; characters: number; startMs: number; endMs: number },
): Promise<void> {
  await recordSpan(sink, {
    name: `tts ${call.model}`,
    startMs: call.startMs,
    endMs: call.endMs,
    attributes: { 'skai.operation': 'tts', 'skai.tts.provider': call.provider, 'skai.tts.model': call.model, 'skai.tts.voice': call.voice, 'skai.tts.characters': call.characters },
  });
}

/** One response of a realtime speech model, text and audio tokens apart. */
export async function recordRealtime(
  sink: TraceSink,
  call: { traceId: string; provider: string; model: string; purpose: string; tokens: RealtimeTokens; startMs: number; endMs: number; error?: string },
): Promise<void> {
  const t = call.tokens;
  await recordSpan(sink, {
    traceId: call.traceId,
    name: `realtime ${call.model}`,
    startMs: call.startMs,
    endMs: call.endMs,
    error: call.error,
    attributes: {
      'skai.operation': 'realtime',
      'gen_ai.system': call.provider,
      'gen_ai.request.model': call.model,
      'gen_ai.usage.input_tokens': t.textIn + t.audioIn,
      'gen_ai.usage.output_tokens': t.textOut + t.audioOut,
      'skai.realtime.text_in': t.textIn,
      'skai.realtime.audio_in': t.audioIn,
      'skai.realtime.cached_text_in': t.cachedTextIn,
      'skai.realtime.cached_audio_in': t.cachedAudioIn,
      'skai.realtime.text_out': t.textOut,
      'skai.realtime.audio_out': t.audioOut,
      'skai.purpose': call.purpose,
    },
  });
}

/** Transcribing one thing the author said. */
export async function recordTranscription(
  sink: TraceSink,
  call: { traceId: string; provider: string; model: string; seconds: number; inputTokens: number; outputTokens: number; startMs: number; endMs: number },
): Promise<void> {
  await recordSpan(sink, {
    traceId: call.traceId,
    name: `transcribe ${call.model}`,
    startMs: call.startMs,
    endMs: call.endMs,
    attributes: {
      'skai.operation': 'transcription',
      'gen_ai.system': call.provider,
      'gen_ai.request.model': call.model,
      'gen_ai.usage.input_tokens': call.inputTokens,
      'gen_ai.usage.output_tokens': call.outputTokens,
      'skai.transcription.seconds': call.seconds,
    },
  });
}

/** One generated picture. */
export async function recordImage(
  sink: TraceSink,
  call: { provider: string; model: string; tokens: ImageTokens; references: number; startMs: number; endMs: number; error?: string },
): Promise<void> {
  const t = call.tokens;
  await recordSpan(sink, {
    name: `image ${call.model}`,
    startMs: call.startMs,
    endMs: call.endMs,
    error: call.error,
    attributes: {
      'skai.operation': 'image',
      'gen_ai.system': call.provider,
      'gen_ai.request.model': call.model,
      'gen_ai.usage.input_tokens': t.textIn + t.imageIn,
      'gen_ai.usage.output_tokens': t.textOut + t.imageOut,
      'skai.image.text_in': t.textIn,
      'skai.image.image_in': t.imageIn,
      'skai.image.text_out': t.textOut,
      'skai.image.image_out': t.imageOut,
      'skai.image.references': call.references,
    },
  });
}

function attr(span: OtlpSpan, key: string): string | undefined {
  const a = span.attributes.find((x) => x.key === key);
  if (!a) return undefined;
  return 'stringValue' in a.value ? a.value.stringValue : a.value.intValue;
}

/** A model call from the trace, in plain fields. */
export interface ModelCallRecord {
  agent: string;
  purpose: string;
  /** "provider/model", as the provider answered. */
  model: string;
  endMs: number;
}

/** Every model call in the trace (not searches or speech). */
export async function readModelCalls(sink: TraceSink): Promise<ModelCallRecord[]> {
  const out: ModelCallRecord[] = [];
  for (const span of spansOf(await sink.readSpans())) {
    if (attr(span, 'skai.operation')) continue;
    out.push({
      agent: attr(span, 'skai.agent') ?? '',
      purpose: attr(span, 'skai.purpose') ?? '',
      model: `${attr(span, 'gen_ai.system') ?? 'unknown'}/${attr(span, 'gen_ai.response.model') ?? attr(span, 'gen_ai.request.model') ?? 'unknown'}`,
      endMs: Number(BigInt(span.endTimeUnixNano) / 1_000_000n),
    });
  }
  return out;
}

export function realtimeTokens(span: OtlpSpan): RealtimeTokens {
  const n = (k: string) => Number(attr(span, `skai.realtime.${k}`) ?? 0);
  return { textIn: n('text_in'), audioIn: n('audio_in'), cachedTextIn: n('cached_text_in'), cachedAudioIn: n('cached_audio_in'), textOut: n('text_out'), audioOut: n('audio_out') };
}

/** What one span cost: the price-table key, its tokens (or characters), and dollars, or null when unpriced. */
interface SpanCost {
  key: string;
  input: number;
  output: number;
  usd: number | null;
}

function spanCost(span: OtlpSpan, prices: Map<string, Price>): SpanCost {
  const operation = attr(span, 'skai.operation') ?? 'chat';
  if (operation === 'web_search') {
    const key = `${attr(span, 'skai.search.provider') ?? 'search'}/search`;
    const price = prices.get(key);
    return { key, input: 0, output: 0, usd: price?.perCall !== undefined ? price.perCall : null };
  }
  if (operation === 'tts') {
    const provider = attr(span, 'skai.tts.provider') ?? 'tts';
    const model = attr(span, 'skai.tts.model') ?? 'unknown';
    const chars = Number(attr(span, 'skai.tts.characters') ?? 0);
    const price = priceFor(prices, provider, model);
    return { key: `${provider}/${model}`, input: chars, output: 0, usd: price?.perThousandChars !== undefined ? (chars / 1000) * price.perThousandChars : null };
  }
  if (operation === 'image') {
    const provider = attr(span, 'gen_ai.system') ?? 'unknown';
    const model = attr(span, 'gen_ai.request.model') ?? 'unknown';
    const n = (k: string) => Number(attr(span, `skai.image.${k}`) ?? 0);
    const price = priceFor(prices, provider, model);
    // A failed attempt is traced too; the vendor bills nothing for a refused picture.
    const usd = span.status.code === 2 ? 0 : price ? imageUsd(price, { textIn: n('text_in'), imageIn: n('image_in'), textOut: n('text_out'), imageOut: n('image_out') }) : null;
    return { key: `${provider}/${model}`, input: n('text_in') + n('image_in'), output: n('text_out') + n('image_out'), usd };
  }
  if (operation === 'realtime' || operation === 'transcription') {
    const provider = attr(span, 'gen_ai.system') ?? 'unknown';
    const model = attr(span, 'gen_ai.request.model') ?? 'unknown';
    const n = (k: string) => Number(attr(span, k) ?? 0);
    const input = n('gen_ai.usage.input_tokens');
    const output = n('gen_ai.usage.output_tokens');
    const price = priceFor(prices, provider, model);
    const usd = !price
      ? null
      : operation === 'realtime'
        ? realtimeUsd(price, realtimeTokens(span))
        : transcriptionUsd(price, { seconds: n('skai.transcription.seconds'), inputTokens: input, outputTokens: output });
    return { key: `${provider}/${model}`, input, output, usd };
  }
  const provider = attr(span, 'gen_ai.system') ?? 'unknown';
  const model = attr(span, 'gen_ai.response.model') ?? attr(span, 'gen_ai.request.model') ?? 'unknown';
  const input = Number(attr(span, 'gen_ai.usage.input_tokens') ?? 0);
  const output = Number(attr(span, 'gen_ai.usage.output_tokens') ?? 0);
  const cached = Number(attr(span, 'gen_ai.usage.cache_read_input_tokens') ?? 0);
  const written = Number(attr(span, 'gen_ai.usage.cache_creation_input_tokens') ?? 0);
  const price = priceFor(prices, provider, model);
  return { key: `${provider}/${model}`, input, output, usd: price ? usdFor(price, input, output, cached, written) : null };
}

/** The shape every reader relies on; a line without it is not a span. */
function isSpan(v: unknown): v is OtlpSpan {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  return typeof o.traceId === 'string' && typeof o.endTimeUnixNano === 'string' && /^\d+$/.test(o.endTimeUnixNano) && Array.isArray(o.attributes) && typeof o.status === 'object' && o.status !== null;
}

/**
 * Every span in the trace. A line that isn't one (a write cut off by a crash, or a hand edit)
 * is skipped and logged: one bad line used to make every cost computation throw, and with it
 * every model call, since each checks the spend cap (review fault 4, 2026-12-05).
 */
function spansOf(raw: string): OtlpSpan[] {
  const spans: OtlpSpan[] = [];
  let bad = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      parsed = null;
    }
    if (isSpan(parsed)) spans.push(parsed);
    else bad += 1;
  }
  if (bad) log.warn({ bad }, 'Skipped trace lines that are not spans; their calls are missing from the cost');
  return spans;
}

/** One external call in a trace, priced: who made it, for what, with which model, and what it cost. */
export interface TracedCall {
  /** The agent, or the kind of call (web search, speech, picture). */
  who: string;
  purpose: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  usd: number | null;
}

/** Every call in the given traces, priced, in the order they ended. */
export async function tracedCalls(sink: TraceSink, traceIds: ReadonlySet<string>): Promise<TracedCall[]> {
  const prices = loadPrices();
  return spansOf(await sink.readSpans())
    .filter((span) => traceIds.has(span.traceId))
    .map((span) => {
      const c = spanCost(span, prices);
      return { who: attr(span, 'skai.agent') ?? attr(span, 'skai.operation') ?? 'call', purpose: attr(span, 'skai.purpose') ?? '', model: c.key, inputTokens: c.input, outputTokens: c.output, usd: c.usd };
    });
}

/** The running cost, computed from token counts in the trace and the price table (spec §11). */
export async function costSummary(sink: TraceSink, meta: ProjectMeta): Promise<CostSummary> {
  const prices = loadPrices();
  const byModel: Record<string, ModelCost> = {};
  let totalUsd = 0;
  for (const span of spansOf(await sink.readSpans())) {
    const { key, input, output, usd } = spanCost(span, prices);
    const entry = (byModel[key] ??= { calls: 0, inputTokens: 0, outputTokens: 0, usd: 0, unpriced: false });
    entry.calls += 1;
    entry.inputTokens += input;
    entry.outputTokens += output;
    if (usd === null) {
      entry.unpriced = true;
    } else {
      entry.usd += usd;
      totalUsd += usd;
    }
  }
  return {
    totalUsd,
    byModel,
    alertUsd: meta.budget.alertUsd,
    capUsd: meta.budget.capUsd,
    overAlert: totalUsd >= meta.budget.alertUsd,
    overCap: totalUsd >= meta.budget.capUsd,
  };
}
