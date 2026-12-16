import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { ActiveCall, BackgroundJob, JobKind } from '@skai/shared';
import { createLogger } from '../logger';
import { withoutLocks } from '../concurrency';
import { keepAwake } from '../providers/power';

/**
 * Background work, per project: what is running, what it is doing now, and a way to
 * cancel it. Work started with `startJob` runs inside the job's context, so anything
 * it calls (every model call goes through `runAgent`) can report itself and stop on
 * cancel without the job being threaded through every function. Kept in memory only;
 * a restart ends every job.
 */
const log = createLogger('Jobs');

/** Finished jobs kept per project, so the list can show what just ended. */
const KEEP_FINISHED = 10;

export class JobCancelledError extends Error {
  constructor() {
    super('Cancelled');
  }
}

export interface JobHandle {
  readonly id: string;
  readonly signal: AbortSignal;
  step(text: string): void;
  progress(done: number, total: number): void;
  /** A model call started; the returned function ends it. */
  call(c: Omit<ActiveCall, 'since'>): () => void;
}

interface Entry {
  job: BackgroundJob;
  controller: AbortController;
  /** Settles once the job has ended and its cleanup has run. */
  ended: Promise<void>;
}

const byProject = new Map<string, Entry[]>();
const context = new AsyncLocalStorage<JobHandle>();

function entries(projectId: string): Entry[] {
  let list = byProject.get(projectId);
  if (!list) {
    list = [];
    byProject.set(projectId, list);
  }
  return list;
}

/** A snapshot; callers never hold the live object. */
function snapshot(job: BackgroundJob): BackgroundJob {
  return { ...job, active: job.active.map((a) => ({ ...a })) };
}

export interface JobInit {
  kind: JobKind;
  label: string;
  detail?: string;
  step?: string;
  cancellable?: boolean;
  /** Runs once the job has ended, whatever the outcome; for the owner's own cleanup. */
  onEnd?: (job: BackgroundJob, err: unknown) => Promise<void> | void;
}

export function startJob(projectId: string, init: JobInit, run: (h: JobHandle) => Promise<{ path?: string } | void>): BackgroundJob {
  const controller = new AbortController();
  const job: BackgroundJob = {
    id: randomUUID().slice(0, 8),
    kind: init.kind,
    label: init.label,
    detail: init.detail ?? '',
    status: 'running',
    step: init.step ?? 'Starting',
    startedAt: new Date().toISOString(),
    endedAt: null,
    done: null,
    total: null,
    calls: 0,
    active: [],
    cancellable: init.cancellable ?? true,
    cancelling: false,
    path: null,
    error: null,
  };
  const handle: JobHandle = {
    id: job.id,
    signal: controller.signal,
    step: (text) => {
      job.step = text;
    },
    progress: (done, total) => {
      job.done = done;
      job.total = total;
    },
    call: (c) => {
      const active: ActiveCall = { ...c, since: new Date().toISOString() };
      job.active.push(active);
      return () => {
        job.active = job.active.filter((a) => a !== active);
        job.calls += 1;
      };
    },
  };
  const list = entries(projectId);
  let settle = () => {};
  const ended = new Promise<void>((r) => {
    settle = r;
  });
  list.unshift({ job, controller, ended });
  // A sleeping computer drops every call in flight; stay awake until the job ends.
  const release = keepAwake(`${init.kind}: ${init.label}`);

  // A job outlives whoever started it, so neither it nor its cleanup inherits a lock they hold (concurrency.ts).
  withoutLocks(() => {
    void context
      .run(handle, () => run(handle))
      .then(
        (result) => {
          job.status = 'done';
          job.path = result?.path ?? null;
          return null;
        },
        (err: unknown) => {
          const cancelled = controller.signal.aborted;
          job.status = cancelled ? 'cancelled' : 'failed';
          job.error = cancelled ? null : err instanceof Error ? err.message : String(err);
          if (!cancelled) log.error({ err, projectId, kind: job.kind }, 'Background job failed');
          return err;
        },
      )
      .then(async (err) => {
        job.endedAt = new Date().toISOString();
        release();
        job.active = [];
        job.cancelling = false;
        try {
          await init.onEnd?.(snapshot(job), err);
        } catch (e) {
          log.error({ err: e, projectId, kind: job.kind }, 'Job cleanup failed');
        }
        // Keep every running job and the most recent finished ones.
        const finished = list.filter((e) => e.job.status !== 'running');
        for (const old of finished.slice(KEEP_FINISHED)) list.splice(list.indexOf(old), 1);
        settle();
      });
  });
  return snapshot(job);
}

/**
 * Show work that isn't a model call (a web search) among the job's active calls while it runs.
 * Outside a job it just runs.
 */
export async function trackActivity<T>(what: Omit<ActiveCall, 'since'>, work: () => Promise<T>): Promise<T> {
  const end = context.getStore()?.call(what);
  try {
    return await work();
  } finally {
    end?.();
  }
}

export function listJobs(projectId: string): BackgroundJob[] {
  return entries(projectId).map((e) => snapshot(e.job));
}

export function runningJob(projectId: string, kind: JobKind): BackgroundJob | null {
  const e = entries(projectId).find((x) => x.job.kind === kind && x.job.status === 'running');
  return e ? snapshot(e.job) : null;
}

export function latestJob(projectId: string, kind: JobKind): BackgroundJob | null {
  const e = entries(projectId).find((x) => x.job.kind === kind);
  return e ? snapshot(e.job) : null;
}

/** Stop a job: calls in flight are aborted, and nothing new starts. */
export function cancelJob(projectId: string, id: string): BackgroundJob | null {
  const e = entries(projectId).find((x) => x.job.id === id);
  if (!e || e.job.status !== 'running' || !e.job.cancellable) return null;
  e.job.cancelling = true;
  e.job.step = 'Cancelling';
  e.controller.abort(new JobCancelledError());
  return snapshot(e.job);
}

/** Wait until a job has ended and its cleanup has run; at once for a job that isn't known. */
export async function jobEnded(projectId: string, id: string): Promise<void> {
  await entries(projectId).find((x) => x.job.id === id)?.ended;
}

/** The job the current code runs in, if any. */
export function currentJob(): JobHandle | undefined {
  return context.getStore();
}

/** Throws if the current job was cancelled; call before starting costly work. */
export function checkCancelled(): void {
  if (currentJob()?.signal.aborted) throw new JobCancelledError();
}
