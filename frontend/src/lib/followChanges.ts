import { useEffect, useRef } from 'react';

/**
 * Call `refresh` whenever `value` changes after it is first known. The file tree is loaded once
 * and refreshed only after actions that change files; accepting a merge saves a version from a
 * background job, so the tree must follow the project's latest version. On 2026-12-13 Project N's
 * sidebar showed "No draft yet" after v0009 was accepted, until the page was reloaded.
 */
export function useRefreshOnChange(value: unknown, refresh: () => unknown): void {
  const seen = useRef<unknown>(undefined);
  useEffect(() => {
    if (value === undefined) return;
    const before = seen.current;
    seen.current = value;
    if (before !== undefined && before !== value) void refresh();
  }, [value, refresh]);
}
