import { describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ env: {} as Record<string, string | undefined> }));
vi.mock('../env', () => ({ env: () => fake.env }));

const { ttsProvider } = await import('../providers/tts');
const { mp3Silence } = await import('../providers/tts/mp3');

describe('choosing a read-aloud voice', () => {
  it('prefers ElevenLabs, falls back to OpenAI, and never sends an OpenAI-compatible host key to OpenAI', () => {
    fake.env = { ELEVENLABS_API_KEY: 'e', OPENAI_API_KEY: 'o' };
    expect(ttsProvider()?.id).toBe('elevenlabs');

    fake.env = { OPENAI_API_KEY: 'o' };
    const openai = ttsProvider();
    expect(openai?.id).toBe('openai');
    // OpenAI's speech endpoint takes at most 4,096 characters.
    expect(openai?.maxChars).toBeLessThanOrEqual(4096);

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
