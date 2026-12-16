import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, CheckCircle2, Loader2, XCircle } from 'lucide-react';
import type { BackgroundJob } from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, ErrorNote } from './ui';

const RUNNING_POLL_MS = 1500;
const IDLE_POLL_MS = 5000;

/** The project's background work. Polls fast while something runs; components that start work invalidate it. */
export function useJobs(pid: string) {
  return useQuery({
    queryKey: ['jobs', pid],
    queryFn: () => api.jobs(pid),
    refetchInterval: (q) => (q.state.data?.some((j) => j.status === 'running') ? RUNNING_POLL_MS : IDLE_POLL_MS),
  });
}

/** Re-renders every second while `on`, so elapsed times tick. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return undefined;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(t);
    };
  }, [on]);
  return now;
}

function elapsed(from: string, to: number): string {
  const s = Math.max(0, Math.round((to - Date.parse(from)) / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

/** Parallel calls of the same kind (a checker on each candidate) show as one line with a count. */
function groupCalls(active: BackgroundJob['active']): (BackgroundJob['active'][number] & { count: number })[] {
  const groups = new Map<string, BackgroundJob['active'][number] & { count: number }>();
  for (const a of active) {
    const key = `${a.agent}\0${a.purpose}\0${a.model}`;
    const g = groups.get(key);
    if (g) {
      g.count += 1;
      if (a.since < g.since) g.since = a.since;
    } else groups.set(key, { ...a, count: 1 });
  }
  return [...groups.values()];
}

const STATUS_TONE = { running: 'accent', done: 'ok', failed: 'danger', cancelled: 'muted' } as const;

/** One job: what it is doing now, its progress, the model calls in flight, and Cancel. */
export function JobDetails({ pid, job, onOpenFile, cancelHere = true }: { pid: string; job: BackgroundJob; onOpenFile?: (path: string) => void; /** False where the page offers its own way to stop. */ cancelHere?: boolean }) {
  const qc = useQueryClient();
  const running = job.status === 'running';
  const now = useNow(running);
  const cancel = useMutation({
    mutationFn: () => api.cancelJob(pid, job.id),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['jobs', pid] });
      await qc.invalidateQueries({ queryKey: ['project', pid] });
    },
  });
  const end = job.endedAt ? Date.parse(job.endedAt) : now;
  return (
    <div className="space-y-1.5 text-sm">
      <div className="flex items-center gap-2">
        {running ? <Loader2 size={14} className="animate-spin text-accent" /> : job.status === 'done' ? <CheckCircle2 size={14} className="text-ok" /> : <XCircle size={14} className="text-muted" />}
        <span className="font-medium">{job.label}</span>
        {job.detail && <span className="text-muted">· {job.detail}</span>}
        <Badge tone={STATUS_TONE[job.status]}>{job.cancelling ? 'cancelling' : job.status}</Badge>
        <span className="ml-auto text-xs text-muted">{elapsed(job.startedAt, end)}</span>
      </div>
      {running && <div className="text-muted">{job.step}</div>}
      {job.total !== null && job.done !== null && (
        <div className="flex items-center gap-2 text-xs text-muted">
          <div className="h-1.5 flex-1 overflow-hidden rounded bg-sunken">
            <div className="h-full bg-accent" style={{ width: `${job.total ? Math.round((job.done / job.total) * 100) : 0}%` }} />
          </div>
          {job.done} of {job.total}
        </div>
      )}
      {job.active.length > 0 && (
        <ul className="space-y-0.5 text-xs text-muted">
          {groupCalls(job.active).map((a) => (
            <li key={`${a.agent}-${a.purpose}-${a.model}`} className="flex gap-2">
              <span className="text-ink">{a.agent}</span>
              <span>{a.purpose}</span>
              {a.count > 1 && <span className="text-ink">×{a.count}</span>}
              <span className="truncate">{a.model}</span>
              <span className="ml-auto">{elapsed(a.since, now)}</span>
            </li>
          ))}
        </ul>
      )}
      {job.calls > 0 && <div className="text-xs text-muted">{job.calls} call{job.calls === 1 ? '' : 's'} done (models and searches)</div>}
      {job.error && <div className="text-xs text-danger">{job.error}</div>}
      <ErrorNote error={cancel.error} />
      <div className="flex gap-2">
        {running && job.cancellable && cancelHere && (
          <Button size="sm" variant="danger" disabled={job.cancelling || cancel.isPending} onClick={() => cancel.mutate()}>
            Cancel
          </Button>
        )}
        {job.path && onOpenFile && (
          <Button size="sm" onClick={() => onOpenFile(job.path ?? '')}>
            Open
          </Button>
        )}
      </div>
    </div>
  );
}

/** The top-bar list of background work: merges, the whole book read aloud, format research. */
export function JobsMenu({ pid, onOpenFile }: { pid: string; onOpenFile: (path: string) => void }) {
  const jobs = useJobs(pid);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => {
      window.removeEventListener('mousedown', onDown);
    };
  }, [open]);
  const list = jobs.data ?? [];
  const running = list.filter((j) => j.status === 'running').length;
  return (
    <div className="relative" ref={box}>
      <Button size="sm" variant={running ? 'secondary' : 'ghost'} onClick={() => setOpen((o) => !o)} title="Background tasks">
        {running ? <Loader2 size={14} className="animate-spin text-accent" /> : <Activity size={14} />}
        {running ? `${running} running` : 'Tasks'}
      </Button>
      {open && (
        <div className="absolute left-0 top-9 z-40 w-[420px] max-w-[90vw] rounded-lg border border-line bg-surface p-3 shadow-xl">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">Background tasks</div>
          <ErrorNote error={jobs.error} />
          {!list.length && <p className="text-sm text-muted">Nothing has run since the server started.</p>}
          <ul className="max-h-[60vh] space-y-3 overflow-y-auto">
            {list.map((j) => (
              <li key={j.id} className="rounded-md border border-line p-2.5">
                <JobDetails
                  pid={pid}
                  job={j}
                  onOpenFile={(path) => {
                    setOpen(false);
                    onOpenFile(path);
                  }}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
