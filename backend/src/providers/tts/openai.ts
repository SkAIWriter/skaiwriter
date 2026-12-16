import OpenAI from 'openai';
import type { PronunciationHint, TtsProvider, TtsVoice } from './types';

/** OpenAI's speech endpoint accepts up to 4,096 characters per request. */
const MAX_CHARS = 4000;
/** OpenAI's built-in voices. There is no endpoint that lists them. */
const VOICES = ['alloy', 'ash', 'ballad', 'cedar', 'coral', 'echo', 'fable', 'marin', 'nova', 'onyx', 'sage', 'shimmer', 'verse'];
const NARRATION = 'Read this as an audiobook narrator: natural, warm and unhurried. Pause at paragraph breaks.';

/** The narrator's instructions, with the author's pronunciation notes. */
export function narration(hints: PronunciationHint[]): string {
  if (!hints.length) return NARRATION;
  const lines = hints.map((h) => `- ${h.note}${h.term && h.sayAs ? ` ("${h.term}" is said "${h.sayAs}".)` : ''}`);
  return `${NARRATION}\n\nPronounce these as the author asks, every time they occur:\n${lines.join('\n')}`;
}

/** OpenAI text-to-speech (audio.speech). Uses the same key as the OpenAI model provider. */
export class OpenAiTtsProvider implements TtsProvider {
  readonly id = 'openai' as const;
  readonly label = 'OpenAI';
  readonly maxChars = MAX_CHARS;
  /** gpt-4o-mini-tts follows spoken instructions, so general rules apply too; tts-1 takes none. */
  readonly pronunciation: 'notes' | 'none';
  private readonly client: OpenAI;

  constructor(
    apiKey: string,
    readonly voice: string,
    readonly model: string,
  ) {
    this.client = new OpenAI({ apiKey });
    this.pronunciation = this.takesInstructions ? 'notes' : 'none';
  }

  /** The original tts-1 models take no instructions. */
  private get takesInstructions(): boolean {
    return !this.model.startsWith('tts-1');
  }

  async listVoices(): Promise<TtsVoice[]> {
    const names = VOICES.includes(this.voice) ? VOICES : [this.voice, ...VOICES];
    return names.map((v) => ({ id: v, name: v[0]?.toUpperCase() + v.slice(1) }));
  }

  async synthesize(text: string, voice: string, hints: PronunciationHint[]): Promise<Uint8Array> {
    const res = await this.client.audio.speech.create({
      model: this.model,
      voice,
      input: text,
      response_format: 'mp3',
      ...(this.takesInstructions ? { instructions: narration(hints) } : {}),
    });
    return new Uint8Array(await res.arrayBuffer());
  }
}
