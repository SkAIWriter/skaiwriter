import { describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }));
vi.mock('../env', () => ({ env: () => fake.env }));

const { ttsProvider } = await import('../providers/tts');
const { encodeMp3, mp3Seconds, mp3Silence } = await import('../providers/tts/mp3');

describe('choosing a read-aloud voice', () => {
  it('prefers ElevenLabs, falls back to OpenAI, and never sends an OpenAI-compatible host key to OpenAI', () => {
    fake.env = { ELEVENLABS_API_KEY: 'e', OPENAI_API_KEY: 'o' };
    expect(ttsProvider()?.id).toBe('elevenlabs');

    fake.env = { OPENAI_API_KEY: 'o' };
    const openai = ttsProvider();
    expect(openai?.id).toBe('openai');
    // A speech model or voice that OpenAI has ended gives way to the default.
    fake.env = { OPENAI_API_KEY: 'o', OPENAI_TTS_MODEL: 'gpt-4o-mini-tts', OPENAI_TTS_VOICE: 'fable' };
    expect([ttsProvider()?.model, ttsProvider()?.voice]).toEqual([openai?.model, openai?.voice]);
    expect(openai?.model).toContain('realtime');

    fake.env = { OPENAI_API_KEY: 'o', OPENAI_BASE_URL: 'https://api.groq.com/openai/v1' };
    expect(ttsProvider()).toBeNull();
  });
});

describe('the pause between chapters', () => {
  it('is silence in the speech\'s own MP3 format, or nothing when the audio is not MP3', () => {
    // OpenAI speech: MPEG-2 Layer III, 24 kHz, 128 kbps, mono; 384-byte frames of 24 ms.
    const speech = new Uint8Array([0xff, 0xf3, 0xc4, 0xc4, 0x00, 0x58, 0x74, 0x39]);
    const silence = mp3Silence(speech, 3);
    expect(silence?.length).toBe(125 * 384);
    expect([...(silence ?? []).slice(0, 4)]).toEqual([0xff, 0xf3, 0xc4, 0xc4]);
    expect((silence ?? []).slice(4, 384).every((b) => b === 0)).toBe(true);
    // An ID3 tag in front is skipped.
    expect(mp3Silence(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 0, 2, 0, 0, ...speech]), 3)?.length).toBe(125 * 384);
    expect(mp3Silence(new Uint8Array([1, 2, 3]), 3)).toBeNull();
  });
});

describe('making MP3 from raw speech', () => {
  it('keeps its length, and gives a format the pauses can match', async () => {
    const pcm = new Uint8Array(24_000 * 2 * 2).map((_, i) => (i * 37) % 251);
    const mp3 = await encodeMp3(pcm, 24_000);
    expect(mp3Seconds(mp3)).toBeCloseTo(2, 0);
    expect(mp3Seconds(mp3Silence(mp3, 3) ?? new Uint8Array())).toBeCloseTo(3, 1);
  });
});
