/**
 * Which device SkAIWriter's sound comes out of. The choice belongs to this browser on this
 * computer (a device's id means nothing anywhere else), so it is kept here, not in `.env`.
 * Everything that plays sound calls `applyAudioOutput` on its element before it plays.
 */
export interface AudioOutput {
  id: string;
  label: string;
}

const OUTPUT_KEY = 'skai:audio-output';

/** The chosen device; null for the system's default. */
export function chosenAudioOutput(): AudioOutput | null {
  try {
    const v = JSON.parse(localStorage.getItem(OUTPUT_KEY) ?? 'null') as Partial<AudioOutput> | null;
    return v?.id ? { id: v.id, label: v.label ?? '' } : null;
  } catch {
    return null;
  }
}

export function chooseAudioOutput(output: AudioOutput | null): void {
  try {
    if (output) localStorage.setItem(OUTPUT_KEY, JSON.stringify(output));
    else localStorage.removeItem(OUTPUT_KEY);
  } catch {
    /* Storage can be blocked; sound then uses the system's default. */
  }
}

/** Whether this browser can send sound to a device other than the default. */
export function canChooseAudioOutput(): boolean {
  return 'setSinkId' in HTMLMediaElement.prototype && Boolean(navigator.mediaDevices);
}

/** Send this element's sound to the chosen device. If that device is gone, the default plays it: never silence. */
export async function applyAudioOutput(el: HTMLMediaElement): Promise<void> {
  if (!canChooseAudioOutput()) return;
  const id = chosenAudioOutput()?.id ?? '';
  if (el.sinkId === id) return;
  await el.setSinkId(id).catch(() => el.setSinkId('').catch(() => undefined));
}

/**
 * The devices sound can go to, or null while the browser won't name them: it does so only once the
 * author has allowed the microphone. Chrome's "default" and "communications" entries repeat a
 * real device, and the page has its own "System default".
 */
export async function listAudioOutputs(): Promise<AudioOutput[] | null> {
  const outputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  if (outputs.every((d) => !d.label)) return null;
  return outputs.filter((d) => d.deviceId && !['default', 'communications'].includes(d.deviceId)).map((d) => ({ id: d.deviceId, label: d.label }));
}

/** Ask for the microphone only so the browser names the devices; it is let go at once. */
export async function allowDeviceNames(): Promise<void> {
  const media = await navigator.mediaDevices.getUserMedia({ audio: true });
  for (const t of media.getTracks()) t.stop();
}
