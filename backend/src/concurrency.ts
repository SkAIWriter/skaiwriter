import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Run `fn` over `items`, at most `limit` at a time, keeping the results in order. After a failure
 * nothing new starts, and the failure is thrown once what was already running has ended: work must
 * not go on, and be paid for, behind a job that says it stopped.
 */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  const failures: unknown[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length && !failures.length) {
        const i = next++;
        try {
          results[i] = await fn(items[i] as T, i);
        } catch (err) {
          failures.push(err);
        }
      }
    }),
  );
  if (failures.length) throw failures[0];
  return results;
}

const held = new AsyncLocalStorage<ReadonlySet<string>>();
const tails = new Map<string, Promise<void>>();

/**
 * Run `fn` while holding the lock named `key`: callers with the same key run one at a time, in
 * order. Re-entrant: code already holding the lock (in the same async flow) runs straight
 * through. For read-modify-write of one file, so two writers can't lose each other's change.
 */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const mine = held.getStore();
  if (mine?.has(key)) return fn();
  const before = tails.get(key) ?? Promise.resolve();
  let release = () => {};
  const done = new Promise<void>((r) => {
    release = r;
  });
  const tail = before.then(() => done);
  tails.set(key, tail);
  await before;
  try {
    return await held.run(new Set([...(mine ?? []), key]), fn);
  } finally {
    release();
    if (tails.get(key) === tail) tails.delete(key);
  }
}

/** Run `fn` holding no lock, e.g. background work started by code that holds one, which must not inherit it. */
export function withoutLocks<T>(fn: () => T): T {
  return held.exit(fn);
}
