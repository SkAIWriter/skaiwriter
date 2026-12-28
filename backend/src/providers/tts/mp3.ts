import { createMp3Encoder } from 'wasm-media-encoders';

/**
 * Silence in the same MP3 format as a piece of speech, so it can be joined between
 * pieces (a pause between chapters) without re-encoding. A Layer III frame whose side
 * information and main data are all zero decodes as silence; it copies the speech's
 * own frame header, so the sample rate, bitrate and channels match.
 */

/** Kilobits per second by bitrate index: MPEG-1 Layer III, and MPEG-2/2.5 Layer III. */
const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
/** Hertz by sample-rate index, for MPEG-1; MPEG-2 halves it and MPEG-2.5 quarters it. */
const SAMPLE_RATES_V1 = [44100, 48000, 32000];

/** Skip an ID3v2 tag, if the audio starts with one. */
function firstFrameAt(audio: Uint8Array): number {
  if (audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33 && audio.length > 10) {
    return 10 + (((audio[6] ?? 0) << 21) | ((audio[7] ?? 0) << 14) | ((audio[8] ?? 0) << 7) | (audio[9] ?? 0));
  }
  return 0;
}

interface FrameFormat {
  at: number;
  mpeg1: boolean;
  bitrate: number;
  sampleRate: number;
}

/** The format of the first frame, or null when the audio isn't Layer III MP3. */
function formatOf(sample: Uint8Array): FrameFormat | null {
  const at = firstFrameAt(sample);
  const [b0, b1, b2, b3] = [sample[at], sample[at + 1], sample[at + 2], sample[at + 3]];
  if (b0 !== 0xff || b1 === undefined || b2 === undefined || b3 === undefined || (b1 & 0xe0) !== 0xe0) return null;
  const version = (b1 >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layer = (b1 >> 1) & 3; // 1 = Layer III
  const bitrateIndex = b2 >> 4;
  const rateIndex = (b2 >> 2) & 3;
  if (layer !== 1 || version === 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) return null;
  const mpeg1 = version === 3;
  return {
    at,
    mpeg1,
    bitrate: ((mpeg1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex] ?? 0) * 1000,
    sampleRate: (SAMPLE_RATES_V1[rateIndex] ?? 0) / (mpeg1 ? 1 : version === 2 ? 2 : 4),
  };
}

/** How long speech lasts. Both services send a constant bitrate, so the size says it. Zero when it isn't Layer III MP3. */
export function mp3Seconds(audio: Uint8Array): number {
  const f = formatOf(audio);
  return f ? ((audio.length - f.at) * 8) / f.bitrate : 0;
}

/** Raw speech (16-bit little-endian, one channel) as MP3 at a constant bitrate. */
export async function encodeMp3(pcm: Uint8Array, sampleRate: 24000): Promise<Uint8Array> {
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const samples = new Float32Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
  const encoder = await createMp3Encoder();
  encoder.configure({ sampleRate, channels: 1, bitrate: 96 });
  // The encoder reuses its buffer, so each part is copied before the next call.
  const body = encoder.encode([samples]).slice();
  const tail = encoder.finalize().slice();
  const out = new Uint8Array(body.length + tail.length);
  out.set(body);
  out.set(tail, body.length);
  return out;
}

/** Silence of about `seconds`, matching `sample`'s format; null when the sample isn't Layer III MP3. */
export function mp3Silence(sample: Uint8Array, seconds: number): Uint8Array | null {
  const format = formatOf(sample);
  if (!format) return null;
  const { at, mpeg1, bitrate, sampleRate } = format;
  const [b1 = 0, b2 = 0, b3 = 0] = [sample[at + 1], sample[at + 2], sample[at + 3]];
  const samplesPerFrame = mpeg1 ? 1152 : 576;
  const frameBytes = Math.floor(((mpeg1 ? 144 : 72) * bitrate) / sampleRate);
  const frames = Math.max(1, Math.round((seconds * sampleRate) / samplesPerFrame));

  const frame = new Uint8Array(frameBytes);
  // Same header, with no CRC and no padding byte; everything after it stays zero.
  frame.set([0xff, b1 | 1, b2 & ~0x02, b3]);
  const out = new Uint8Array(frameBytes * frames);
  for (let i = 0; i < frames; i++) out.set(frame, i * frameBytes);
  return out;
}
