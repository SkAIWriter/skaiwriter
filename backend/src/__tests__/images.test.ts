import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blocksOf, differsOnlyInImages, encodeProjectId, imageLine, imagesIn, insertAfterBlocks, withoutImages, type ChangeSet, type MergeEstimate, type MergeRecord, type ImageChoice, type ImageRecord, type ImageStudio } from '@skai/shared';
import { buildServer } from '../server';
import { addIntents } from '../changesets/service';
import { speakableText } from '../producer/speechText';
import { pictureSize } from '../build/html';
import { costSummary } from '../trace/tracer';
import { ALL_FIELDS, FakeProvider, ONE_ROUND, tempWorkspace, waitForMerge } from './helpers';
import type { ImageRequest } from '../providers/image';

const fake = vi.hoisted(() => ({ provider: null as unknown, requests: [] as unknown[] }));

vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

// A real 1×1 PNG, so code that reads picture sizes gets a real one.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

vi.mock('../providers/image', () => {
  const model = {
    provider: 'gemini',
    model: 'gemini-3-pro-image',
    label: 'Gemini Nano Banana Pro',
    note: 'test',
    maxReferences: 14,
    generate: (req: unknown) => {
      fake.requests.push(req);
      // Each attempt differs by one trailing byte, so a changed choice is a changed picture.
      return Promise.resolve({ data: new Uint8Array([...PNG, fake.requests.length]), mime: 'image/png', model: 'gemini-3-pro-image', usage: { textIn: 100, imageIn: 0, textOut: 0, imageOut: 1120 }, note: '' });
    },
  };
  return { imageModels: () => [model], imageModel: (id: string) => (id === 'gemini/gemini-3-pro-image' ? model : null), ImageRefusedError: class extends Error {} };
});

const CHAPTER = 'Mia went down to the pond.\n\nThe frog looked up at her.\n';

let cleanup = () => {};
let provider: FakeProvider;
beforeEach(() => {
  provider = new FakeProvider({});
  fake.provider = provider;
  fake.requests = [];
});
afterEach(() => cleanup());

async function setup() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  const path = await t.workspace.createProject('', ALL_FIELDS);
  const store = t.workspace.project(path);
  await store.writeVersion(1, { 'draft/chapter-01.md': CHAPTER });
  return { app, pid: encodeProjectId(path), path, store };
}


describe('picture lines', () => {
  it('finds pictures by their Markdown structure only, in any language', () => {
    const text = `池塘边。\n\n${imageLine('mia-pond-3fa2', 'Mia [at] the pond')}\n\n青蛙抬起头。`;
    expect(imagesIn(text)).toEqual([{ id: 'mia-pond-3fa2', caption: 'Mia  at  the pond' }]);
    expect(withoutImages(text)).toBe('池塘边。\n\n青蛙抬起头。');
    expect(differsOnlyInImages('池塘边。\n\n青蛙抬起头。', text)).toBe(true);
    expect(differsOnlyInImages('池塘边。', `${text}!`)).toBe(false);
    // An image elsewhere (a link, or not on its own line) is not a placed picture.
    expect(imagesIn('See ![x](images/a-1) here.')).toEqual([]);
  });

  it('places a picture after a numbered block without touching the words', () => {
    const text = '# 第一章\n\nMia went down.\nShe ran.\n\n\nThe frog looked up.\n';
    expect(blocksOf(text)).toHaveLength(3);
    const placed = insertAfterBlocks(text, [{ after: 2, line: imageLine('a-1', 'Mia') }, { after: 0, line: imageLine('b-2', 'Cover') }]);
    expect(imagesIn(placed).map((i) => i.id)).toEqual(['b-2', 'a-1']);
    expect(withoutImages(placed)).toBe(withoutImages(text));
    expect(placed).toContain('She ran.\n\n![Mia](images/a-1)\n\n\nThe frog');
  });

  it('is never read aloud', () => {
    expect(speakableText(`One.\n\n${imageLine('a-1', 'A frog')}\n\nTwo.`)).toBe('One.\n\nTwo.');
  });

  it('reads PNG and JPEG sizes for the PDF', () => {
    expect(pictureSize(PNG, 'image/png')).toEqual({ width: 1, height: 1 });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 3, 0, 0, 0]);
    expect(pictureSize(jpeg, 'image/jpeg')).toEqual({ width: 40, height: 30 });
  });
});

describe('pictures', () => {
  it('makes, places, merges for nothing, commits, swaps and prints a picture', async () => {
    const { app, pid, path, store } = await setup();
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/images/style`, payload: { style: 'soft watercolor' } });
    const studio = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/images` })).json<ImageStudio>();
    expect(studio.style).toBe('soft watercolor');
    expect(studio.defaultModel).toBe('gemini/gemini-3-pro-image');

    const made = await app.inject({ method: 'POST', url: `/api/projects/${pid}/images`, payload: { caption: 'Mia at the pond', prompt: 'A girl kneels by a pond', model: 'gemini/gemini-3-pro-image', shape: 'portrait', references: [], confirmed: true } });
    expect(made.statusCode).toBe(200);
    const record = made.json<ImageRecord>();
    expect(record.id).toMatch(/^mia-at-the-pond-[0-9a-f]{4}$/);
    expect(record.chosen).toBe(1);
    expect((fake.requests[0] as ImageRequest).prompt).toContain('soft watercolor');
    // The prompt is the author's input, kept in author/.
    expect(await store.read(record.attempts[0]?.authorRef ?? '')).toContain('A girl kneels by a pond');
    // Traced and priced from its tokens.
    const cost = await costSummary(store, await store.readMeta());
    expect(cost.byModel['gemini/gemini-3-pro-image']?.usd).toBeCloseTo((100 * 2 + 1120 * 120) / 1e6, 6);

    // A second attempt, with the first as a reference.
    const again = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/images`, payload: { id: record.id, prompt: 'Closer, at dusk', model: 'gemini/gemini-3-pro-image', shape: 'portrait', references: [record.id], confirmed: true } })).json<ImageRecord>();
    expect(again.attempts).toHaveLength(2);
    expect(again.attempts[1]?.references).toEqual([record.id]);
    expect((fake.requests[1] as ImageRequest).references).toHaveLength(1);
    expect(again.chosen).toBe(1);

    // Placing it is an images-only edit, and the merge calls no model.
    const placed = CHAPTER.replace('\n\nThe frog', `\n\n${imageLine(record.id, record.caption)}\n\nThe frog`);
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/file`, payload: { path: 'output/v0001/draft/chapter-01.md', content: placed } });
    const cs = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/changeset` })).json<ChangeSet>();
    expect(cs.intents[0]?.imagesOnly).toBe(true);
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/estimate`, payload: { action: 'start' } })).json<MergeEstimate>().mostUsd).toBe(0);
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await waitForMerge(path);
    const proposed = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/changeset` })).json<ChangeSet>();
    expect(provider.calls).toHaveLength(0);
    expect(proposed.proposal?.images).toMatchObject([{ id: record.id, attempt: 1, changed: true }]);
    expect(proposed.proposal?.findings).toEqual([]);
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'accept' } })).statusCode).toBe(200);
    await waitForMerge(path);
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe(placed);
    expect(Buffer.from(await store.readBytes(`output/v0002/images/${record.id}.png`)).at(-1)).toBe(1);

    // Choosing the other attempt goes through the change-set, and commits a new version with the same words.
    const choice = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/images/${record.id}/choose`, payload: { attempt: 2 } })).json<ImageChoice>();
    expect(choice.intentId).toBeTruthy();
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await waitForMerge(path);
    expect(provider.calls).toHaveLength(0);
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'accept' } })).statusCode).toBe(200);
    await waitForMerge(path);
    expect(await store.read('output/v0003/draft/chapter-01.md')).toBe(placed);
    expect(Buffer.from(await store.readBytes(`output/v0003/images/${record.id}.png`)).at(-1)).toBe(2);
    // The older version keeps its own picture.
    const v2 = await app.inject({ method: 'GET', url: `/api/projects/${pid}/images/${record.id}/picture?version=2` });
    expect(v2.rawPayload.at(-1)).toBe(1);
  });

  it('flags a picture a writer dropped, and a placed picture with nothing made for it', async () => {
    const { app, pid, path, store } = await setup();
    const record = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/images`, payload: { caption: 'The frog', prompt: 'A frog', model: 'gemini/gemini-3-pro-image', shape: 'square', references: [], confirmed: true } })).json<ImageRecord>();
    await store.writeVersion(2, { 'draft/chapter-01.md': `${CHAPTER}\n${imageLine(record.id, 'The frog')}\n` });
    provider = new FakeProvider({
      'continuity_sauce-update': () => ({ files: [], questions: [], notes: '', chapterPlan: [{ path: 'chapter-01.md', change: 'edit', brief: 'Make the frog green.', intentIds: [] }] }),
      drafter_draft: () => ({ files: [{ path: 'chapter-01.md', content: `${CHAPTER}The frog was green.\n\n${imageLine('ghost-0000', 'A ghost')}\n`, intentIds: [], rewritesVerbatim: [] }], rebuttals: [], notes: '' }),
      continuity_check: () => ({ findings: [], prior: [] }),
      audience_check: () => ({ findings: [], prior: [] }),
      voice_check: () => ({ findings: [], prior: [] }),
      'producer_merge-summary': () => ({ summary: 'Green frog.', decisions: [], questions: [] }),
    });
    fake.provider = provider;
    await addIntents(store, [{ source: 'chat', summary: 'Make the frog green', detail: '', verbatim: [], authorRef: 'author/chat/x.md' }]);
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await waitForMerge(path);
    const cs = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/changeset` })).json<ChangeSet>();
    expect(cs.merge?.pause).toBeUndefined();
    const texts = cs.proposal?.findings.filter((f) => f.agent === 'pictures').map((f) => f.text) ?? [];
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain(`images/${record.id}`);
    expect(texts[1]).toContain('images/ghost-0000');
    // Writers are told to keep picture lines.
    expect(JSON.stringify(provider.calls[0]?.system)).toContain('![caption](images/<id>)');
  });

  it('plans pictures in a merge and makes them when the author accepts', async () => {
    const { app, pid, path, store } = await setup();
    await app.inject({ method: 'PUT', url: `/api/projects/${pid}/images/style`, payload: { style: 'soft watercolor' } });
    provider = new FakeProvider({
      'continuity_sauce-update': () => ({ files: [], questions: [], notes: '', chapterPlan: [], pictures: { plan: true, brief: 'One picture per scene.' } }),
      'producer_picture-plan': () => ({
        pictures: [
          { name: 'mia', path: 'draft/chapter-01.md', after: 1, caption: 'Mia at the pond', prompt: 'A girl in a yellow coat kneels by a pond', shape: 'portrait', references: [] },
          { name: 'frog', path: 'chapter-01.md', after: 2, caption: 'The frog', prompt: 'A green frog looks up at the girl in the yellow coat', shape: 'square', references: ['mia'] },
        ],
        revise: [],
        remove: [],
        notes: '',
      }),
      'producer_merge-summary': () => ({ summary: 'Two pictures planned.', decisions: [], questions: [] }),
    });
    fake.provider = provider;
    await addIntents(store, [{ source: 'chat', summary: 'Illustrate the book', detail: '', verbatim: [], authorRef: 'author/chat/x.md' }]);
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'start', parameters: ONE_ROUND } });
    await waitForMerge(path);
    const cs = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/changeset` })).json<ChangeSet>();
    expect(cs.merge?.pause).toBeUndefined();
    const planned = cs.proposal?.plannedImages ?? [];
    expect(planned.map((p) => p.caption)).toEqual(['Mia at the pond', 'The frog']);
    expect(planned[1]?.references).toEqual([planned[0]?.id]);
    expect(cs.proposal?.plannedImagesUsd).toBeGreaterThan(0);
    // Placed by block, with every word as it was, and not flagged as missing.
    const after = cs.proposal?.fileChanges.find((c) => c.path === 'draft/chapter-01.md')?.after ?? '';
    expect(imagesIn(after).map((i) => i.id)).toEqual(planned.map((p) => p.id));
    expect(differsOnlyInImages(CHAPTER, after)).toBe(true);
    expect(cs.proposal?.findings.filter((f) => f.agent === 'pictures')).toEqual([]);
    // No picture is made before the author accepts.
    expect(fake.requests).toHaveLength(0);

    const accepted = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/merge/action`, payload: { action: 'accept' } })).json<MergeRecord>();
    expect(accepted.state).toBe('running');
    await waitForMerge(path);
    expect(await store.latestVersion()).toBe(2);
    expect(await store.read('output/v0002/draft/chapter-01.md')).toBe(after);
    for (const p of planned) expect((await store.readBytes(`output/v0002/images/${p.id}.png`)).length).toBeGreaterThan(0);
    // The frog waited for Mia and was sent her picture; the style went into both prompts.
    const requests = fake.requests as ImageRequest[];
    expect(requests[1]?.references).toHaveLength(1);
    expect(requests.every((r) => r.prompt.includes('soft watercolor'))).toBe(true);
  });

  it('keeps the art style the author describes in chat', async () => {
    const { app, pid } = await setup();
    provider = new FakeProvider({ producer_chat: () => ({ reply: 'Noted.', intents: [], artStyle: { changed: true, style: 'soft watercolor, warm greens' } }) });
    fake.provider = provider;
    const turn = await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'Make the pictures soft watercolor with warm greens' } });
    expect(turn.json<{ producer: { text: string } }>().producer.text).toContain('soft watercolor, warm greens');
    expect((await app.inject({ method: 'GET', url: `/api/projects/${pid}/images` })).json<ImageStudio>().style).toBe('soft watercolor, warm greens');
  });
});
