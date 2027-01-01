import { useCallback, useSyncExternalStore } from 'react';
import { versionName, type UnsavedTexts } from '@skai/shared';

/** Where a version's draft files are. */
export const draftFolder = (version: number) => `output/${versionName(version)}/draft`;

/** Where a document of an older version would be in the current one, by its name; null for any other file. */
export function currentPathOf(path: string, latestVersion: number): string | null {
  const m = /^output\/v(\d{4,})\/draft\/(.+\.(?:md|txt))$/.exec(path);
  return m && Number(m[1]) < latestVersion ? `${draftFolder(latestVersion)}/${m[2]}` : null;
}

/**
 * Unsaved editor text, kept per project and file in this browser, so moving to another
 * file (or reloading) never loses typing. It is a per-viewer convenience: the server
 * only sees text when the author saves it. Storage can be unavailable (private windows),
 * so every access is guarded and the editor still works without it.
 */
const PREFIX = 'skai:unsaved:';
const listeners = new Set<() => void>();
const key = (pid: string, path: string) => `${PREFIX}${pid}:${path}`;

function notify(): void {
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function readUnsaved(pid: string, path: string): string | null {
  try {
    return localStorage.getItem(key(pid, path));
  } catch {
    return null;
  }
}

export function writeUnsaved(pid: string, path: string, text: string | null): void {
  try {
    if (text === null) localStorage.removeItem(key(pid, path));
    else localStorage.setItem(key(pid, path), text);
  } catch {
    // Without storage the text lives only while the file is open.
  }
  notify();
}

/** Files got new paths, all at once: their unsaved text moves with them. Read whole first, since two files can swap. */
export function moveUnsavedFiles(pid: string, moves: { from: string; to: string }[]): void {
  const texts = moves.map((m) => ({ to: m.to, text: readUnsaved(pid, m.from) }));
  for (const m of moves) writeUnsaved(pid, m.from, null);
  for (const t of texts) if (t.text !== null) writeUnsaved(pid, t.to, t.text);
}

/** A renamed project has a new id: its unsaved text moves with it. */
export function moveUnsaved(fromPid: string, toPid: string): void {
  try {
    const start = `${PREFIX}${fromPid}:`;
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(start)) keys.push(k);
    }
    for (const k of keys) {
      const text = localStorage.getItem(k);
      if (text !== null) localStorage.setItem(key(toPid, k.slice(start.length)), text);
      localStorage.removeItem(k);
    }
  } catch {
    // Without storage there is nothing to move.
  }
  notify();
}

function unsavedList(pid: string): string {
  try {
    const start = `${PREFIX}${pid}:`;
    const paths: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(start)) paths.push(k.slice(start.length));
    }
    return paths.sort().join('\n');
  } catch {
    return '';
  }
}

/** Every unsaved text in this project, by file. */
export function unsavedTexts(pid: string): UnsavedTexts {
  const paths = unsavedList(pid).split('\n').filter(Boolean);
  return Object.fromEntries(paths.map((path) => [path, readUnsaved(pid, path) ?? '']));
}

/** Paths in this project with unsaved text, for the file tree. */
export function useUnsavedPaths(pid: string): Set<string> {
  const list = useSyncExternalStore(subscribe, useCallback(() => unsavedList(pid), [pid]));
  return new Set(list ? list.split('\n') : []);
}
