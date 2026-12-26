import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Mic, Pause, Play, RotateCcw, SkipBack, Square } from 'lucide-react';
import type { ListenAction, ListenCommand, ListenEndReason, ListenStarted, ListenState, NarrationEvent } from '@skai/shared';
import { api } from '../api/client';
import { applyAudioOutput } from '../lib/audioOutput';
import { openVoiceCall, type VoiceCall } from '../lib/voiceCall';
import { useRememberedFlag } from '../lib/remembered';
import { costText, SpeedPicker, useRememberedSpeed, useVoiceChoice, VoicePicker } from './ReadAloud';
import { Badge, Button, CapWarning, Dialog, ErrorNote, TextField, usd } from './ui';

/** Listen and edit (spec §10.1): hear a draft file a passage at a time and talk back. */
export function ListenEdit({ pid, path, onOpenMerge }: { pid: string; path: string; onOpenMerge: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)} title="Hear this chapter a passage at a time and talk back: notes, questions, continue">
        <Mic size={14} /> Listen & edit
      </Button>
      {open && <ListenDialog pid={pid} path={path} onClose={() => setOpen(false)} onOpenMerge={onOpenMerge} />}
    </>
  );
}

type Narration = 'idle' | 'loading' | 'playing' | 'paused' | 'finished';

const ENDED_TEXT: Record<ListenEndReason, string> = {
  author: 'Session ended.',
  limit: 'The session reached its cost limit.',
  cap: "The project reached its spend cap.",
  idle: 'The session ended after ten quiet minutes.',
  version: 'A new version was accepted, so the session ended.',
  error: 'The session stopped because of an error.',
  disconnected: 'The voice connection closed.',
};

function ListenDialog({ pid, path, onClose, onOpenMerge }: { pid: string; path: string; onClose: () => void; onOpenMerge: () => void }) {
  const qc = useQueryClient();
  const name = path.split('/').pop() ?? path;
  const choice = useVoiceChoice();
  const { voice } = choice;
  const [speed, setSpeed] = useRememberedSpeed();
  // Off by default: through speakers, the microphone would hear the Producer reading as the author talking.
  const [headphones, setHeadphones] = useRememberedFlag('skai:listen-headphones', false);
  const muteWhileReading = !headphones;
  const estimate = useQuery({ queryKey: ['listen-estimate', pid, path, voice], queryFn: () => api.estimateListen(pid, path, voice), enabled: Boolean(voice), gcTime: 0 });
  const [limit, setLimit] = useState('');
  const [phase, setPhase] = useState<'setup' | 'connecting' | 'live'>('setup');
  const [error, setError] = useState<unknown>(null);
  const [session, setSession] = useState<ListenStarted | null>(null);
  const [state, setState] = useState<ListenState | null>(null);
  const [narration, setNarration] = useState<Narration>('idle');

  const call = useRef<VoiceCall | null>(null);
  const events = useRef<EventSource | null>(null);
  const audio = useRef<HTMLAudioElement>(new Audio());
  const urls = useRef(new Map<number, Promise<string>>());
  const loaded = useRef(0);
  const lastSeq = useRef(0);
  const mounted = useRef(true);

  const e = estimate.data;
  const limitUsd = Number(limit || e?.defaultLimitUsd || 0);
  const live = state?.status === 'live';

  const report = useCallback(
    (event: NarrationEvent, passage: number) => {
      if (session) void api.listenNarration(pid, session.sessionId, event, passage).catch(() => undefined);
    },
    [pid, session],
  );

  /** Narration audio per passage, made once and cached by read-aloud on the server too. */
  const urlFor = useCallback(
    (p: number): Promise<string> => {
      const text = session?.passages[p - 1];
      if (!text) return Promise.reject(new Error('No such passage.'));
      let url = urls.current.get(p);
      if (!url) {
        url = api.speak(pid, text, voice, `${name}-p${p}`).then((blob) => URL.createObjectURL(blob));
        url.catch(() => urls.current.delete(p));
        urls.current.set(p, url);
      }
      return url;
    },
    [pid, session, voice, name],
  );

  const play = useCallback(
    async (p: number, seq: number) => {
      setNarration('loading');
      try {
        const url = await urlFor(p);
        await applyAudioOutput(audio.current);
        if (seq !== lastSeq.current) return;
        const a = audio.current;
        a.src = url;
        a.playbackRate = speed;
        loaded.current = p;
        await a.play();
        setNarration('playing');
        report('started', p);
        if (session && p < session.passages.length) void urlFor(p + 1).catch(() => undefined);
      } catch (err) {
        setError(err);
        setNarration('paused');
        report('paused', p);
      }
    },
    [urlFor, speed, report, session],
  );

  // Follow each command once: the server decides where narration goes, from the voice or the buttons.
  const follow = useCallback(
    (cmd: ListenCommand) => {
      const a = audio.current;
      if (cmd.action === 'pause') {
        if (!a.paused) {
          a.pause();
          setNarration('paused');
          report('paused', loaded.current);
        }
        return;
      }
      if (cmd.action === 'resume' && loaded.current === cmd.passage && a.src && !a.ended && a.currentTime > 0) {
        void a.play().then(() => {
          setNarration('playing');
          report('started', cmd.passage);
        });
        return;
      }
      void play(cmd.passage, cmd.seq);
    },
    [play, report],
  );

  useEffect(() => {
    const cmd = state?.command;
    if (!cmd || cmd.seq <= lastSeq.current) return;
    lastSeq.current = cmd.seq;
    follow(cmd);
  }, [state?.command, follow]);

  useEffect(() => {
    const a = audio.current;
    a.onended = () => {
      setNarration('finished');
      report('finished', loaded.current);
    };
  }, [report]);

  useEffect(() => {
    audio.current.playbackRate = speed;
  }, [speed]);

  // With speakers, the microphone would hear the narrator as the author talking.
  useEffect(() => {
    call.current?.setMicOn(!(muteWhileReading && narration === 'playing'));
  }, [muteWhileReading, narration]);

  const hangUp = useCallback(() => {
    events.current?.close();
    events.current = null;
    call.current?.close();
    call.current = null;
    audio.current.pause();
  }, []);

  // When the session ends (by voice, limit or anything else), let go of the mic and the call.
  useEffect(() => {
    if (state?.status !== 'ended') return;
    hangUp();
    setNarration('idle');
    void qc.invalidateQueries({ queryKey: ['project', pid] });
    void qc.invalidateQueries({ queryKey: ['tree', pid] });
  }, [state?.status, hangUp, qc, pid]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /** The call or the session is gone: let go of the mic, and show what the server says if it still can. */
  const lost = useCallback(
    (sid: string) => {
      hangUp();
      setNarration('idle');
      void api.listenSession(pid, sid).then(
        (s) => {
          if (s.status === 'live') void api.listenCommand(pid, sid, 'end').then(setState, () => undefined);
          else setState(s);
        },
        () => setState((s) => (s ? { ...s, status: 'ended', endedReason: 'disconnected' } : s)),
      );
    },
    [hangUp, pid],
  );

  useEffect(
    () => () => {
      hangUp();
      for (const u of urls.current.values()) void u.then((url) => URL.revokeObjectURL(url)).catch(() => undefined);
    },
    [hangUp],
  );

  const start = async () => {
    setError(null);
    setPhase('connecting');
    const holder: { started: ListenStarted | null } = { started: null };
    try {
      const opened = await openVoiceCall(
        async (sdp) => {
          holder.started = await api.startListen(pid, path, sdp, limitUsd);
          return holder.started.sdp;
        },
        () => {
          if (holder.started) lost(holder.started.sessionId);
        },
      );
      const started = holder.started as ListenStarted | null;
      // Closed while connecting: never leave a live call behind an unmounted dialog.
      if (!mounted.current) {
        opened.close();
        if (started) void api.listenCommand(pid, started.sessionId, 'end').catch(() => undefined);
        return;
      }
      call.current = opened;
      if (!started) throw new Error('The session did not start.');
      const es = new EventSource(api.listenEventsUrl(pid, started.sessionId));
      es.onmessage = (m: MessageEvent<string>) => setState(JSON.parse(m.data) as ListenState);
      // EventSource retries on its own; if the server has forgotten the session (a restart), hang up.
      es.onerror = () => {
        void api.listenSession(pid, started.sessionId).catch(() => lost(started.sessionId));
      };
      events.current = es;
      setSession(started);
      setState(started.state);
      setPhase('live');
    } catch (err) {
      hangUp();
      setError(err);
      setPhase('setup');
    }
  };

  const act = useCallback(
    (action: ListenAction) => {
      if (session) void api.listenCommand(pid, session.sessionId, action).then(setState, setError);
    },
    [pid, session],
  );

  const close = () => {
    if (live) act('end');
    hangUp();
    onClose();
  };

  // Space pauses or continues, the left arrow goes back, R repeats.
  useEffect(() => {
    if (!live) return undefined;
    const onKey = (ev: KeyboardEvent) => {
      const t = ev.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (ev.key === ' ') {
        ev.preventDefault();
        act(narration === 'playing' ? 'pause' : 'continue');
      } else if (ev.key === 'ArrowLeft') act('back');
      else if (ev.key.toLowerCase() === 'r') act('repeat');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live, act, narration]);

  if (phase !== 'live' || !state || !session) {
    return (
      <Dialog
        title={`Listen & edit: ${name}`}
        modal={false}
        onClose={close}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" disabled={!e || !voice || !(limitUsd > 0) || phase === 'connecting' || e.narration.exceedsCap} onClick={() => void start()}>
              {phase === 'connecting' ? 'Connecting…' : 'Start listening'}
            </Button>
          </>
        }
      >
        <ErrorNote error={choice.voices.error ?? estimate.error ?? error} />
        <p className="text-sm">
          Interact with the Producer just by talking. When you start this feature, the Producer reads the chapter one passage at a time. Talk at any point: give a note
          ("shorten that"), ask a question ("does she know yet?"), or say "continue". Notes become intents; nothing changes until you merge.
        </p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <VoicePicker choice={choice} disabled={phase === 'connecting'} onChange={choice.choose} />
          <SpeedPicker speed={speed} onChange={setSpeed} />
        </div>
        {e && (
          <div className="mt-3 space-y-1 text-sm text-muted">
            <p>
              Narration: {e.passages} passages, {e.narration.characters.toLocaleString()} characters, {costText(e.narration)}.
            </p>
            <p>
              Conversation ({e.model}): {e.conversationUsdPerMinute === null ? 'unpriced (add its price to config/prices.json)' : `about ${usd(e.conversationUsdPerMinute)} a minute while you two talk`},
              billed as you go.
            </p>
          </div>
        )}
        <div className="mt-3 w-40">
          <TextField label="Stop this session at ($)" type="number" value={limit || String(e?.defaultLimitUsd ?? '')} onChange={setLimit} />
        </div>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={headphones} onChange={(ev) => setHeadphones(ev.target.checked)} />
          <span>
            I am wearing headphones
            <span className="block text-xs text-muted">
              This option allows you more interactive capability while the Producer is reading. If you are not wearing headphones, you won&rsquo;t be able to interrupt.
            </span>
          </span>
        </label>
        <CapWarning show={e?.narration.exceedsCap} />
      </Dialog>
    );
  }

  const p = state.passage;
  const last = p >= state.passages;
  const status = state.checking
    ? `Looking up: "${state.checking}"`
    : narration === 'loading'
      ? 'Preparing the narration…'
      : narration === 'playing'
        ? muteWhileReading
          ? 'Reading. Press Pause (or Space) to talk.'
          : 'Reading. Speak any time to interrupt.'
        : narration === 'paused'
          ? 'Paused. Speak, or press Continue.'
          : last && narration === 'finished'
            ? 'That was the last passage. Say what you think, or end the session.'
            : 'Waiting for you. Say "continue", give a note, or ask a question.';

  return (
    <Dialog
      title={`Listen & edit: ${name}`}
      modal={false}
      onClose={close}
      footer={
        live ? (
          <Button onClick={() => act('end')}>
            <Square size={14} /> End session
          </Button>
        ) : (
          <>
            {state.notes.length > 0 && (
              <Button
                variant="primary"
                onClick={() => {
                  onOpenMerge();
                  onClose();
                }}
              >
                Merge your changes
              </Button>
            )}
            <Button onClick={onClose}>Close</Button>
          </>
        )
      }
    >
      <ErrorNote error={error} />
      <div className="flex items-center justify-between text-xs text-muted">
        <span>
          Passage {p} of {state.passages}
        </span>
        <span title={state.unpriced ? 'Part of this is unpriced' : undefined}>
          {usd(state.costUsd)} of {usd(state.limitUsd)}
          {state.unpriced ? ' +' : ''}
        </span>
      </div>
      <div className="mt-1 max-h-56 overflow-auto whitespace-pre-line rounded-md bg-sunken p-3 font-serif text-[15px] leading-relaxed">{session.passages[p - 1]}</div>
      {live ? (
        <>
          <p className="mt-2 text-sm">{status}</p>
          {state.lastSaid && <p className="mt-1 text-xs italic text-muted">Producer: "{state.lastSaid}"</p>}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" disabled={p <= 1} onClick={() => act('back')} title="Back one passage (←)">
              <SkipBack size={14} /> Back
            </Button>
            <Button size="sm" onClick={() => act('repeat')} title="Read this passage again (R)">
              <RotateCcw size={14} /> Repeat
            </Button>
            {narration === 'playing' ? (
              <Button size="sm" variant="primary" onClick={() => act('pause')} title="Pause (Space)">
                <Pause size={14} /> Pause
              </Button>
            ) : (
              <Button size="sm" variant="primary" disabled={narration === 'loading' || (last && narration === 'finished')} onClick={() => act('continue')} title="Continue (Space)">
                <Play size={14} /> Continue
              </Button>
            )}
          </div>
        </>
      ) : (
        <p className="mt-2 text-sm">{state.endedMessage ?? ENDED_TEXT[state.endedReason ?? 'author']}</p>
      )}
      {state.notes.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-medium text-muted">Notes taken as intents ({state.notes.length})</h3>
          <ul className="mt-1 space-y-1.5">
            {state.notes.map((n) => (
              <li key={n.intentId} className="flex items-start gap-2 text-sm">
                <Badge>passage {n.passage}</Badge>
                <span>
                  {n.summary}
                  {n.heard && <span className="block text-xs italic text-muted">You said: "{n.heard}"</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {state.answers.length > 0 && (
        <div className="mt-4">
          <h3 className="text-xs font-medium text-muted">Questions</h3>
          <ul className="mt-1 space-y-2">
            {state.answers.map((a, i) => (
              <li key={i} className="text-sm">
                <span className="font-medium">Passage {a.passage}: {a.question}</span>
                <span className="block text-muted">{a.answer}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
