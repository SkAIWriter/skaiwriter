import { describe, expect, it } from 'vitest';
import { mapLimit } from '../concurrency';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('several at a time', () => {
  it('keeps the order of the results', async () => {
    expect(await mapLimit([30, 1, 10], 2, async (ms) => (await pause(ms), ms))).toEqual([30, 1, 10]);
  });

  it('starts nothing after a failure, and fails only when what was running has ended', async () => {
    const started: number[] = [];
    const ended: number[] = [];
    const run = mapLimit([0, 1, 2, 3, 4, 5], 2, async (i) => {
      started.push(i);
      await pause(i === 0 ? 1 : 15);
      if (i === 0) throw new Error('down');
      ended.push(i);
    });
    await expect(run).rejects.toThrow('down');
    expect([started, ended]).toEqual([[0, 1], [1]]);
    await pause(20);
    expect(started).toEqual([0, 1]);
  });
});
