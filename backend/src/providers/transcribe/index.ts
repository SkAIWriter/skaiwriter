import { env } from '../../env';
import { isOpenAiHost } from '../llm/openaiCompatible';
import { transcriptionUsage } from '../realtime/openai';
import type { TranscriptionUsage } from '../realtime/types';

/** Turns speech back into words, so what a voice said can be compared with what it was given. */
export interface Transcriber {
  readonly id: string;
  readonly model: string;
  transcribe(mp3: Uint8Array): Promise<{ text: string; usage: TranscriptionUsage }>;
}

export const OPENAI_TRANSCRIBE_MODEL = 'gpt-transcribe';
const TIMEOUT_MS = 120_000;

class OpenAiTranscriber implements Transcriber {
  readonly id = 'openai';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
  ) {}

  /** The text it should hear is never sent along: a hint could make it write words the voice skipped. */
  async transcribe(mp3: Uint8Array): Promise<{ text: string; usage: TranscriptionUsage }> {
    const form = new FormData();
    form.append('model', this.model);
    form.append('file', new Blob([new Uint8Array(mp3)], { type: 'audio/mpeg' }), 'speech.mp3');
    const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`OpenAI could not transcribe the speech (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { text?: unknown; usage?: unknown };
    return { text: typeof body.text === 'string' ? body.text : '', usage: transcriptionUsage(body.usage) };
  }
}

/** Null without a real OpenAI key; read-aloud then can't be checked. */
export function transcriber(): Transcriber | null {
  const e = env();
  return e.OPENAI_API_KEY && isOpenAiHost(e.OPENAI_BASE_URL) ? new OpenAiTranscriber(e.OPENAI_API_KEY, e.OPENAI_TRANSCRIBE_MODEL ?? OPENAI_TRANSCRIBE_MODEL) : null;
}
