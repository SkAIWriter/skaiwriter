import { useEffect, useRef } from 'react';
import type { MergeRecord } from '@skai/shared';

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

/**
 * Call `onSaved` once when a merge ends with a new version saved, whether the author accepted it or
 * it accepted by itself. An abandoned merge saves no version, so it doesn't count. The version is
 * compared with the one the merge began on, not the last poll's: a poll can land after the version
 * is saved and before the merge is closed.
 */
export function useMergeSaved(pid: string, record: MergeRecord | undefined, onSaved: (record: MergeRecord) => void): void {
  const open = useRef<{ pid: string; from: number } | null>(null);
  useEffect(() => {
    if (open.current?.pid !== pid) open.current = null;
    if (!record) return;
    if (record.state !== 'not_merging' && record.state !== 'configuring') {
      open.current ??= { pid, from: record.latestVersion };
      return;
    }
    const from = open.current?.from;
    open.current = null;
    if (from !== undefined && record.latestVersion > from) onSaved(record);
  }, [pid, record, onSaved]);
}
