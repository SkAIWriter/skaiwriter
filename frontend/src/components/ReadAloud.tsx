import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, Headphones, Volume2 } from 'lucide-react';
import type { SpeechEstimate } from '@skai/shared';
import { api } from '../api/client';
import { JobDetails } from './Jobs';
import { Button, CapWarning, Dialog, ErrorNote, usd } from './ui';

const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];
const VOICE_KEY = 'skai.readAloud.voice';
const SPEED_KEY = 'skai.readAloud.speed';

/** The author's last voice and speed are remembered in this browser only. */
function remembered(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the choice then lasts only while the dialog is open.
  }
}

/** Playback speed, remembered in this browser. Changing it is free: the browser does it. */
export function useRememberedSpeed(): [number, (s: number) => void] {
  const [speed, setSpeed] = useState<number>(() => {
    const s = Number(remembered(SPEED_KEY));
    return SPEEDS.includes(s) ? s : 1;
  });
  const choose = (s: number) => {
    setSpeed(s);
    remember(SPEED_KEY, String(s));
  };
  return [speed, choose];
}

export function SpeedPicker({ speed, onChange }: { speed: number; onChange: (s: number) => void }) {
  return (
    <div>
      <span className="mb-1 block text-xs font-medium text-muted">Speed</span>
      <div className="flex flex-wrap gap-1">
        {SPEEDS.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => onChange(s)}
            className={`h-9 rounded-md border px-2 text-sm ${s === speed ? 'border-accent bg-accent/10 text-accent' : 'border-line hover:bg-bg'}`}
          >
            {s}×
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Read-aloud starts only on a click, after the author sees the size and cost:
 * a misunderstanding here could mean large cost and delay (spec §10).
 */
export function ReadAloud({ pid, text, label = 'Read aloud', name }: { pid: string; text: string; label?: string; name?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" disabled={!text.trim()} onClick={() => setOpen(true)}>
        <Volume2 size={14} /> {label}
      </Button>
      {open && <ReadAloudDialog pid={pid} text={text} name={name} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The voice the author last chose, remembered in this browser, falling back to the service's default. */
export function useVoiceChoice() {
  const voices = useQuery({ queryKey: ['speech-voices'], queryFn: api.speechVoices, staleTime: 10 * 60_000 });
  const [picked, setPicked] = useState<string | null>(() => remembered(VOICE_KEY));
  // A remembered voice from another service (or a deleted one) falls back to the default.
  const list = voices.data?.voices ?? [];
  const voice = picked && list.some((v) => v.id === picked) ? picked : voices.data?.defaultVoice;
  const choose = (v: string) => {
    setPicked(v);
    remember(VOICE_KEY, v);
  };
  return { voices, list, voice, choose };
}

export function VoicePicker({ choice, disabled, onChange }: { choice: ReturnType<typeof useVoiceChoice>; disabled?: boolean; onChange: (v: string) => void }) {
  const { voices, list, voice } = choice;
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">Voice{voices.data ? ` (${voices.data.provider})` : ''}</span>
      <select
        value={voice ?? ''}
        disabled={!list.length || disabled}
        onChange={(ev) => onChange(ev.target.value)}
        className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm outline-none focus:border-accent"
      >
        {list.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
            {v.id === voices.data?.defaultVoice ? ' (default)' : ''}
          </option>
        ))}
      </select>
    </label>
  );
}

export function costText(e: SpeechEstimate): string {
  if (e.cached) return 'free (already made)';
  return e.usd === null ? 'unpriced (add its price to config/prices.json)' : `about ${usd(e.usd)}`;
}

/** Pronunciation notes are kept by the Producer from chat; say which ones this voice will follow. */
function pronunciationText(e: SpeechEstimate): string {
  const used = e.pronunciationUsed ? ` Following ${e.pronunciationUsed} pronunciation note${e.pronunciationUsed === 1 ? '' : 's'}.` : '';
  const ignored = e.pronunciationIgnored
    ? ` ${e.provider} can't follow ${e.pronunciationIgnored} pronunciation note${e.pronunciationIgnored === 1 ? '' : 's'} with this voice model.`
    : '';
  return `${used}${ignored}`;
}

const DOWNLOAD_CLASS = 'mr-auto inline-flex h-8 items-center gap-1.5 rounded-md border border-line px-3 text-sm hover:bg-bg';

function ReadAloudDialog({ pid, text, name, onClose }: { pid: string; text: string; name?: string; onClose: () => void }) {
  const choice = useVoiceChoice();
  const { voices, voice } = choice;
  const [speed, chooseSpeed] = useRememberedSpeed();

  const estimate = useQuery({
    queryKey: ['speech-estimate', pid, voice, text.length, text.slice(0, 64)],
    queryFn: () => api.estimateSpeech(pid, text, voice),
    enabled: Boolean(voice),
    gcTime: 0,
  });
  const [audioUrl, setAudioUrl] = useState<{ url: string; voice: string } | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const speedRef = useRef(speed);
  speedRef.current = speed;
  const speak = useMutation({
    mutationFn: (v: string) => api.speak(pid, text, v, name).then((blob) => ({ blob, voice: v })),
    onSuccess: ({ blob, voice: v }) => setAudioUrl({ url: URL.createObjectURL(blob), voice: v }),
  });

  useEffect(() => {
    if (!audioUrl) return undefined;
    if (audio.current) {
      audio.current.playbackRate = speedRef.current;
      void audio.current.play();
    }
    return () => {
      URL.revokeObjectURL(audioUrl.url);
    };
  }, [audioUrl]);

  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed]);

  const chooseVoice = (v: string) => {
    choice.choose(v);
    // The audio on screen was made with the old voice; a new Play makes it again.
    setAudioUrl(null);
  };

  const e = estimate.data;
  const cost = e ? costText(e) : '';
  const fileName = `${(name ?? 'read-aloud').replace(/\.(md|txt)$/, '').replace(/[^\w.-]+/g, '-')}-${audioUrl?.voice ?? voice ?? 'voice'}.mp3`;

  return (
    <Dialog
      title="Read aloud"
      modal={false}
      onClose={onClose}
      footer={
        <>
          {audioUrl && (
            <a
              href={audioUrl.url}
              download={fileName}
              className={DOWNLOAD_CLASS}
            >
              <Download size={14} /> Download MP3
            </a>
          )}
          <Button onClick={onClose}>{audioUrl ? 'Close' : 'Cancel'}</Button>
          {!audioUrl && (
            <Button variant="primary" disabled={!e || !voice || e.exceedsCap || speak.isPending} onClick={() => voice && speak.mutate(voice)}>
              {speak.isPending ? 'Making audio…' : `Play${e && !e.cached && e.usd !== null ? ` (about ${usd(e.usd)})` : ''}`}
            </Button>
          )}
        </>
      }
    >
      <ErrorNote error={voices.error ?? estimate.error ?? speak.error} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <VoicePicker choice={choice} disabled={speak.isPending} onChange={chooseVoice} />
        <SpeedPicker speed={speed} onChange={chooseSpeed} />
      </div>
      {e && !audioUrl && (
        <p className="mt-3 text-sm text-muted">
          {e.characters.toLocaleString()} characters: {cost}. Speed is free to change; a new
          voice makes new audio.{pronunciationText(e)}
        </p>
      )}
      {!audioUrl && <CapWarning show={e?.exceedsCap} />}
      {audioUrl && <audio ref={audio} controls src={audioUrl.url} className="mt-3 w-full" />}
    </Dialog>
  );
}

/**
 * The whole book as one audio file. A book takes minutes to read, so the server reads it
 * in the background; this shows progress, then plays it with a download link.
 */
/** The whole latest version read aloud as one audio file, in the background. */
export function BookAudioDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const qc = useQueryClient();
  const choice = useVoiceChoice();
  const { voice } = choice;
  const [speed, setSpeed] = useRememberedSpeed();
  const audio = useRef<HTMLAudioElement>(null);
  const job = useQuery({
    queryKey: ['book-audio', pid],
    queryFn: () => api.bookAudio(pid),
    refetchInterval: (q) => (q.state.data?.status === 'running' ? 3000 : false),
  });
  const estimate = useQuery({
    queryKey: ['book-estimate', pid, voice],
    queryFn: () => api.estimateBookAudio(pid, voice),
    enabled: Boolean(voice),
    gcTime: 0,
  });
  const start = useMutation({
    mutationFn: () => api.startBookAudio(pid, voice),
    onSuccess: async (j) => {
      qc.setQueryData(['book-audio', pid], j);
      await qc.invalidateQueries({ queryKey: ['jobs', pid] });
    },
  });
  useEffect(() => {
    if (audio.current) audio.current.playbackRate = speed;
  }, [speed, job.data?.path]);

  const j = job.data;
  const e = estimate.data;
  const running = j?.status === 'running';
  const url = j?.status === 'done' && j.path ? api.audioUrl(pid, j.path) : null;
  return (
    <Dialog
      title="The whole book, read aloud"
      modal={false}
      onClose={onClose}
      footer={
        <>
          {url && j?.path && (
            <a href={url} download={j.path.split('/').pop()} className={DOWNLOAD_CLASS}>
              <Download size={14} /> Download MP3
            </a>
          )}
          <Button onClick={onClose}>Close</Button>
          {!running && (
            <Button variant="primary" disabled={!e || !voice || e.exceedsCap || start.isPending} onClick={() => start.mutate()}>
              {`${url ? 'Make it again' : 'Make the audio'}${e && !e.cached && e.usd !== null ? ` (about ${usd(e.usd)})` : ''}`}
            </Button>
          )}
        </>
      }
    >
      <ErrorNote error={choice.voices.error ?? estimate.error ?? start.error ?? job.error} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <VoicePicker choice={choice} disabled={running} onChange={choice.choose} />
        <SpeedPicker speed={speed} onChange={setSpeed} />
      </div>
      {e && !running && (
        <p className="mt-3 text-sm text-muted">
          Every chapter of the latest version, in order: {e.characters.toLocaleString()} characters, {costText(e)}. It takes a while; you can close this and
          come back. Pieces already made are never paid for twice.{pronunciationText(e)}
        </p>
      )}
      <CapWarning show={!running && e?.exceedsCap} />
      {running && j && (
        <div className="mt-3">
          <JobDetails pid={pid} job={j} />
        </div>
      )}
      {j?.status === 'cancelled' && <p className="mt-3 text-sm text-muted">You cancelled it. Make it again to finish; the parts already made are kept.</p>}
      {j?.status === 'failed' && <p className="mt-3 text-sm text-danger">It stopped: {j.error}. Make it again to finish; the parts already made are kept.</p>}
      {url && (
        <audio
          key={url}
          ref={audio}
          controls
          src={url}
          className="mt-3 w-full"
          onLoadedMetadata={(ev) => {
            ev.currentTarget.playbackRate = speed;
          }}
        />
      )}
    </Dialog>
  );
}
