import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  normalizePath,
  StorageExistsError,
  StorageNotFoundError,
  type StorageEntry,
  type StorageService,
} from './types';

function isErrno(err: unknown, code: string): boolean {
  return err instanceof Error && 'code' in err && err.code === code;
}

/** The first storage implementation: a directory on the local file system. */
export class LocalFsStorage implements StorageService {
  readonly description: string;

  constructor(private readonly root: string) {
    this.description = root;
  }

  localPath(p: string): string {
    return this.abs(p);
  }

  private abs(p: string): string {
    return path.join(this.root, ...normalizePath(p).split('/'));
  }

  async read(p: string): Promise<string> {
    const value = await this.readOptional(p);
    if (value === null) throw new StorageNotFoundError(`Not found: ${p}`);
    return value;
  }

  async readOptional(p: string): Promise<string | null> {
    try {
      return await fs.readFile(this.abs(p), 'utf8');
    } catch (err) {
      if (isErrno(err, 'ENOENT') || isErrno(err, 'EISDIR')) return null;
      throw err;
    }
  }

  async write(p: string, content: string): Promise<void> {
    const target = this.abs(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    // Unique per write: two writes of the same file at once must not share a temp file.
    const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await fs.writeFile(tmp, content, 'utf8');
    await fs.rename(tmp, target);
  }

  async create(p: string, content: string): Promise<void> {
    const target = this.abs(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.writeFile(target, content, { encoding: 'utf8', flag: 'wx' });
    } catch (err) {
      if (isErrno(err, 'EEXIST')) throw new StorageExistsError(`Already exists: ${p}`);
      throw err;
    }
  }

  async append(p: string, content: string): Promise<void> {
    const target = this.abs(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.appendFile(target, content, 'utf8');
  }

  async readBytes(p: string): Promise<Uint8Array> {
    try {
      return new Uint8Array(await fs.readFile(this.abs(p)));
    } catch (err) {
      if (isErrno(err, 'ENOENT')) throw new StorageNotFoundError(`Not found: ${p}`);
      throw err;
    }
  }

  async createBytes(p: string, data: Uint8Array): Promise<void> {
    const target = this.abs(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    try {
      await fs.writeFile(target, data, { flag: 'wx' });
    } catch (err) {
      if (isErrno(err, 'EEXIST')) throw new StorageExistsError(`Already exists: ${p}`);
      throw err;
    }
  }

  async writeBytes(p: string, data: Uint8Array): Promise<void> {
    const target = this.abs(p);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, data);
  }

  async exists(p: string): Promise<boolean> {
    try {
      await fs.stat(this.abs(p));
      return true;
    } catch (err) {
      if (isErrno(err, 'ENOENT')) return false;
      throw err;
    }
  }

  async list(p: string): Promise<StorageEntry[]> {
    try {
      const entries = await fs.readdir(this.abs(p), { withFileTypes: true });
      return entries
        .filter((e) => !e.name.startsWith('.') && !e.name.endsWith('.tmp'))
        .map((e): StorageEntry => ({ name: e.name, kind: e.isDirectory() ? 'dir' : 'file' }))
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));
    } catch (err) {
      if (isErrno(err, 'ENOENT')) return [];
      throw err;
    }
  }

  async makeDir(p: string): Promise<void> {
    await fs.mkdir(this.abs(p), { recursive: true });
  }

  async remove(p: string): Promise<void> {
    await fs.rm(this.abs(p), { recursive: true, force: true });
  }

  async move(from: string, to: string): Promise<void> {
    const src = this.abs(from);
    const dst = this.abs(to);
    // On a case-insensitive disk a new letter case finds the source itself at the target.
    const sameEntry = src.toLowerCase() === dst.toLowerCase();
    if (!sameEntry && (await this.exists(to))) throw new StorageExistsError(`Already exists: ${to}`);
    await fs.mkdir(path.dirname(dst), { recursive: true });
    await fs.rename(src, dst);
  }
}
