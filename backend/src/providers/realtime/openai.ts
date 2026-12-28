import { createLogger } from '../../logger';
import type { RealtimeCall, RealtimeControl, RealtimeEvent, RealtimeProvider, RealtimeSessionConfig, RealtimeUsage, TranscriptionUsage } from './types';

export const REALTIME_API = 'https://api.openai.com/v1/realtime';
const log = createLogger('OpenAiRealtime');

type Json = Record<string, unknown>;

/** Node's built-in WebSocket (undici) takes request headers as a second argument; the DOM typing doesn't say so. */
export const NodeWebSocket = WebSocket as unknown as new (url: string, init: { headers: Record<string, string> }) => WebSocket;

function obj(v: unknown): Json {
  return typeof v === 'object' && v !== null ? (v as Json) : {};
}
function num(v: unknown): number {
  return typeof v === 'number' ? v : 0;
}
function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

export function usageOf(raw: unknown): RealtimeUsage {
  const u = obj(raw);
  const inD = obj(u.input_token_details);
  const cached = obj(inD.cached_tokens_details);
  const outD = obj(u.output_token_details);
  return {
    textIn: num(inD.text_tokens),
    audioIn: num(inD.audio_tokens),
    cachedTextIn: num(cached.text_tokens),
    cachedAudioIn: num(cached.audio_tokens),
    textOut: num(outD.text_tokens),
    audioOut: num(outD.audio_tokens),
  };
}

export function transcriptionUsage(raw: unknown): TranscriptionUsage {
  const u = obj(raw);
  // Duration-billed models report seconds; token-billed ones report tokens.
  return { seconds: u.type === 'duration' ? num(u.seconds) : 0, inputTokens: num(u.input_tokens), outputTokens: num(u.output_tokens) };
}

/** OpenAI's event names, translated to the neutral events. Unknown events are ignored. */
export function translate(e: Json): RealtimeEvent | null {
  switch (e.type) {
    case 'input_audio_buffer.speech_started':
      return { type: 'speech-started' };
    case 'input_audio_buffer.committed':
      return { type: 'user-turn', itemId: str(e.item_id) };
    case 'conversation.item.input_audio_transcription.completed':
      return { type: 'user-transcript', itemId: str(e.item_id), text: str(e.transcript), usage: transcriptionUsage(e.usage) };
    case 'response.output_audio_transcript.done':
    case 'response.audio_transcript.done':
      return { type: 'assistant-transcript', text: str(e.transcript) };
    case 'response.function_call_arguments.done':
      return { type: 'tool-call', callId: str(e.call_id), name: str(e.name), args: str(e.arguments) };
    case 'response.done': {
      const r = obj(e.response);
      const failed = r.status === 'failed' ? str(obj(obj(r.status_details).error).message) || 'the response failed' : null;
      return { type: 'response-done', usage: usageOf(r.usage), failed };
    }
    case 'error':
      return { type: 'error', message: str(obj(e.error).message) || 'unknown error' };
    default:
      return null;
  }
}

class OpenAiControl implements RealtimeControl {
  private listeners: ((e: RealtimeEvent) => void)[] = [];
  private closed = false;

  constructor(
    private readonly ws: WebSocket,
    private readonly callId: string,
    private readonly apiKey: string,
  ) {
    ws.addEventListener('message', (m) => {
      let data: Json;
      try {
        data = obj(JSON.parse(String(m.data)));
      } catch {
        return;
      }
      const ev = translate(data);
      if (ev) this.emit(ev);
    });
    ws.addEventListener('close', () => {
      if (this.closed) return;
      this.closed = true;
      this.emit({ type: 'closed' });
    });
  }

  private emit(e: RealtimeEvent): void {
    for (const l of this.listeners) l(e);
  }

  private send(event: Json): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(event));
  }

  onEvent(listener: (event: RealtimeEvent) => void): void {
    this.listeners.push(listener);
  }

  toolResult(callId: string, output: string): void {
    this.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: callId, output } });
  }

  inform(text: string): void {
    this.send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text }] } });
  }

  respond(): void {
    this.send({ type: 'response.create' });
  }

  async hangup(): Promise<void> {
    this.closed = true;
    try {
      const res = await fetch(`${REALTIME_API}/calls/${this.callId}/hangup`, { method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` } });
      if (!res.ok) log.warn({ status: res.status }, 'Hangup refused; closing the control channel only');
    } catch (err) {
      log.warn({ err }, 'Hangup failed; closing the control channel only');
    }
    this.ws.close();
  }
}

/**
 * OpenAI's Realtime API. The backend posts the browser's offer with the session config
 * (the "unified" setup, so the browser never holds a key), reads the call id from the
 * Location header, then attaches a sideband WebSocket to run tools and read usage.
 */
export class OpenAiRealtimeProvider implements RealtimeProvider {
  readonly id = 'openai';

  constructor(
    private readonly apiKey: string,
    readonly model: string,
    readonly transcriptionModel: string,
    private readonly voice: string,
  ) {}

  async connect(offerSdp: string, config: RealtimeSessionConfig): Promise<RealtimeCall> {
    const session = {
      type: 'realtime',
      model: this.model,
      instructions: config.instructions,
      output_modalities: ['audio'],
      audio: {
        input: {
          transcription: { model: this.transcriptionModel },
          turn_detection: { type: 'semantic_vad', create_response: true, interrupt_response: true },
        },
        output: { voice: this.voice },
      },
      tools: config.tools.map((t) => ({ type: 'function', ...t })),
      tool_choice: 'auto',
    };
    const form = new FormData();
    form.set('sdp', offerSdp);
    form.set('session', JSON.stringify(session));
    const res = await fetch(`${REALTIME_API}/calls`, { method: 'POST', headers: { Authorization: `Bearer ${this.apiKey}` }, body: form });
    const answerSdp = await res.text();
    if (!res.ok) throw new Error(`OpenAI refused the realtime call (${res.status}): ${answerSdp.slice(0, 300)}`);
    const callId = res.headers.get('location')?.split('/').pop();
    if (!callId) throw new Error('OpenAI started the realtime call but returned no call id.');

    const ws = new NodeWebSocket(`${REALTIME_API}?call_id=${encodeURIComponent(callId)}`, { headers: { Authorization: `Bearer ${this.apiKey}` } });
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('Could not attach to the realtime call.')), { once: true });
    });
    return { answerSdp, control: new OpenAiControl(ws, callId, this.apiKey) };
  }
}
