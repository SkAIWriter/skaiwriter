/**
 * A realtime speech-to-speech model: the author talks, it listens and talks back,
 * and it calls the app's tools. The browser carries the audio (WebRTC); the backend
 * sets the call up, so no key ever reaches the browser, and controls it over a side
 * channel. Events are translated into this neutral shape so another vendor's adapter
 * (Gemini Live) can fit behind the same interface.
 */

export interface RealtimeTool {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export interface RealtimeSessionConfig {
  instructions: string;
  tools: RealtimeTool[];
}

/** Token counts of one model response, as the vendor reports them. */
export interface RealtimeUsage {
  textIn: number;
  audioIn: number;
  cachedTextIn: number;
  cachedAudioIn: number;
  textOut: number;
  audioOut: number;
}

/** What transcribing one utterance cost: either seconds of audio or tokens, as the vendor bills it. */
export interface TranscriptionUsage {
  seconds: number;
  inputTokens: number;
  outputTokens: number;
}

export type RealtimeEvent =
  /** The author started speaking. */
  | { type: 'speech-started' }
  /** An utterance of the author's was committed to the conversation. */
  | { type: 'user-turn'; itemId: string }
  | { type: 'user-transcript'; itemId: string; text: string; usage: TranscriptionUsage }
  /** What the model said, as text. */
  | { type: 'assistant-transcript'; text: string }
  | { type: 'tool-call'; callId: string; name: string; args: string }
  | { type: 'response-done'; usage: RealtimeUsage; failed: string | null }
  | { type: 'error'; message: string }
  | { type: 'closed' };

/** The backend's hold on a live call. */
export interface RealtimeControl {
  onEvent(listener: (event: RealtimeEvent) => void): void;
  /** Return a tool's result to the model. It speaks only when told to respond. */
  toolResult(callId: string, output: string): void;
  /** Tell the model something without asking it to reply (e.g. where narration is). */
  inform(text: string): void;
  /** Ask the model to reply now, by voice. */
  respond(): void;
  /** End the call for both sides. */
  hangup(): Promise<void>;
}

export interface RealtimeCall {
  /** The answer to the browser's WebRTC offer. */
  answerSdp: string;
  control: RealtimeControl;
}

export interface RealtimeProvider {
  /** e.g. "openai". */
  readonly id: string;
  readonly model: string;
  readonly transcriptionModel: string;
  /** Start a call from the browser's WebRTC offer, and attach the backend's control channel. */
  connect(offerSdp: string, config: RealtimeSessionConfig): Promise<RealtimeCall>;
}
