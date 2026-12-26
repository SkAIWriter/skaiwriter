import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { MergeRecord } from '@skai/shared';
import { useMergeSaved, useRefreshOnChange } from '../lib/followChanges';
import { APPROVING, CONFIGURING, NOT_MERGING, RUNNING } from './mergeSamples';

describe('the file tree follows the latest version', () => {
  it('refreshes when the version changes, not when it is first known or stays the same', () => {
    const refresh = vi.fn();
    const { rerender } = renderHook(({ v }: { v: number | undefined }) => useRefreshOnChange(v, refresh), { initialProps: { v: undefined as number | undefined } });
    rerender({ v: 8 });
    rerender({ v: 8 });
    expect(refresh).not.toHaveBeenCalled();
    // A merge is accepted: v0009 is saved, and the tree must load it.
    rerender({ v: 9 });
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('a merge that ends with a version saved', () => {
  const at = (record: MergeRecord, latestVersion: number): MergeRecord => ({ ...record, latestVersion });
  /** How many times the author is told, after the project is seen in each of these states in turn. */
  function told(...seen: [string, MergeRecord | undefined][]): number {
    const onSaved = vi.fn();
    const { rerender } = renderHook(({ s }: { s: [string, MergeRecord | undefined] }) => useMergeSaved(s[0], s[1], onSaved), { initialProps: { s: ['p', undefined] as [string, MergeRecord | undefined] } });
    for (const s of seen) rerender({ s });
    return onSaved.mock.calls.length;
  }

  it('is told once, also when intents wait for the next merge or a poll lands before the merge is closed', () => {
    expect(told(['p', at(APPROVING, 3)], ['p', at(RUNNING, 3)], ['p', at(NOT_MERGING, 4)], ['p', at(NOT_MERGING, 4)])).toBe(1);
    expect(told(['p', at(APPROVING, 3)], ['p', at(CONFIGURING, 4)])).toBe(1);
    expect(told(['p', at(RUNNING, 3)], ['p', at(RUNNING, 4)], ['p', at(NOT_MERGING, 4)])).toBe(1);
  });

  it('is not told of an abandoned merge, a project just opened, or another project', () => {
    expect(told(['p', at(APPROVING, 3)], ['p', at(CONFIGURING, 3)])).toBe(0);
    expect(told(['p', at(NOT_MERGING, 4)])).toBe(0);
    expect(told(['p', at(RUNNING, 3)], ['q', undefined], ['q', at(NOT_MERGING, 9)])).toBe(0);
  });
});
