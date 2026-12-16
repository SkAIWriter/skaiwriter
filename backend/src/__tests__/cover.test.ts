import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coverGeometry, coverSizeProblem, DEFAULT_COVER_SIZE, encodeProjectId, type CoverRunRequest, type CoverSize, type CoverStudio } from '@skai/shared';
import { buildServer } from '../server';
import { listJobs } from '../projects/jobs';
import { ALL_FIELDS, FakeProvider, promptOf, tempWorkspace, type Responder } from './helpers';
import type { ImageRequest } from '../providers/image';

const fake = vi.hoisted(() => ({
  provider: null as unknown,
  printed: [] as string[],
  outside: [] as { element: string; byPx: number }[][],
  renders: [] as { widthPx: number; format: string }[],
  paints: [] as unknown[],
}));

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
    paintsLarge: true,
    generate: (req: unknown) => {
      fake.paints.push(req);
      return Promise.resolve({ data: new Uint8Array([...PNG, fake.paints.length]), mime: 'image/png', model: 'gemini-3-pro-image', usage: { textIn: 300, imageIn: 0, textOut: 0, imageOut: 2000 }, note: '' });
    },
  };
  return { imageModels: () => [model], imageModel: (id: string) => (id === 'gemini/gemini-3-pro-image' ? model : null), ImageRefusedError: class extends Error {} };
});

// Chrome and pdf.js are not run here (print.test.ts runs them): the "PDF" is the HTML it was given.
vi.mock('../providers/print', () => ({
  getPrinter: () => ({
    print: (html: string) => {
      fake.printed.push(html);
      return Promise.resolve({ pdf: new TextEncoder().encode(`%PDF-fake\n${html.length}`), overflows: [], outside: fake.outside.shift() ?? [], fitted: [] });
    },
    pageCount: () => Promise.resolve(1),
    render: (_pdf: Uint8Array, pages: number[], widthPx: number, format = 'jpeg') => {
      fake.renders.push({ widthPx, format });
      return Promise.resolve(pages.map((page) => ({ page, mime: format === 'png' ? 'image/png' : 'image/jpeg', data: new Uint8Array([page, widthPx % 256]) })));
    },
    preview: (data: Uint8Array) => Promise.resolve({ mime: 'image/jpeg', data: data.slice(0, 8), width: 1, height: 1 }),
  }),
}));

let cleanup = () => {};
let provider: FakeProvider;
let reviews: Record<string, unknown>[];

const responders: Record<string, Responder> = {
  'designer_cover-layout': (req) => ({ css: `.title { font-size: ${promptOf(req).includes('bigger title') ? 60 : 40}pt; }`, notes: '' }),
  'designer_cover-review': () => ({ matches: true, problems: [], forAuthor: [], notes: 'Checked.', ...reviews.shift() }),
};

beforeEach(() => {
  provider = new FakeProvider(responders);
  fake.provider = provider;
  fake.printed = [];
  fake.outside = [];
  fake.renders = [];
  fake.paints = [];
  reviews = [];
});
afterEach(() => cleanup());

async function setup() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  const path = await t.workspace.createProject('', ALL_FIELDS);
  return { app, pid: encodeProjectId(path), path, store: t.workspace.project(path) };
}

async function waitForJobs(projectId: string) {
  for (let i = 0; i < 300 && listJobs(projectId).some((j) => j.status === 'running'); i++) await new Promise((r) => setTimeout(r, 10));
}

const SIZE: CoverSize = { ...DEFAULT_COVER_SIZE, pageCount: 300 };
const run = (over: Partial<CoverRunRequest> = {}): CoverRunRequest => ({
  size: SIZE,
  words: { title: 'The Pond', subtitle: '', author: 'A. Writer', spine: 'The Pond · A. Writer', back: 'Mia goes down to the pond.\n\nThe frog looks up.' },
  design: 'A girl at the edge of a misty pond at dawn, a frog on a lily pad.',
  model: 'gemini/gemini-3-pro-image',
  references: [],
  useStyle: true,
  art: 'new',
  from: null,
  note: '',
  confirmed: true,
  ...over,
});

describe('cover size', () => {
  it('works the full wraparound out from trim, pages, paper and bleed', () => {
    const g = coverGeometry(SIZE);
    // 300 pages × 0.002252 in = 0.6756 in; 0.125 + 6 + 0.6756 + 6 + 0.125 across, 0.125 + 9 + 0.125 down.
    expect(g.spine).toBe(0.6756);
    expect(g.fullWidth).toBe(12.9256);
    expect(g.fullHeight).toBe(9.25);
    expect(g.px).toEqual({ width: 3878, height: 2775 });
    // Back on the left, then the spine, then the front; words stay inside the safe margin.
    expect(g.panels.back).toEqual({ x: 0.25, y: 0.25, width: 5.75, height: 8.75 });
    expect(g.panels.spine.x).toBeCloseTo(6.125 + 0.0625);
    expect(g.panels.front.x).toBeCloseTo(6.125 + 0.6756 + 0.125);
    expect(g.barcode).toEqual({ x: 3.875, y: 7.675, width: 2, height: 1.2 });
    expect(g.spineText).toBe(true);
  });

  it('takes the printer’s own spine, millimetres, and leaves a thin spine without words', () => {
    expect(coverGeometry({ ...SIZE, spine: 0.7 }).fullWidth).toBe(12.95);
    const mm = coverGeometry({ ...SIZE, unit: 'mm', trimWidth: 152.4, trimHeight: 228.6, paperPerPage: 0.0572, bleed: 3.2, safeMargin: 3.2 });
    expect(mm.spine).toBeCloseTo(17.16);
    expect(mm.px.width).toBe(Math.round(((2 * 3.2 + 2 * 152.4 + 17.16) / 25.4) * 300));
    expect(mm.barcode?.width).toBeCloseTo(50.8);
    expect(coverGeometry({ ...SIZE, pageCount: 40 }).spineText).toBe(false);
    expect(coverSizeProblem({ ...SIZE, trimWidth: 600 })).toMatch(/larger than any book printer makes/);
    expect(coverSizeProblem(SIZE)).toBeNull();
  });
});

describe('the cover maker', () => {
  it('paints the art, sets the words, prints and saves a cover version', async () => {
    const { app, pid, path, store } = await setup();
    // Round 1 has a spine word outside its panel; the review's pass doesn't override the measurement.
    fake.outside = [[{ element: 'section.spine > div.spine-text', byPx: 12 }]];
    const started = await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run() });
    expect(started.statusCode).toBe(200);
    expect(started.json<CoverStudio>().run?.status).toBe('running');
    await waitForJobs(path);

    const studio = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/covers` })).json<CoverStudio>();
    expect(studio.run).toBeNull();
    expect(studio.current).toBe(1);
    const [cover] = studio.versions;
    expect(cover?.n).toBe(1);
    expect(cover?.rounds.map((r) => r.matches)).toEqual([false, true]);
    expect(cover?.rounds[0]?.problems[0]).toMatch(/^section\.spine > div\.spine-text: its words go 0\.13 in outside its panel/);

    // The art: one wide picture at print size, with no words in it.
    const paint = fake.paints[0] as ImageRequest;
    expect(paint.large).toBe(true);
    expect(paint.aspect).toBeCloseTo(12.9256 / 9.25);
    expect(paint.prompt).toContain('Paint no words, letters, numbers, logos or barcodes.');
    // One seamless painting: described as panels, Nano Banana Pro painted flat bands and a hard-edged spine (2026-12-07).
    expect(paint.prompt).toContain('no panels, frames, borders, bands, strips, seams');
    expect(paint.prompt).not.toMatch(/quiet strip|calm space/);
    expect(paint.prompt).toContain('the left 47% becomes the back cover');
    expect(paint.prompt).toContain("The author's design for this cover:\n\nA girl at the edge of a misty pond");

    // The designer sees the art, the sizes and the words; the second layout is told what was measured.
    expect(provider.calls.map((c) => c.json?.name)).toEqual(['designer_cover-layout', 'designer_cover-review', 'designer_cover-layout', 'designer_cover-review']);
    expect(provider.calls[0]?.messages.at(-1)?.images?.length).toBe(1);
    expect(promptOf(provider.calls[0])).toContain('- Spine panel: 0.551 in wide × 8.75 in tall.');
    expect(promptOf(provider.calls[2])).toContain('its words go 0.13 in outside its panel');

    // The fixed geometry comes after the designer's CSS, so it wins.
    const html = fake.printed[0] ?? '';
    expect(html.indexOf('.title { font-size: 40pt; }')).toBeLessThan(html.indexOf('@page { size: 12.9256in 9.25in; margin: 0; }'));
    expect(html).toContain('<section class="spine" data-panel="spine" data-keep-inside><div class="spine-text">The Pond · A. Writer</div></section>');
    expect(html).toContain('<div class="back-text"><p>Mia goes down to the pond.</p><p>The frog looks up.</p></div>');
    expect(html).toContain('<div class="barcode-area" data-keep-clear></div>');

    // Saved once, all together: the 300 DPI PNG, the PDF, the art and the CSS.
    expect(fake.renders.at(-1)).toEqual({ widthPx: 3878, format: 'png' });
    for (const f of ['cover.json', 'cover.png', 'cover.pdf', 'cover.css', 'art.png']) expect(await store.exists(`output/covers/c0001/${f}`)).toBe(true);
    expect((await store.listFiles('author/covers')).length).toBe(1);
    const pdf = await app.inject({ method: 'GET', url: `/api/projects/${pid}/covers/1/pdf?download=1` });
    expect(pdf.headers['content-disposition']).toBe('attachment; filename="The Pond - cover c0001.pdf"');
    expect(pdf.rawPayload.subarray(0, 9).toString()).toBe('%PDF-fake');
    // A 1×1 test picture is far below print resolution, and the record says so.
    expect(cover?.artDpi).toBe(0);
  });

  it('keeps the art and changes only the type from a note, starting from the last layout', async () => {
    const { app, pid, path } = await setup();
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run() });
    await waitForJobs(path);
    provider.calls.length = 0;

    await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run({ art: 'keep', from: 1, note: 'A bigger title, please.' }) });
    await waitForJobs(path);
    expect(fake.paints).toHaveLength(1);
    const layout = promptOf(provider.calls[0]);
    expect(layout).toContain("## The author's note for this cover (it outranks the design)\n\nA bigger title, please.");
    expect(layout).toContain('## The current CSS');
    const studio = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/covers` })).json<CoverStudio>();
    expect(studio.versions.map((v) => [v.n, v.from])).toEqual([
      [2, 1],
      [1, null],
    ]);
    expect(studio.versions[0]?.art.id).toBe(studio.versions[1]?.art.id);
    expect(fake.printed.at(-1)).toContain('.title { font-size: 60pt; }');

    // The author can go back to the first cover.
    const chosen = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers/1/current` })).json<CoverStudio>();
    expect(chosen.current).toBe(1);
  });

  it('repaints from the earlier art with a note, sending that art first', async () => {
    const { app, pid, path } = await setup();
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run() });
    await waitForJobs(path);
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run({ from: 1, note: 'A darker, stormier sky.' }) });
    await waitForJobs(path);
    const second = fake.paints[1] as ImageRequest;
    expect(second.references).toHaveLength(1);
    expect(second.prompt).toContain('The first attached picture is the current cover art. Paint it again with this change, keeping everything else as it is: A darker, stormier sky.');
    const studio = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/covers` })).json<CoverStudio>();
    expect(studio.versions[0]?.art.from).toBe(studio.versions[1]?.art.id);
  });

  it('keeps art a failed run paid for, so the next run need not paint again', async () => {
    const { app, pid, path, store } = await setup();
    provider = new FakeProvider({
      ...responders,
      'designer_cover-layout': () => {
        throw new Error('The designer is down.');
      },
    });
    fake.provider = provider;
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run() });
    await waitForJobs(path);
    const failed = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/covers` })).json<CoverStudio>();
    expect(failed.run).toMatchObject({ status: 'failed', hasArt: true });
    expect(failed.versions).toEqual([]);
    expect(await store.exists('output/covers')).toBe(false);

    provider = new FakeProvider(responders);
    fake.provider = provider;
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run({ art: 'keep' }) });
    await waitForJobs(path);
    expect(fake.paints).toHaveLength(1);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${pid}/covers` })).json<CoverStudio>().versions).toHaveLength(1);
  });

  it('refuses a cover past the spend cap, and a size no printer makes', async () => {
    const { app, pid, store } = await setup();
    const meta = await store.readMeta();
    await store.writeMeta({ ...meta, budget: { alertUsd: 0, capUsd: 0.01 } });
    expect((await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run() })).statusCode).toBe(402);
    const huge = await app.inject({ method: 'POST', url: `/api/projects/${pid}/covers`, payload: run({ size: { ...SIZE, unit: 'in', trimWidth: 152 } }) });
    expect(huge.statusCode).toBe(409);
    expect(huge.json().error).toMatch(/larger than any book printer makes/);
    expect(fake.paints).toEqual([]);
  });
});
