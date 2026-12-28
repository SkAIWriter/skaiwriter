import type { RealtimeUsage } from '../realtime/types';

export type TtsProviderId = 'elevenlabs' | 'openai';

export interface TtsVoice {
  id: string;
  name: string;
}

/**
 * How to say something, in the author's own terms. `note` is the rule as the author gave
 * it, which may cover a whole class ("every model is named for a day of the week").
 * `term` and `sayAs` are one concrete case ("Nyx", "nicks"), or empty when the note
 * is a general rule. Nothing here inspects the text being read: a service that takes
 * spoken instructions gets the notes, and a service that takes a pronunciation
 * dictionary gets the concrete cases.
 */
export interface PronunciationHint {
  note: string;
  term: string;
  sayAs: string;
}

/** How to read, beside the text itself. A service that takes no instructions ignores `style`. */
export interface NarrationGuide {
  /** The author's reading style, in their words. */
  style: string;
  hints: PronunciationHint[];
}

/** One piece of speech as MP3, with the tokens it cost when the service bills by token. */
export interface SpokenAudio {
  audio: Uint8Array;
  tokens?: RealtimeUsage;
}

/** One adapter per text-to-speech vendor. */
export interface TtsProvider {
  readonly id: TtsProviderId;
  /** Shown to the author, e.g. "ElevenLabs". */
  readonly label: string;
  readonly model: string;
  /** The default voice, used when a request names none. */
  readonly voice: string;
  /** About how many characters to send at once; longer text goes in pieces. */
  readonly maxChars: number;
  /**
   * What pronunciation hints this service can use: 'notes' (every hint, general rules
   * included, as spoken instructions), 'cases' (only hints with a term and sayAs, as a
   * pronunciation dictionary) or 'none'.
   */
  readonly pronunciation: 'notes' | 'cases' | 'none';
  listVoices(): Promise<TtsVoice[]>;
  synthesize(text: string, voice: string, guide: NarrationGuide): Promise<SpokenAudio>;
}
