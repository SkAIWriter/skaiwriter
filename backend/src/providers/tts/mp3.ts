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

/** Silence of about `seconds`, matching `sample`'s format; null when the sample isn't Layer III MP3. */
export function mp3Silence(sample: Uint8Array, seconds: number): Uint8Array | null {
  const at = firstFrameAt(sample);
  const [b0, b1, b2, b3] = [sample[at], sample[at + 1], sample[at + 2], sample[at + 3]];
  if (b0 !== 0xff || b1 === undefined || b2 === undefined || b3 === undefined || (b1 & 0xe0) !== 0xe0) return null;
  const version = (b1 >> 3) & 3; // 3 = MPEG-1, 2 = MPEG-2, 0 = MPEG-2.5
  const layer = (b1 >> 1) & 3; // 1 = Layer III
  const bitrateIndex = b2 >> 4;
  const rateIndex = (b2 >> 2) & 3;
  if (layer !== 1 || version === 1 || rateIndex === 3 || bitrateIndex === 0 || bitrateIndex === 15) return null;

  const mpeg1 = version === 3;
  const bitrate = ((mpeg1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex] ?? 0) * 1000;
  const sampleRate = (SAMPLE_RATES_V1[rateIndex] ?? 0) / (mpeg1 ? 1 : version === 2 ? 2 : 4);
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
