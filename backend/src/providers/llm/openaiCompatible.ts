import OpenAI from 'openai';
import type { ProviderId } from '@skai/shared';
import { LlmConnectionError, LlmRefusalError, LlmTruncatedError, type LlmProvider, type LlmRequest, type LlmResponse, type LlmUsage, joinSystem } from './types';

interface Options {
  id: Extract<ProviderId, 'openai' | 'xai'>;
  apiKey: string;
  /** Unset means api.openai.com. Set it to reach any OpenAI-compatible host. */
  baseUrl?: string;
}

/**
 * Chat Completions adapter. Used for OpenAI itself, for xAI Grok, and for any
 * host that emulates the OpenAI API (Groq, DeepSeek, Together, vLLM...).
 */
/** True when the base URL is OpenAI itself, so the key is an OpenAI key. */
export function isOpenAiHost(baseUrl: string | undefined): boolean {
  return !baseUrl || baseUrl.includes('api.openai.com');
}

/** A reply gathered from its stream. */
interface Gathered {
  text: string;
  refusal: string;
  finish: string;
  model: string;
  usage: LlmUsage;
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id: Options['id'];
  /** Compatible hosts vary widely; this is a limit most current models accept. */
  readonly maxOutputTokens = 32_768;
  private readonly client: OpenAI;
  private readonly isOpenAiProper: boolean;

  constructor(opts: Options) {
    this.id = opts.id;
    this.client = new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseUrl });
    this.isOpenAiProper = isOpenAiHost(opts.baseUrl);
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
      { role: 'system', content: joinSystem(req.system) },
      ...req.messages.map((m): OpenAI.Chat.ChatCompletionMessageParam =>
        m.role === 'user' && m.images?.length
          ? { role: 'user', content: [...m.images.map((img) => ({ type: 'image_url' as const, image_url: { url: `data:${img.mime};base64,${img.base64}` } })), { type: 'text' as const, text: m.content }] }
          : { role: m.role, content: m.content },
      ),
    ];
    const base = {
      model: req.model,
      messages,
      // OpenAI's newer models take max_completion_tokens; most compatible hosts still take max_tokens.
      ...(this.isOpenAiProper ? { max_completion_tokens: req.maxTokens } : { max_tokens: req.maxTokens }),
      // See PROVIDER_CAPABILITIES: OpenAI's reasoning effort is sent to OpenAI only; Grok and other hosts ignore effort.
      ...(this.isOpenAiProper && req.effort ? { reasoning_effort: req.effort } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    };

    let reply: Gathered;
    if (!req.json) {
      reply = await this.gather(base, req.signal);
    } else {
      try {
        reply = await this.gather({ ...base, response_format: { type: 'json_schema', json_schema: { name: req.json.name, schema: req.json.schema, strict: true } } }, req.signal);
      } catch (err) {
        // Many compatible hosts support only plain JSON mode. The prompt already carries the schema.
        if (!(err instanceof OpenAI.BadRequestError)) throw err;
        reply = await this.gather({ ...base, response_format: { type: 'json_object' } }, req.signal);
      }
    }

    if (reply.refusal) throw new LlmRefusalError(`${req.model} declined: ${reply.refusal}`, reply.usage);
    if (reply.finish === 'length') {
      throw new LlmTruncatedError(`${req.model} hit the token limit (${req.maxTokens}) before finishing`, reply.usage, reply.text);
    }
    if (!reply.finish && !reply.text) throw new Error(`${req.model} returned no choices`);

    return { text: reply.text, model: reply.model || req.model, stopReason: reply.finish || 'unknown', usage: reply.usage };
  }

  /**
   * Ask for the reply as a stream and gather it. A reply asked for whole sends nothing, not even
   * its headers, until the model has finished, and a long chapter takes longer than the
   * connection waits: on 2026-12-06 all five Grok candidates of a Project N merge failed after 15
   * minutes "waiting for response headers", and the round waited on them. A stream sends data
   * from the start. A connection that fails anyway is an `LlmConnectionError`, which `runAgent`
   * retries once.
   */
  private async gather(params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming, signal?: AbortSignal): Promise<Gathered> {
    const out: Gathered = { text: '', refusal: '', finish: '', model: '', usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 } };
    try {
      const stream = await this.client.chat.completions.create({ ...params, stream: true, stream_options: { include_usage: true } }, { signal });
      for await (const chunk of stream) {
        if (chunk.model) out.model = chunk.model;
        const choice = chunk.choices[0];
        if (choice?.delta.content) out.text += choice.delta.content;
        if (choice?.delta.refusal) out.refusal += choice.delta.refusal;
        if (choice?.finish_reason) out.finish = choice.finish_reason;
        // The usage comes in the last chunk, which has no choices.
        if (chunk.usage) {
          out.usage = {
            inputTokens: chunk.usage.prompt_tokens,
            outputTokens: chunk.usage.completion_tokens,
            cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          };
        }
      }
    } catch (err) {
      if (err instanceof OpenAI.APIConnectionError && !signal?.aborted) {
        throw new LlmConnectionError(`The connection to ${params.model} failed after ${out.text.length.toLocaleString('en-US')} characters of its reply: ${err.message}`, { cause: err });
      }
      throw err;
    }
    return out;
  }
}
