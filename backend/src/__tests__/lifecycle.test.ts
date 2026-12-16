import { afterEach, describe, expect, it } from 'vitest';
import { lintSauce, parseProvenance, uncitedRealFacts } from '../sauce/provenance';
import { ChangeSetError } from '../changesets/service';
import { ALL_FIELDS, tempWorkspace } from './helpers';
import { renameProject } from '../projects/rename';
import { startJob } from '../projects/jobs';

let cleanup = () => {};
afterEach(() => cleanup());

describe('rename', () => {
  it('moves the whole project, allows a new letter case, and refuses a name in use', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const path = await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'circle pond' });
    const store = t.workspace.project(path);
    await store.writeVersion(1, { 'draft/chapter-01.md': 'Text.\n' });
    const other = await t.workspace.createProject('', ALL_FIELDS);
    await expect(renameProject(t.workspace, store, other)).rejects.toThrow(/already exists/);
    const renamed = await renameProject(t.workspace, store, 'Circle Pond');
    expect(renamed).toBe('Circle Pond');
    expect(await t.workspace.project(renamed).read('output/v0001/draft/chapter-01.md')).toBe('Text.\n');
    expect((await t.workspace.project(renamed).readMeta()).fields.workingTitle).toBe('circle pond');
    expect(await t.workspace.renameProject('Circle Pond', 'circle pond')).toBe('circle pond');
  });

  it('changes the working title too when the author asks, recorded as their field change', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'Turtle in a Bowl' }));
    const before = (await store.listFiles('author/fields')).length;
    const renamed = t.workspace.project(await renameProject(t.workspace, store, ' Tortoise in a Bowl ', true));
    expect(renamed.projectId).toBe('Tortoise in a Bowl');
    expect((await renamed.readMeta()).fields).toEqual({ ...ALL_FIELDS, workingTitle: 'Tortoise in a Bowl' });
    const recorded = await renamed.listFiles('author/fields');
    expect(recorded.length).toBe(before + 1);
    expect(recorded.some((f) => f.endsWith('-rename.json'))).toBe(true);
    // Renaming again to the same title records nothing new.
    await renameProject(t.workspace, renamed, 'Tortoise in a Bowl', true);
    expect((await renamed.listFiles('author/fields')).length).toBe(before + 1);
  });

  it('waits for running work, which holds the old id', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    let finish = () => {};
    startJob(store.projectId, { kind: 'merge', label: 'Merging' }, () => new Promise<void>((r) => (finish = r)));
    await expect(renameProject(t.workspace, store, 'Elsewhere')).rejects.toThrow(/running tasks/);
    finish();
  });
});

describe('snapshots', () => {
  it('saves a snapshot, and a restore first saves the current state', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));
    await store.writeAssistant('assistant/sauce/plot.md', '- Old plot. {story · author · planned · fact}\n');
    await store.recordAuthorInput('chat', 'first', 'first message');
    const snap = await store.saveSnapshot('before rewrite');

    await store.writeAssistant('assistant/sauce/plot.md', '- New plot. {story · author · planned · fact}\n');
    await store.writeVersion(1, { 'draft/ch1.md': 'Draft' });
    await store.recordAuthorInput('chat', 'second', 'second message');

    const auto = await store.restoreSnapshot(snap);
    expect(await store.read('assistant/sauce/plot.md')).toContain('Old plot');
    expect(await store.latestVersion()).toBe(0);
    // Nothing the author wrote is lost by a restore.
    expect((await store.listFiles('author/chat')).length).toBe(2);
    // The state before the restore is itself a snapshot.
    expect(await store.read(`snapshots/${auto}/assistant/sauce/plot.md`)).toContain('New plot');
    expect(await store.read(`snapshots/${auto}/output/v0001/draft/ch1.md`)).toBe('Draft');
    // Snapshots never contain snapshots.
    expect(await store.exists(`snapshots/${auto}/snapshots`)).toBe(false);
    expect(await store.listSnapshots()).toHaveLength(2);
  });
});

describe('clone', () => {
  it('copies the work and agents, and starts the trace empty', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const id = await t.workspace.createProject('', ALL_FIELDS);
    const store = t.workspace.project(id);
    await store.writeVersion(1, { 'draft/ch1.md': 'Draft' });
    await store.appendTrace('trace/spans.jsonl', '{}');
    const cloneId = await t.workspace.cloneProject(id, '');
    const clone = t.workspace.project(cloneId);
    expect(cloneId).toBe('The Furnace (clone)');
    expect(await clone.read('output/v0001/draft/ch1.md')).toBe('Draft');
    expect(await clone.exists('assistant/agents/drafter.md')).toBe(true);
    expect(await clone.exists('trace/spans.jsonl')).toBe(false);
    expect((await clone.readMeta()).clonedFrom).toBe(id);
  });
});

describe('provenance', () => {
  it('parses the four tags', () => {
    expect(parseProvenance('story · author · committed · fact')).toEqual({ domain: 'story', source: 'author', status: 'committed', modality: 'fact' });
    expect(parseProvenance('belief:Jane · ai · planned · opinion')).toMatchObject({ domain: 'belief:Jane' });
    expect(parseProvenance('real · web:https://example.com/a · committed · fact')).toMatchObject({ source: 'web:https://example.com/a' });
    expect(parseProvenance('story · author · fact')).toBe('expected 4 tags, found 3');
    expect(parseProvenance('story · rumor · planned · fact')).toBe('unknown source "rumor"');
  });

  it('flags bullets without valid tags', () => {
    const problems = lintSauce({
      'jane.md': '# Jane\n\n- Born 1962. {story · author · committed · fact}\n- Likes tea.\n- Tall. {story · author · maybe · fact}\n',
    });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('line 4');
  });

  it('treats AI-only real-world claims as issues in a press release', () => {
    const files = { 'facts.md': '- Fusion furnaces went on sale in 2031. {real · ai · committed · fact}\n' };
    expect(uncitedRealFacts(files, 'press release')[0]?.severity).toBe('issue');
    expect(uncitedRealFacts(files, 'novel')[0]?.severity).toBe('warning');
  });
});

describe('format-specific fields', () => {
  it('never repeats a common field under another spelling', async () => {
    const { isNewFieldKey } = await import('@skai/shared');
    expect(isNewFieldKey('target_length', {})).toBe(false);
    expect(isNewFieldKey('Target-Length', {})).toBe(false);
    expect(isNewFieldKey('point_of_view', {})).toBe(true);
    expect(isNewFieldKey('pointOfView', { point_of_view: 'POV' })).toBe(false);
  });

  it('summarizes a flood of uncited claims, across files, in one finding', () => {
    const many = Array.from({ length: 6 }, (_, i) => `- Claim ${i}. {real · ai · committed · fact}`).join('\n');
    const one = '- The far side never faces Earth. {real · ai · committed · fact}\n';
    const out = uncitedRealFacts({ 'genre.md': many, 'physics.md': one, 'legal.md': one }, 'short story');
    expect(out).toHaveLength(1);
    expect(out[0]?.text).toContain('8 real-world claims');
    expect(out[0]?.text).toContain('sauce/physics.md (lines 1)');
    // A few stay itemized, so each can be checked.
    expect(uncitedRealFacts({ 'physics.md': one, 'legal.md': one }, 'short story')).toHaveLength(2);
  });
});
