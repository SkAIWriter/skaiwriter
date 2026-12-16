import { appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeProjectId, type AuthorshipReport } from '@skai/shared';
import { buildServer } from '../server';
import { readProvenance, sha256 } from '../changesets/provenance';
import { ALL_FIELDS, FakeProvider, tempWorkspace, type Responder, mergeAndAccept } from './helpers';

const fake = vi.hoisted(() => ({ provider: null as unknown }));

vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

const CITED = '- Radios were common in 1968 kitchens. {real · web:https://example.com/radios · committed · fact}';

let drafts = 0;
const responders: Record<string, Responder> = {
  producer_chat: () => ({
    reply: 'Noted.',
    intents: [{ summary: 'Jane remembers the war', detail: 'Show it in chapter 1.', verbatim: ['the war on the kitchen radio'] }],
    requestMerge: false,
  }),
  'continuity_sauce-update': () => ({ files: [{ path: 'world.md', content: `# World\n\n${CITED}\n`, intentIds: [] }], questions: [], notes: '' }),
  drafter_draft: () => ({
    files: [{ path: 'chapter-01.md', content: `Jane remembered the war on the kitchen radio.${'\n'.repeat(++drafts)}`, intentIds: [], rewritesVerbatim: [] }],
    rebuttals: [],
    notes: '',
  }),
  continuity_check: () => ({ findings: [], prior: [] }),
  audience_check: () => ({ findings: [], prior: [] }),
  'producer_merge-summary': () => ({ summary: 'Done.', decisions: ['Set it in 1968.'], questions: [] }),
};

let cleanup = () => {};
beforeEach(() => {
  fake.provider = new FakeProvider(responders);
});
afterEach(() => cleanup());

async function setup() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  const path = await t.workspace.createProject('', ALL_FIELDS);
  const pid = encodeProjectId(path);
  const mergeAndCommit = async () => {
    expect((await mergeAndAccept(t.workspace.project(path))).state).not.toBe('paused');
  };
  return { app, pid, path, store: t.workspace.project(path), root: t.root, mergeAndCommit };
}

describe('provenance', () => {
  it('records what the author gave, the models and the sources with each version, chained by hash', async () => {
    const { app, pid, path, store, root, mergeAndCommit } = await setup();

    await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'Jane should remember the war on the kitchen radio.' } });
    await mergeAndCommit();

    const v1 = await readProvenance(store, 1);
    expect(v1).not.toBeNull();
    if (!v1) return;
    expect(v1.previous).toBeNull();
    expect(v1.reconstructed).toBe(false);
    const chat = v1.human.inputs.find((i) => i.kind === 'chat');
    expect(chat?.ref).toMatch(/^author\/chat\//);
    expect(chat?.sha256).toBe(sha256(await store.readBytes(chat?.ref ?? '')));
    expect(chat?.readBy).toBe('anthropic/claude-opus-5-5');
    expect(chat?.verbatimWords).toBe(6);
    expect(v1.human.decisionsAccepted).toEqual(['Set it in 1968.']);
    expect(v1.ai.calls).toEqual(expect.arrayContaining([
      expect.objectContaining({ agent: 'producer', purpose: 'chat' }),
      expect.objectContaining({ agent: 'continuity', purpose: 'sauce-update', model: 'anthropic/claude-opus-5-5' }),
      expect.objectContaining({ agent: 'drafter', purpose: 'draft' }),
    ]));
    const chapter = v1.files.find((f) => f.path === 'draft/chapter-01.md');
    expect(chapter).toMatchObject({ changed: true, writtenBy: ['drafter · anthropic/claude-opus-5-5'] });
    expect(chapter?.sha256).toBe(sha256(await store.read('output/v0001/draft/chapter-01.md')));
    expect(v1.sources.web).toEqual([expect.objectContaining({ url: 'https://example.com/radios', use: 'cited' })]);

    const report1 = await store.read('output/v0001/authorship.md');
    expect(report1).toContain('# Authorship report');
    expect(report1).toContain('Jane should remember the war on the kitchen radio.');
    expect(report1).toContain('https://example.com/radios');

    // A direct edit by the author is the second version's input.
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: 'Jane remembered the war on the kitchen radio, every night at six.\n' } });
    await mergeAndCommit();
    const v2 = await readProvenance(store, 2);
    expect(v2?.previous).toEqual({ version: 1, sha256: sha256(await store.readBytes('output/v0001/provenance.json')) });
    expect(v2?.human.inputs).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'edit', path: 'output/v0001/draft/chapter-01.md' })]));

    const ok = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/authorship`, payload: {} })).json<AuthorshipReport>();
    expect(ok).toMatchObject({ version: 2, path: 'output/v0002/authorship.md', integrityProblems: [], reconstructed: [] });

    // Changing an author file after the fact is caught.
    appendFileSync(join(root, path, chat?.ref ?? ''), 'tampered\n');
    const bad = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/authorship`, payload: { version: 2 } })).json<AuthorshipReport>();
    expect(bad.integrityProblems).toEqual([expect.stringContaining(chat?.ref ?? '')]);
  });

  it('rebuilds the record of a version committed before provenance existed', async () => {
    const { app, pid, path, store, root, mergeAndCommit } = await setup();
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'Jane should remember the war.' } });
    await mergeAndCommit();
    rmSync(join(root, path, 'output/v0001/provenance.json'));
    rmSync(join(root, path, 'output/v0001/authorship.md'));

    const res = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/authorship`, payload: {} })).json<AuthorshipReport>();
    expect(res).toMatchObject({ version: 1, reconstructed: [1], integrityProblems: [] });
    const v1 = await readProvenance(store, 1);
    expect(v1?.reconstructed).toBe(true);
    // The trace still says which model read the chat message.
    expect(v1?.human.inputs[0]?.readBy).toBe('anthropic/claude-opus-5-5');
    expect(v1?.ai.calls.some((c) => c.agent === 'drafter')).toBe(true);
    expect(await store.read('output/v0001/authorship.md')).toContain('reconstructed');
  });

  it('refuses a report before any version is accepted', async () => {
    const { app, pid } = await setup();
    const res = await app.inject({ method: 'POST', url: `/api/projects/${pid}/authorship`, payload: {} });
    expect(res.statusCode).toBe(409);
  });
});
