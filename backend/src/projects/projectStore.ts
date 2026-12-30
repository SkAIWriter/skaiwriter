import type { CanvasEditMode } from '@skai/shared';
import { ProjectMetaSchema, type ProjectFileNode, type ProjectMeta } from '@skai/shared';
import { copyTree, joinPath, normalizePath, StorageExistsError, type StorageService } from '../storage/types';
import {
  AGENTS_DIR,
  COACHING_DIR,
  ASSISTANT_DIR,
  AUTHOR_DIR,
  AUTHORIZATIONS_FILE,
  KEEP_EXACT_DIR,
  PRONUNCIATION_FILE,
  IMAGE_STYLE_FILE,
  PDF_PROFILES_DIR,
  PENDING_CHANGESET,
  SPANS_FILE,
  DERIVED_DIR,
  OUTPUT_DIR,
  parseVersionDir,
  PROJECT_FOLDERS,
  PROJECT_META_FILE,
  SAUCE_DIR,
  SNAPSHOT_CONTENTS,
  SNAPSHOTS_DIR,
  TRACE_DIR,
  VERSION_DRAFT,
  versionDir,
  coverDir,
  COVER_VERSIONS_DIR,
  isAppRootEntry,
  type ShareFile,
} from './folders';

export class FolderRuleError extends Error {}

/**
 * How a canvas save of a given file is handled: 'intent' (sauce and draft change only
 * through a change-set), 'direct' (agent definitions and authorizations), or 'read-only'.
 */
export type { CanvasEditMode } from '@skai/shared';

export function canvasEditMode(path: string): CanvasEditMode {
  const p = normalizePath(path);
  if (p.startsWith(`${SAUCE_DIR}/`)) return 'intent';
  if (p.startsWith(`${OUTPUT_DIR}/`) && p.split('/')[2] === VERSION_DRAFT) return 'intent';
  if (p.startsWith(`${AGENTS_DIR}/`) || p.startsWith(`${COACHING_DIR}/`) || p.startsWith(`${KEEP_EXACT_DIR}/`) || p === AUTHORIZATIONS_FILE || p === PRONUNCIATION_FILE || p === IMAGE_STYLE_FILE || p.startsWith(`${PDF_PROFILES_DIR}/`)) return 'direct';
  return 'read-only';
}

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

/** The time a `stamp()` at the start of a file name stands for, or null. */
export function stampTime(name: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(name);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z` : null;
}

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'note'
  );
}

/**
 * One project's files, with the folder rules of spec §4 enforced:
 * author/ and trace/ are append-only, version folders are written once,
 * and assistant/ is the Producer's to structure.
 */
export class ProjectStore {
  constructor(
    private readonly storage: StorageService,
    readonly projectId: string,
  ) {}

  private p(rel: string): string {
    return joinPath(this.projectId, rel);
  }

  /** The project's folder on this computer, or null when storage is not local (then GitHub saving is not offered). */
  localDir(): string | null {
    return this.storage.localPath(this.projectId);
  }

  /** Make sure the four project folders exist (git keeps no empty folders, so one can come back missing). */
  async ensureFolders(): Promise<void> {
    for (const folder of PROJECT_FOLDERS) await this.storage.makeDir(this.p(folder));
  }

  /** Rewrite one of the files a GitHub save keeps at the project's root (README.md, .gitignore). */
  writeShareFile(name: ShareFile, content: string): Promise<void> {
    return this.storage.write(this.p(name), content);
  }

  read(rel: string): Promise<string> {
    return this.storage.read(this.p(rel));
  }

  readOptional(rel: string): Promise<string | null> {
    return this.storage.readOptional(this.p(rel));
  }

  exists(rel: string): Promise<boolean> {
    return this.storage.exists(this.p(rel));
  }

  list(rel: string) {
    return this.storage.list(this.p(rel));
  }

  /** All files under a folder, as project-relative paths. */
  /** Intents waiting for a merge (not dropped). */
  async pendingIntentCount(): Promise<number> {
    const pending = await this.readOptional(PENDING_CHANGESET);
    return pending ? ((JSON.parse(pending) as { intents?: { dropped?: boolean }[] }).intents ?? []).filter((i) => !i.dropped).length : 0;
  }

  /** When the author last added anything (a message, an edit, an upload): the newest input in author/. */
  async lastAuthorInputAt(): Promise<string | null> {
    let latest: string | null = null;
    for (const file of await this.listFiles(AUTHOR_DIR)) {
      const at = stampTime(file.split('/').pop() ?? '');
      if (at && (!latest || at > latest)) latest = at;
    }
    return latest;
  }

  async listFiles(rel: string): Promise<string[]> {
    const out: string[] = [];
    for (const entry of await this.storage.list(this.p(rel))) {
      const child = joinPath(rel, entry.name);
      if (entry.kind === 'dir') out.push(...(await this.listFiles(child)));
      else out.push(child);
    }
    return out;
  }

  async tree(rel = ''): Promise<ProjectFileNode[]> {
    const nodes: ProjectFileNode[] = [];
    for (const entry of await this.storage.list(this.p(rel))) {
      if (!rel && isAppRootEntry(entry.name)) continue;
      const child = joinPath(rel, entry.name);
      nodes.push({
        name: entry.name,
        path: child,
        kind: entry.kind,
        children: entry.kind === 'dir' ? await this.tree(child) : [],
      });
    }
    return nodes;
  }

  /* ---------- project.json ---------- */

  async readMeta(): Promise<ProjectMeta> {
    return ProjectMetaSchema.parse(JSON.parse(await this.read(PROJECT_META_FILE)));
  }

  writeMeta(meta: ProjectMeta): Promise<void> {
    return this.storage.write(this.p(PROJECT_META_FILE), `${JSON.stringify(meta, null, 2)}\n`);
  }

  /* ---------- assistant/ ---------- */

  async writeAssistant(rel: string, content: string): Promise<void> {
    const p = normalizePath(rel);
    if (!p.startsWith(`${ASSISTANT_DIR}/`)) {
      throw new FolderRuleError(`Only files in ${ASSISTANT_DIR}/ may be rewritten: ${rel}`);
    }
    return this.storage.write(this.p(p), content);
  }

  async writeAssistantBytes(rel: string, data: Uint8Array): Promise<void> {
    const p = normalizePath(rel);
    if (!p.startsWith(`${ASSISTANT_DIR}/`)) throw new FolderRuleError(`Not an assistant file: ${rel}`);
    return this.storage.writeBytes(this.p(p), data);
  }

  async appendAssistant(rel: string, content: string): Promise<void> {
    const p = normalizePath(rel);
    if (!p.startsWith(`${ASSISTANT_DIR}/`)) throw new FolderRuleError(`Not an assistant file: ${rel}`);
    return this.storage.append(this.p(p), content);
  }

  async removeAssistant(rel: string): Promise<void> {
    const p = normalizePath(rel);
    if (!p.startsWith(`${ASSISTANT_DIR}/`)) throw new FolderRuleError(`Not an assistant file: ${rel}`);
    return this.storage.remove(this.p(p));
  }

  /* ---------- author/ (append-only audit trail) ---------- */

  /**
   * Record something the human provided. Always a new file; nothing in
   * author/ is ever changed or deleted. Returns the project-relative path.
   */
  async recordAuthorInput(kind: 'chat' | 'edits' | 'uploads' | 'fields' | 'voice' | 'images' | 'builds' | 'covers' | 'sequel', label: string, content: string, ext = 'md'): Promise<string> {
    const base = `${AUTHOR_DIR}/${kind}/${stamp()}-${slug(label)}`;
    for (let i = 0; ; i++) {
      const rel = `${base}${i ? `-${i}` : ''}.${ext}`;
      try {
        await this.storage.create(this.p(rel), content);
        return rel;
      } catch (err) {
        if (!(err instanceof StorageExistsError)) throw err;
      }
    }
  }

  /* ---------- trace/ (append-only) ---------- */

  async appendTrace(rel: string, line: string): Promise<void> {
    const p = normalizePath(rel);
    if (!p.startsWith(`${TRACE_DIR}/`)) throw new FolderRuleError(`Not a trace file: ${rel}`);
    return this.storage.append(this.p(p), line.endsWith('\n') ? line : `${line}\n`);
  }

  /** The project is the tracer's sink (TraceSink): spans go to trace/spans.jsonl. */
  async appendSpan(json: string): Promise<void> {
    return this.appendTrace(SPANS_FILE, json);
  }

  async readSpans(): Promise<string> {
    return (await this.readOptional(SPANS_FILE)) ?? '';
  }

  /* ---------- output/ (versions are written once) ---------- */

  async latestVersion(): Promise<number> {
    let latest = 0;
    for (const entry of await this.storage.list(this.p(OUTPUT_DIR))) {
      const n = entry.kind === 'dir' ? parseVersionDir(entry.name) : null;
      if (n !== null && n > latest) latest = n;
    }
    return latest;
  }

  /**
   * Write a new version folder, all at once: the files (and any binary ones, such as pictures)
   * go into a staging folder that is then renamed into place, so a crash leaves either no
   * version or the whole of it. Before 2026-12-06 they were written one by one, and a crash
   * mid-commit left a partial version that could never be rewritten (review fault 2). A staging
   * folder left by a crash is cleared first. Fails if the version already exists.
   */
  async writeVersion(n: number, files: Record<string, string>, binary: Record<string, Uint8Array> = {}): Promise<void> {
    await this.writeOnce(versionDir(n), files, binary);
  }

  /** The newest cover version, or 0 (spec §10.5). */
  async latestCover(): Promise<number> {
    let latest = 0;
    for (const entry of await this.storage.list(this.p(COVER_VERSIONS_DIR))) {
      const m = entry.kind === 'dir' ? /^c(\d{4,})$/.exec(entry.name) : null;
      if (m?.[1]) latest = Math.max(latest, Number(m[1]));
    }
    return latest;
  }

  /** Write a cover version folder, all at once and once, like a version. */
  async writeCover(n: number, files: Record<string, string>, binary: Record<string, Uint8Array>): Promise<void> {
    await this.writeOnce(coverDir(n), files, binary);
  }

  private async writeOnce(dir: string, files: Record<string, string>, binary: Record<string, Uint8Array>): Promise<void> {
    if (await this.storage.exists(this.p(dir))) {
      throw new FolderRuleError(`${dir} already exists and may not be changed`);
    }
    const parent = dir.slice(0, dir.lastIndexOf('/'));
    const staging = joinPath(parent, `.incoming-${dir.split('/').pop() ?? 'new'}`);
    await this.storage.remove(this.p(staging));
    for (const [rel, content] of Object.entries(files)) await this.storage.create(this.p(joinPath(staging, rel)), content);
    for (const [rel, data] of Object.entries(binary)) await this.storage.createBytes(this.p(joinPath(staging, rel)), data);
    await this.storage.move(this.p(staging), this.p(dir));
  }

  /* ---------- output/ build files ---------- */

  readBytes(rel: string): Promise<Uint8Array> {
    return this.storage.readBytes(this.p(rel));
  }

  /** A build may be added to a version folder once; nothing already there changes. */
  async addToVersion(n: number, rel: string, data: Uint8Array): Promise<string> {
    const target = joinPath(versionDir(n), rel);
    await this.storage.createBytes(this.p(target), data);
    return target;
  }

  /** Write a derivative. Each is a new file; none is ever updated. */
  async createDerived(label: string, content: string): Promise<string> {
    const rel = `${DERIVED_DIR}/${stamp()}-${slug(label)}.md`;
    await this.storage.create(this.p(rel), content);
    return rel;
  }

  /* ---------- snapshots/ ---------- */

  async listSnapshots(): Promise<string[]> {
    return (await this.storage.list(this.p(SNAPSHOTS_DIR))).filter((e) => e.kind === 'dir').map((e) => e.name).sort().reverse();
  }

  /** Copy the whole project, except snapshots/, into a new snapshot folder. */
  async saveSnapshot(label: string): Promise<string> {
    const name = `${stamp()}-${slug(label || 'snapshot')}`;
    const dir = this.p(joinPath(SNAPSHOTS_DIR, name));
    await this.storage.makeDir(dir);
    for (const entry of await this.storage.list(this.p(''))) {
      if (entry.name === SNAPSHOTS_DIR || isAppRootEntry(entry.name)) continue;
      if (entry.kind === 'dir') {
        await this.storage.makeDir(joinPath(dir, entry.name));
        await copyTree(this.storage, this.p(entry.name), joinPath(dir, entry.name));
      } else {
        await this.storage.createBytes(joinPath(dir, entry.name), await this.storage.readBytes(this.p(entry.name)));
      }
    }
    return name;
  }

  /**
   * Restore a snapshot. The current state is saved first, so a restore never
   * loses work. author/ and trace/ stay as they are: they are append-only
   * histories, and the current ones already contain everything in the snapshot.
   */
  async restoreSnapshot(name: string): Promise<string> {
    const src = joinPath(SNAPSHOTS_DIR, normalizePath(name));
    if (!name || name.includes('/') || !(await this.storage.exists(this.p(src)))) {
      throw new FolderRuleError(`No snapshot named "${name}"`);
    }
    const autoName = await this.saveSnapshot(`before-restore-of-${name.slice(0, 24)}`);
    for (const item of SNAPSHOT_CONTENTS) {
      await this.storage.remove(this.p(item));
      const from = joinPath(src, item);
      if (item === PROJECT_META_FILE) {
        await this.storage.createBytes(this.p(item), await this.storage.readBytes(this.p(from)));
      } else {
        await this.storage.makeDir(this.p(item));
        await copyTree(this.storage, this.p(from), this.p(item));
      }
    }
    for (const folder of PROJECT_FOLDERS) await this.storage.makeDir(this.p(folder));
    return autoName;
  }
}
