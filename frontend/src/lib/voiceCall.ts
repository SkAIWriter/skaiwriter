import { applyAudioOutput } from './audioOutput';

/**
 * The browser's half of a realtime voice call: the microphone goes up and the voice
 * comes down over WebRTC. The backend sets the call up (the offer goes to it, never a
 * key to the browser) and runs everything else, so this file knows only about audio.
 */
export interface VoiceCall {
  /** Turn the microphone on or off without ending the call. */
  setMicOn(on: boolean): void;
  close(): void;
}

/**
 * `onDrop` runs once if the connection fails or closes on its own. The call is already
 * closed by then, so the microphone is never left open on a call nobody is watching.
 */
export async function openVoiceCall(connect: (offerSdp: string) => Promise<string>, onDrop: () => void): Promise<VoiceCall> {
  const media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const pc = new RTCPeerConnection();
  const voice = new Audio();
  voice.autoplay = true;
  voice.setAttribute('playsinline', '');
  await applyAudioOutput(voice);
  pc.ontrack = (e) => {
    voice.srcObject = e.streams[0] ?? null;
  };
  for (const track of media.getAudioTracks()) pc.addTrack(track, media);
  // OpenAI's realtime calls expect this events channel in the offer; the backend reads events on its own channel.
  pc.createDataChannel('oai-events');
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const t of media.getTracks()) t.stop();
    pc.close();
    voice.srcObject = null;
  };
  pc.onconnectionstatechange = () => {
    if (closed || (pc.connectionState !== 'failed' && pc.connectionState !== 'closed')) return;
    close();
    onDrop();
  };
  try {
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    const answer = await connect(offer.sdp ?? '');
    await pc.setRemoteDescription({ type: 'answer', sdp: answer });
  } catch (err) {
    close();
    throw err;
  }
  return {
    setMicOn(on) {
      for (const t of media.getAudioTracks()) t.enabled = on;
    },
    close,
  };
}
