import { afterEach, describe, expect, it } from 'vitest';
import { canvasEditMode, FolderRuleError } from '../projects/projectStore';
import { StorageExistsError, StoragePathError } from '../storage/types';
import { WorkspaceError } from '../projects/workspace';
import { ALL_FIELDS, tempWorkspace } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

describe('project folders', () => {
  it('writes a version all at once: a write that fails leaves no partial version, and a later one succeeds (review fault 2)', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    // A path the storage refuses stops the write halfway, like a crash would.
    await expect(store.writeVersion(1, { 'draft/a.md': 'A\n', '../escape.md': 'x' })).rejects.toThrow();
    expect(await store.latestVersion()).toBe(0);
    expect(await store.exists('output/v0001')).toBe(false);
    await store.writeVersion(1, { 'draft/a.md': 'A\n' }, { 'images/p.png': new Uint8Array([1, 2]) });
    expect(await store.latestVersion()).toBe(1);
    expect(await store.read('output/v0001/draft/a.md')).toBe('A\n');
    expect([...(await store.readBytes('output/v0001/images/p.png'))]).toEqual([1, 2]);
    expect(await store.exists('output/.incoming-v0001')).toBe(false);
  });

  it('survives two writes of the same file at once', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    await Promise.all(['one', 'two', 'three'].map((v) => store.writeAssistant('assistant/same.md', v)));
    expect(['one', 'two', 'three']).toContain(await store.read('assistant/same.md'));
  });

  it('creates the four folders, project.json and the starting agents', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const id = await t.workspace.createProject('', ALL_FIELDS);
    const store = t.workspace.project(id);
    for (const f of ['author', 'assistant', 'output', 'trace']) expect(await store.exists(f)).toBe(true);
    expect((await store.readMeta()).fields.workingTitle).toBe('The Furnace');
    expect(await store.listFiles('assistant/agents')).toEqual([
      'assistant/agents/audience.md',
      'assistant/agents/composer.md',
      'assistant/agents/continuity.md',
      'assistant/agents/designer.md',
      'assistant/agents/drafter-claude.md',
      'assistant/agents/drafter-gemini.md',
      'assistant/agents/drafter-gpt.md',
      'assistant/agents/drafter-grok.md',
      'assistant/agents/drafter.md',
      'assistant/agents/fact-checker.md',
      'assistant/agents/maverick.md',
      'assistant/agents/producer.md',
      'assistant/agents/proofreader.md',
      'assistant/agents/viewpoint.md',
      'assistant/agents/voice.md',
    ]);
    // The fields the author typed are kept in author/.
    expect((await store.listFiles('author/fields')).length).toBe(1);
  });

  it('allows a project with every field blank', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const id = await t.workspace.createProject('', {});
    expect(id).toMatch(/^Untitled /);
    expect((await t.workspace.project(id).readMeta()).fields).toEqual({});
  });

  it('never rewrites anything in author/', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', {}));
    const a = await store.recordAuthorInput('chat', 'same label', 'one');
    const b = await store.recordAuthorInput('chat', 'same label', 'two');
    expect(a).not.toBe(b);
    expect(await store.read(a)).toBe('one');
    await expect(store.writeAssistant(a, 'changed')).rejects.toBeInstanceOf(FolderRuleError);
    await expect(t.storage.create(`${store.projectId}/${a}`, 'x')).rejects.toBeInstanceOf(StorageExistsError);
  });

  it('writes a version folder once and never again', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', {}));
    await store.writeVersion(1, { 'draft/a.md': 'A' });
    expect(await store.latestVersion()).toBe(1);
    await expect(store.writeVersion(1, { 'draft/a.md': 'B' })).rejects.toBeInstanceOf(FolderRuleError);
    expect(await store.read('output/v0001/draft/a.md')).toBe('A');
  });

  it('only appends to trace/', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', {}));
    await store.appendTrace('trace/spans.jsonl', '{"a":1}');
    await store.appendTrace('trace/spans.jsonl', '{"a":2}');
    expect(await store.read('trace/spans.jsonl')).toBe('{"a":1}\n{"a":2}\n');
    await expect(store.appendTrace('assistant/x', 'y')).rejects.toBeInstanceOf(FolderRuleError);
  });

  it('rejects paths that climb out of the root', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    await expect(t.storage.read('../etc/passwd')).rejects.toBeInstanceOf(StoragePathError);
  });

  it('keeps folders and projects apart in the tree', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const folder = await t.workspace.createFolder('', 'Fiction');
    const before = new Date().toISOString();
    const id = await t.workspace.createProject(folder, { workingTitle: 'Beach' });
    const summary = { latestVersion: 0, workingTitle: 'Beach', format: '', pending: 0, lastWorkedAt: expect.any(String), github: { state: 'local-only', message: 'Your work is only on this computer' } };
    const tree = await t.workspace.tree();
    expect(tree).toEqual([{ kind: 'folder', name: 'Fiction', path: 'Fiction', children: [{ kind: 'project', name: 'Beach', path: id, children: [], summary }] }]);
    // The new project's fields are the author's first input: the last time they worked on it, read back from the file name.
    const at = tree[0]?.children[0]?.summary?.lastWorkedAt ?? '';
    expect(at >= before && at <= new Date().toISOString()).toBe(true);
    await expect(t.workspace.createFolder(id, 'inside')).rejects.toBeInstanceOf(WorkspaceError);
  });
});

describe('canvas edit modes', () => {
  it('routes sauce and draft through change-sets, and agents directly', () => {
    expect(canvasEditMode('assistant/sauce/characters/jane.md')).toBe('intent');
    expect(canvasEditMode('output/v0003/draft/chapter-01.md')).toBe('intent');
    expect(canvasEditMode('output/v0003/sauce/plot.md')).toBe('read-only');
    expect(canvasEditMode('assistant/agents/drafter.md')).toBe('direct');
    expect(canvasEditMode('assistant/authorizations.md')).toBe('direct');
    expect(canvasEditMode('assistant/coaching/drafter.md')).toBe('direct');
    expect(canvasEditMode('assistant/regression/drafter/case.json')).toBe('read-only');
    expect(canvasEditMode('author/chat/x.md')).toBe('read-only');
    expect(canvasEditMode('trace/spans.jsonl')).toBe('read-only');
  });
});
