import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useRefreshOnChange } from '../lib/followChanges';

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
