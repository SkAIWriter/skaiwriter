import { randomUUID } from 'node:crypto';
import { DEFAULT_ALERT_USD, DEFAULT_CAP_USD, type ProjectFields, type ProjectMeta, type WorkspaceNode } from '@skai/shared';
import { copyTree, joinPath, normalizePath, StoragePathError, type StorageService } from '../storage/types';
import { AGENT_TEMPLATES } from '../agents/templates';
import { agentPath, renderAgentFile } from '../agents/definitions';
import { AUTHORIZATIONS_TEMPLATE } from './content';
import { ASSISTANT_DIR, AUTHOR_DIR, AUTHORIZATIONS_FILE, OUTPUT_DIR, PENDING_CHANGESET, PROJECT_FOLDERS, PROJECT_META_FILE, REGRESSION_DIR } from './folders';
import { coachingPath, parseAgentFile } from '../agents/definitions';
import { ProjectStore } from './projectStore';
import { projectGitHubFlag } from './github';


export class WorkspaceError extends Error {}

/** The tree of folders and projects under the projects root. */
export class Workspace {
  constructor(private readonly storage: StorageService) {}

  project(id: string): ProjectStore {
    return new ProjectStore(this.storage, normalizePath(id));
  }

  async isProject(path: string): Promise<boolean> {
    return this.storage.exists(joinPath(path, PROJECT_META_FILE));
  }

  /** A line about a project for the chooser; a project that can't be read still lists. */
  private async summarize(path: string): Promise<WorkspaceNode['summary']> {
    try {
      const store = this.project(path);
      const meta = await store.readMeta();
      const pending = await store.readOptional(PENDING_CHANGESET);
      const intents = pending ? ((JSON.parse(pending) as { intents?: { dropped?: boolean }[] }).intents ?? []).filter((i) => !i.dropped).length : 0;
      return {
        latestVersion: await store.latestVersion(),
        workingTitle: meta.fields.workingTitle ?? '',
        format: meta.fields.targetFormat ?? '',
        pending: intents,
        lastWorkedAt: await store.lastAuthorInputAt(),
        github: await projectGitHubFlag(store),
      };
    } catch {
      return undefined;
    }
  }

  async tree(path = ''): Promise<WorkspaceNode[]> {
    // Hidden folders are the app's own (a project being opened from GitHub) or the system's.
    const dirs = (await this.storage.list(path)).filter((e) => e.kind === 'dir' && !e.name.startsWith('.'));
    // At once, not in turn: a summary may ask GitHub whether there is a newer version.
    return Promise.all(
      dirs.map(async (entry): Promise<WorkspaceNode> => {
        const child = joinPath(path, entry.name);
        if (await this.isProject(child)) return { kind: 'project', name: entry.name, path: child, children: [], summary: await this.summarize(child) };
        return { kind: 'folder', name: entry.name, path: child, children: await this.tree(child) };
      }),
    );
  }

  private async assertInsideFolder(parent: string): Promise<void> {
    const parts = normalizePath(parent).split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      if (await this.isProject(parts.slice(0, i).join('/'))) {
        throw new WorkspaceError('Folders and projects cannot be created inside a project');
      }
    }
  }

  private static safeName(name: string): string {
    const clean = name.trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ');
    if (!clean || clean.startsWith('.')) throw new StoragePathError(`Not a usable name: "${name}"`);
    return clean;
  }

  async createFolder(parent: string, name: string): Promise<string> {
    await this.assertInsideFolder(parent);
    const path = joinPath(parent, Workspace.safeName(name));
    if (await this.storage.exists(path)) throw new WorkspaceError(`"${path}" already exists`);
    await this.storage.makeDir(path);
    return path;
  }

  /**
   * Create a project. Every field may be blank, including the name (spec §3);
   * a blank name gets a dated placeholder folder name.
   */
  async createProject(parent: string, fields: ProjectFields): Promise<string> {
    await this.assertInsideFolder(parent);
    const path = await this.freePath(parent, fields.workingTitle?.trim() || `Untitled ${new Date().toISOString().slice(0, 10)}`);

    for (const folder of PROJECT_FOLDERS) await this.storage.makeDir(joinPath(path, folder));
    const store = this.project(path);
    const meta: ProjectMeta = {
      createdAt: new Date().toISOString(),
      fields: Object.fromEntries(Object.entries(fields).filter(([, v]) => v.trim())),
      extraRequiredFields: {},
      budget: { alertUsd: DEFAULT_ALERT_USD, capUsd: DEFAULT_CAP_USD },
    };
    await store.writeMeta(meta);
    if (Object.keys(meta.fields).length) {
      await store.recordAuthorInput('fields', 'new-project', `${JSON.stringify(meta.fields, null, 2)}\n`, 'json');
    }
    for (const t of AGENT_TEMPLATES) await store.writeAssistant(agentPath(t.config.name), renderAgentFile(t.config, t.prompt));
    await store.writeAssistant(AUTHORIZATIONS_FILE, AUTHORIZATIONS_TEMPLATE);
    return path;
  }

  /** Every project's id, in every folder. */
  async projectIds(path = ''): Promise<string[]> {
    const ids: string[] = [];
    for (const entry of await this.storage.list(path)) {
      if (entry.kind !== 'dir' || entry.name.startsWith('.')) continue;
      const child = joinPath(path, entry.name);
      if (await this.isProject(child)) ids.push(child);
      else ids.push(...(await this.projectIds(child)));
    }
    return ids;
  }

  /** A hidden, empty folder in `parent` for a project still arriving (opened from GitHub); `placeProject` names it. */
  async stagingFolder(parent: string): Promise<string> {
    await this.assertInsideFolder(parent);
    const path = joinPath(parent, `.opening-${randomUUID().slice(0, 8)}`);
    await this.storage.makeDir(path);
    return path;
  }

  /** Give a staged project its name, beside the others in its folder, and make sure it has the four project folders. */
  async placeProject(staged: string, name: string): Promise<string> {
    if (!(await this.isProject(staged))) throw new WorkspaceError('That is not a SkAIWriter project: it has no project.json at the top.');
    const parent = staged.split('/').slice(0, -1).join('/');
    const path = await this.freePath(parent, name);
    await this.storage.move(staged, path);
    // Git keeps no empty folders, so one a project had empty comes back missing.
    for (const folder of PROJECT_FOLDERS) await this.storage.makeDir(joinPath(path, folder));
    return path;
  }

  /** Throw away a staged project that did not arrive whole. */
  async discardStaged(staged: string): Promise<void> {
    if (!staged.split('/').pop()?.startsWith('.opening-')) throw new WorkspaceError(`Not a staged project: ${staged}`);
    await this.storage.remove(staged);
  }

  private async freePath(parent: string, base: string): Promise<string> {
    let path = joinPath(parent, Workspace.safeName(base));
    for (let i = 2; await this.storage.exists(path); i++) path = joinPath(parent, `${Workspace.safeName(base)} ${i}`);
    return path;
  }

  /**
   * Clone a project to continue it separately (spec §3). It carries the
   * author's input, sauce, agents with their coaching, and every version.
   * The trace starts empty, so the cost meter starts at zero (§14.1 #16).
   */
  async cloneProject(sourceId: string, name: string): Promise<string> {
    const source = normalizePath(sourceId);
    if (!(await this.isProject(source))) throw new WorkspaceError(`No project "${source}"`);
    const parent = source.split('/').slice(0, -1).join('/');
    const sourceStore = this.project(source);
    const meta = await sourceStore.readMeta();
    const path = await this.freePath(parent, name.trim() || `${source.split('/').pop() ?? 'Project'} (clone)`);

    for (const folder of PROJECT_FOLDERS) await this.storage.makeDir(joinPath(path, folder));
    for (const folder of [AUTHOR_DIR, ASSISTANT_DIR, OUTPUT_DIR]) {
      await copyTree(this.storage, joinPath(source, folder), joinPath(path, folder));
    }
    await this.project(path).writeMeta({ ...meta, createdAt: new Date().toISOString(), clonedFrom: source });
    return path;
  }

  /** Give a project a new name in the same folder. Returns its new path. */
  async renameProject(id: string, name: string): Promise<string> {
    const source = normalizePath(id);
    if (!(await this.isProject(source))) throw new WorkspaceError(`No project "${source}"`);
    const parent = source.split('/').slice(0, -1).join('/');
    const path = joinPath(parent, Workspace.safeName(name));
    if (path === source) return path;
    if (path.toLowerCase() !== source.toLowerCase() && (await this.storage.exists(path))) throw new WorkspaceError(`"${path}" already exists`);
    await this.storage.move(source, path);
    return path;
  }

  /**
   * Bring agents in from another project as copies with their coaching and
   * regression cases; coaching one afterwards does not change the other
   * (spec §8.6, §14.1 #11). Returns the names they got here.
   */
  async importAgents(targetId: string, sourceId: string, names: string[]): Promise<string[]> {
    const source = this.project(sourceId);
    const target = this.project(targetId);
    if (!(await this.isProject(sourceId))) throw new WorkspaceError(`No project "${sourceId}"`);
    const imported: string[] = [];
    for (const name of names) {
      const text = await source.readOptional(agentPath(name));
      if (text === null) throw new WorkspaceError(`"${sourceId}" has no agent "${name}"`);
      const def = parseAgentFile(agentPath(name), text);
      let newName = name;
      for (let i = 2; await target.exists(agentPath(newName)); i++) newName = `${name}-${i}`;
      const { prompt, path: _path, ...config } = def;
      await target.writeAssistant(agentPath(newName), renderAgentFile({ ...config, name: newName, importedFrom: `${sourceId}/${name}` }, prompt));
      const coaching = await source.readOptional(coachingPath(name));
      if (coaching !== null) await target.writeAssistant(coachingPath(newName), coaching);
      const casesDir = `${REGRESSION_DIR}/${name}/cases`;
      for (const file of await source.listFiles(casesDir)) {
        await target.writeAssistant(`${REGRESSION_DIR}/${newName}/cases/${file.split('/').pop() ?? ''}`, await source.read(file));
      }
      imported.push(newName);
    }
    return imported;
  }
}
