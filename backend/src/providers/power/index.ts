import { spawn, type ChildProcess } from 'node:child_process';
import { createLogger } from '../../logger';

const log = createLogger('Power');

/**
 * Keep the computer from sleeping while long work runs. On macOS, `caffeinate` holds the
 * assertions: -i stops idle sleep, -s stops system sleep on mains power, and -w ends it with
 * this process, so a crashed server never keeps the Mac awake. Closing a laptop's lid on
 * battery still sleeps it; nothing here can stop that.
 *
 * Found 2026-12-07: a merge on Project S ran while the Mac went to idle sleep, then
 * lid sleep with brief dark wakes. Every call stalled at the moment it slept, and the merge
 * paused as "The connection keeps dropping" when a call made during a dark wake failed at once.
 *
 * Holds are counted: the first starts caffeinate, the last release stops it.
 */
let holds = 0;
let child: ChildProcess | null = null;

export function keepAwake(why: string): () => void {
  holds += 1;
  if (holds === 1 && process.platform === 'darwin') {
    try {
      child = spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' });
      child.on('error', (err) => {
        log.warn({ err: err.message }, 'Could not keep the computer awake');
        child = null;
      });
      log.info({ why }, 'Keeping the computer awake');
    } catch (err) {
      log.warn({ err: err instanceof Error ? err.message : String(err) }, 'Could not keep the computer awake');
    }
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds === 0 && child) {
      child.kill();
      child = null;
      log.info('The computer may sleep again');
    }
  };
}

/** How many holds are open; for tests. */
export function awakeHolds(): number {
  return holds;
}
