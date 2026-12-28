import { env } from '../../env';
import { isOpenAiHost } from '../llm/openaiCompatible';
import { OPENAI_TRANSCRIBE_MODEL } from '../transcribe';
import { OpenAiRealtimeProvider } from './openai';
import type { RealtimeProvider } from './types';

/** gpt-realtime-2.1 was OpenAI's recommended realtime model on 2026-12-01 (gpt-realtime is deprecated). */
const OPENAI_REALTIME_MODEL = 'gpt-realtime-2.1';
const OPENAI_REALTIME_VOICE = 'marin';

/**
 * Anthropic has no realtime speech model in its API (checked 2026-12-01), so this is
 * OpenAI's, when the OpenAI key is a real OpenAI key (spec §10.1).
 */
export function realtimeProvider(): RealtimeProvider | null {
  const e = env();
  if (e.OPENAI_API_KEY && isOpenAiHost(e.OPENAI_BASE_URL)) {
    return new OpenAiRealtimeProvider(
      e.OPENAI_API_KEY,
      e.OPENAI_REALTIME_MODEL ?? OPENAI_REALTIME_MODEL,
      e.OPENAI_TRANSCRIBE_MODEL ?? OPENAI_TRANSCRIBE_MODEL,
      e.OPENAI_REALTIME_VOICE ?? OPENAI_REALTIME_VOICE,
    );
  }
  return null;
}

export type { RealtimeCall, RealtimeControl, RealtimeEvent, RealtimeProvider, RealtimeSessionConfig, RealtimeTool, RealtimeUsage, TranscriptionUsage } from './types';
