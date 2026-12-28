import { createHash } from 'node:crypto';
import type { NarrationGuide, PronunciationHint, SpokenAudio, TtsProvider, TtsVoice } from './types';

/** ElevenLabs text-to-speech: https://api.elevenlabs.io/v1/text-to-speech/{voice_id} */
const API = 'https://api.elevenlabs.io/v1';
const TIMEOUT_MS = 120_000;

interface DictionaryLocator {
  pronunciation_dictionary_id: string;
  version_id: string;
}

export class ElevenLabsProvider implements TtsProvider {
  readonly id = 'elevenlabs' as const;
  readonly label = 'ElevenLabs';
  /** ElevenLabs takes a few thousand characters per request. */
  readonly maxChars = 4500;
  /** ElevenLabs takes no spoken instructions, only a dictionary of alias rules: term → how to say it. */
  readonly pronunciation = 'cases' as const;
  /** One dictionary per distinct set of cases, made once per run of the app. */
  private readonly dictionaries = new Map<string, Promise<DictionaryLocator>>();

  constructor(
    private readonly apiKey: string,
    readonly voice: string,
    readonly model: string,
  ) {}

  private async request(path: string, init: RequestInit): Promise<Response> {
    const res = await fetch(`${API}${path}`, {
      ...init,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { 'xi-api-key': this.apiKey, 'Content-Type': 'application/json', ...init.headers },
    });
    if (!res.ok) throw new Error(`ElevenLabs returned ${res.status} for ${path}: ${(await res.text()).slice(0, 300)}`);
    return res;
  }

  /** The voices on the author's ElevenLabs account, premade and their own. */
  async listVoices(): Promise<TtsVoice[]> {
    const body = (await (await this.request('/voices', { method: 'GET' })).json()) as { voices?: { voice_id: string; name: string }[] };
    return (body.voices ?? []).map((v) => ({ id: v.voice_id, name: v.name }));
  }

  private dictionaryFor(hints: PronunciationHint[]): Promise<DictionaryLocator> | null {
    const rules = hints.filter((h) => h.term && h.sayAs).map((h) => ({ type: 'alias', string_to_replace: h.term, alias: h.sayAs }));
    if (!rules.length) return null;
    const key = createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 12);
    let made = this.dictionaries.get(key);
    if (!made) {
      made = this.request('/pronunciation-dictionaries/add-from-rules', { method: 'POST', body: JSON.stringify({ name: `skaiwriter-${key}`, rules }) })
        .then((r) => r.json() as Promise<{ id: string; version_id: string }>)
        .then((d) => ({ pronunciation_dictionary_id: d.id, version_id: d.version_id }));
      // A failed attempt is not remembered, so the next read tries again.
      made.catch(() => this.dictionaries.delete(key));
      this.dictionaries.set(key, made);
    }
    return made;
  }

  async synthesize(text: string, voice: string, { hints }: NarrationGuide): Promise<SpokenAudio> {
    const dictionary = await this.dictionaryFor(hints);
    const res = await this.request(`/text-to-speech/${encodeURIComponent(voice)}`, {
      method: 'POST',
      headers: { Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: this.model, ...(dictionary ? { pronunciation_dictionary_locators: [dictionary] } : {}) }),
    });
    return { audio: new Uint8Array(await res.arrayBuffer()) };
  }
}
