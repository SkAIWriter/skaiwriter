import { describe, expect, it } from 'vitest';
import { jobEnded, startJob } from '../projects/jobs';
import { awakeHolds } from '../providers/power';

describe('keeping the computer awake', () => {
  it('holds it awake while a background job runs, and lets go when the job ends', async () => {
    let finish = () => {};
    const done = new Promise<void>((r) => {
      finish = r;
    });
    const before = awakeHolds();
    const job = startJob('awake-test', { kind: 'merge', label: 'test' }, async () => {
      await done;
    });
    expect(awakeHolds()).toBe(before + 1);
    finish();
    await jobEnded('awake-test', job.id);
    expect(awakeHolds()).toBe(before);
  });
});
