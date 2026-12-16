/**
 * Every read or write of project files goes through this interface (spec §4).
 * Paths are relative POSIX paths under the storage root. No implementation may
 * assume a local file system is behind it.
 */
export interface StorageEntry {
  name: string;
  kind: 'file' | 'dir';
}

export interface StorageService {
  readonly description: string;
  read(path: string): Promise<string>;
  /** Returns null when the file does not exist. */
  readOptional(path: string): Promise<string | null>;
  write(path: string, content: string): Promise<void>;
  /** Fails if the file already exists. */
  create(path: string, content: string): Promise<void>;
  append(path: string, content: string): Promise<void>;
  readBytes(path: string): Promise<Uint8Array>;
  /** Fails if the file already exists. */
  createBytes(path: string, data: Uint8Array): Promise<void>;
  writeBytes(path: string, data: Uint8Array): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Immediate children of a directory; empty when it does not exist. */
  list(path: string): Promise<StorageEntry[]>;
  makeDir(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Move a file or folder. Fails if the target exists, unless it is the same entry under another letter case. */
  move(from: string, to: string): Promise<void>;
  /**
   * The folder on this computer that holds `path`, for the few tools that need real files
   * (git); null when this storage is not a local folder, and those tools are then not offered.
   */
  localPath(path: string): string | null;
}

export class StoragePathError extends Error {}
export class StorageNotFoundError extends Error {}
export class StorageExistsError extends Error {}

export function normalizePath(p: string): string {
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s && s !== '.');
  if (parts.some((s) => s === '..')) throw new StoragePathError(`Path may not contain "..": ${p}`);
  return parts.join('/');
}

export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter(Boolean).join('/'));
}

/** Copy every file under `from` to the same relative place under `to`. Fails on any existing target. */
export async function copyTree(storage: StorageService, from: string, to: string): Promise<number> {
  let count = 0;
  for (const entry of await storage.list(from)) {
    const src = joinPath(from, entry.name);
    const dst = joinPath(to, entry.name);
    if (entry.kind === 'dir') {
      await storage.makeDir(dst);
      count += await copyTree(storage, src, dst);
    } else {
      await storage.createBytes(dst, await storage.readBytes(src));
      count += 1;
    }
  }
  return count;
}
