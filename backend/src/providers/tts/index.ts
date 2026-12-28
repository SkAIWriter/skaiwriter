import { env } from '../../env';
import { ElevenLabsProvider } from './elevenlabs';
import { NARRATOR_VOICES, OpenAiNarrator } from './openai';
import { isOpenAiHost } from '../llm/openaiCompatible';
import type { TtsProvider } from './types';

/** A widely available ElevenLabs premade voice; set ELEVENLABS_VOICE_ID to change it. */
const ELEVENLABS_VOICE = '21m00Tcm4TlvDq8ikWAM';
const ELEVENLABS_MODEL = 'eleven_multilingual_v2';
const OPENAI_TTS_VOICE = 'marin';
/** OpenAI ends its speech models on 2027-01-06 and names this one to replace them. */
const OPENAI_TTS_MODEL = 'gpt-realtime-2.1-mini';

/** A setting saved for the old speech models names one that no longer works; the default takes over. */
function narratorModel(chosen: string | undefined): string {
  return chosen?.includes('realtime') ? chosen : OPENAI_TTS_MODEL;
}

/**
 * ElevenLabs when it has a key; otherwise OpenAI's voices, if the OpenAI key is a
 * real OpenAI key (a base URL pointing at another host means the key is that host's).
 */
export function ttsProvider(): TtsProvider | null {
  const e = env();
  if (e.ELEVENLABS_API_KEY) {
    return new ElevenLabsProvider(e.ELEVENLABS_API_KEY, e.ELEVENLABS_VOICE_ID ?? ELEVENLABS_VOICE, e.ELEVENLABS_MODEL ?? ELEVENLABS_MODEL);
  }
  if (e.OPENAI_API_KEY && isOpenAiHost(e.OPENAI_BASE_URL)) {
    const voice = e.OPENAI_TTS_VOICE && NARRATOR_VOICES.includes(e.OPENAI_TTS_VOICE) ? e.OPENAI_TTS_VOICE : OPENAI_TTS_VOICE;
    return new OpenAiNarrator(e.OPENAI_API_KEY, voice, narratorModel(e.OPENAI_TTS_MODEL));
  }
  return null;
}

export type { NarrationGuide, PronunciationHint, SpokenAudio, TtsProvider, TtsVoice } from './types';
