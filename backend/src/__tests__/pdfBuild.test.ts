import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeProjectId, imageLine, type PdfBuild, type PdfBuildsState } from '@skai/shared';
import { buildServer } from '../server';
import { listJobs } from '../projects/jobs';
import { reviewPages } from '../build/pdfBuild';
import { ALL_FIELDS, FakeProvider, promptOf, tempWorkspace, type Responder } from './helpers';

const fake = vi.hoisted(() => ({
  provider: null as unknown,
  printed: [] as string[],
  overflows: [] as { element: string; byPx: number }[][],
  fitted: [] as { element: string; fromPt: number; toPt: number }[][],
  arranged: [] as { split: { element: string; pages: number }[]; blanks: string[]; wrongSide: { element: string; side: 'left' | 'right'; page: number }[] }[],
}));

vi.mock('../providers/llm/registry', () => ({
  resolveModel: () => ({ provider: fake.provider, model: 'claude-opus-5-5' }),
  providerStatuses: () => [],
  resetProviders: () => {},
}));

// Chrome and pdf.js are not run in tests: the "PDF" is the HTML it was given, and every page renders the same.
vi.mock('../providers/print', () => ({
  getPrinter: () => ({
    print: (html: string) => {
      fake.printed.push(html);
      return Promise.resolve({ pdf: new TextEncoder().encode(`%PDF-fake\n${html}`), overflows: fake.overflows.shift() ?? [], outside: [], fitted: fake.fitted.shift() ?? [], ...(fake.arranged.shift() ?? { split: [], blanks: [], wrongSide: [] }) });
    },
    pageCount: () => Promise.resolve(4),
    impose: (pdf: Uint8Array, arrangement: string, paper: { width: number; height: number }) => Promise.resolve({ pdf: new TextEncoder().encode(`%PDF-sheets ${arrangement}\n${new TextDecoder().decode(pdf)}`), sheets: 1, scale: 1, paper }),
    render: (_pdf: Uint8Array, pages: number[]) => Promise.resolve(pages.map((page) => ({ page, mime: 'image/jpeg', data: new Uint8Array([page]) }))),
  }),
}));

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

let cleanup = () => {};
let provider: FakeProvider;
let reviews: Record<string, unknown>[];
let layouts: string[];
let choices: Record<string, unknown>[];

const responders: Record<string, Responder> = {
  'designer_pdf-layout': (req) => ({
    css: layouts.shift() ?? `/* round css */ ${promptOf(req).includes('Capitalize') ? '.chapter h1 { text-transform: uppercase; }' : 'body { margin: 0 }'}`,
    notes: '',
    ...choices.shift(),
  }),
  'designer_pdf-review': () => ({ matches: true, problems: [], forAuthor: [], notes: 'Checked.', ...reviews.shift() }),
};

beforeEach(() => {
  provider = new FakeProvider(responders);
  fake.provider = provider;
  fake.printed = [];
  fake.overflows = [];
  fake.fitted = [];
  fake.arranged = [];
  reviews = [];
  layouts = [];
  choices = [];
});
afterEach(() => cleanup());

async function setup(fields: Record<string, string> = ALL_FIELDS) {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const app = buildServer(t.workspace);
  const path = await t.workspace.createProject('', fields);
  const store = t.workspace.project(path);
  await store.writeVersion(1, { 'draft/chapter-01.md': `# The pond\n\nMia went down to the pond.\n\n${imageLine('frog-0001', 'The frog')}\n\nThe frog looked up.\n` });
  await store.addToVersion(1, 'images/frog-0001.png', PNG);
  return { app, pid: encodeProjectId(path), path, store };
}

async function waitForJobs(projectId: string) {
  for (let i = 0; i < 300 && listJobs(projectId).some((j) => j.status === 'running'); i++) await new Promise((r) => setTimeout(r, 10));
}

describe('PDF build profiles', () => {
  it('starts every project with the default profiles, and keeps the author’s edits and new ones', async () => {
    const { app, pid, store } = await setup();
    const state = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>();
    expect(state.profiles.map((p) => p.slug)).toEqual(['childrens-book', 'printable-draft', 'printable-spiral-bound-paperback-draft']);
    expect(state.blocked).toBeNull();
    expect(state.estimates['childrens-book']?.usd).toBeGreaterThan(0);

    const edited = await app.inject({ method: 'PUT', url: `/api/projects/${pid}/pdf-profiles/printable-draft`, payload: { name: 'Printable draft', description: 'Wide margins for notes.' } });
    expect(edited.json().description).toBe('Wide margins for notes.');
    const created = (await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-profiles`, payload: { name: 'Large print', description: '18 pt type.' } })).json();
    expect(created.slug).toBe('large-print');
    expect((await store.listFiles('author/builds')).length).toBe(2);
    await app.inject({ method: 'DELETE', url: `/api/projects/${pid}/pdf-profiles/childrens-book` });
    const after = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>();
    // Deleted stays deleted: the defaults are only for a project that never had profiles.
    expect(after.profiles.map((p) => p.name)).toEqual(['Large print', 'Printable draft', 'Printable spiral-bound paperback draft']);
  });

  it('lays out, prints and reviews until the pages match, keeping every round', async () => {
    const { app, pid, path, store } = await setup();
    reviews = [{ matches: false, problems: ['Page 3: centre the text vertically.'] }];
    const run = await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    expect(run.json<PdfBuild>().status).toBe('running');
    await waitForJobs(path);

    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book'];
    expect(build?.status).toBe('ready');
    expect(build?.rounds.map((r) => [r.n, r.matches, r.reason])).toEqual([
      [1, false, 'First layout'],
      [2, true, 'Fixing what the review found'],
    ]);
    expect(provider.calls.map((c) => c.json?.name)).toEqual(['designer_pdf-layout', 'designer_pdf-review', 'designer_pdf-layout', 'designer_pdf-review']);
    // The reviewer sees the pages; the second layout is told what the review found.
    expect(provider.calls[1]?.messages.at(-1)?.images?.length).toBe(4);
    expect(promptOf(provider.calls[2])).toContain('Page 3: centre the text vertically.');
    // The HTML carries the words and the picture; the designer's CSS is the only styling.
    expect(fake.printed[0]).toContain(`<figure class="picture square" data-id="frog-0001"><img src="data:image/png;base64,${PNG.toString('base64')}" alt="The frog">`);
    expect(fake.printed[0]).toContain('<div class="run"><h1>The pond</h1>');
    expect(await store.exists('output/v0001/builds/childrens-book/r1.pdf')).toBe(true);
    expect(await store.read('output/v0001/builds/childrens-book/r2.css')).toContain('round css');
    expect(await store.read('assistant/pdf-profiles/childrens-book.css')).toContain('round css');

    const view = await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds/1/childrens-book/pdf?download=1` });
    expect(view.headers['content-disposition']).toMatch(/^attachment; filename=".* - Childrens book - v1\.pdf"$/);
    expect(view.rawPayload.subarray(0, 9).toString()).toBe('%PDF-fake');
  });

  // Project N, 2026-12-13: "landscape so that when printed double-sided and cut in half, vertically,
  // the two halves stack" failed three rounds, because CSS cannot put pages on sheets. The
  // designer now chooses the arrangement from the author's words and the printer does it.
  it('puts the pages on sheets and leaves out what the author asked, as the designer understood it', async () => {
    const { app, pid, path, store } = await setup();
    await store.writeVersion(2, { 'draft/chapter-01.md': '# One\n\nMia went down.\n', 'draft/notes-for-later.md': '# Notes\n\nNot for print.\n' });
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-profiles`, payload: { name: 'Spiral draft', description: 'Half-letter pages, printed on letter paper and cut in half for a spiral binding. Leave out the notes for later.' } });
    const understood = 'Half-letter pages, two to a letter sheet, cut down the middle and stacked; the notes for later are left out.';
    const paper = { width: 11, height: 8.5 };
    choices = [{ understood, sheets: 'cut-and-stack', paper, leaveOut: ['notes-for-later.md', 'no-such-file.md'] }, { understood, sheets: 'cut-and-stack', paper, leaveOut: ['notes-for-later.md'] }];
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/spiral-draft`, payload: { confirmed: true } });
    await waitForJobs(path);

    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['spiral-draft'];
    // A file that isn't in the draft is the designer's to fix, never silently ignored.
    expect(build?.rounds.map((r) => r.matches)).toEqual([false, true]);
    expect(build?.rounds[0]?.problems[0]).toContain('"no-such-file.md" was listed to leave out, but there is no such draft file');
    const last = build?.rounds.at(-1);
    expect(last).toMatchObject({ understood, leftOut: ['notes-for-later.md'], sheets: 1, pages: 4 });
    expect(last?.howToPrint).toMatch(/^Print on 11 × 8\.5 in paper, every page double-sided/);
    expect(last?.howToPrint).toContain('Cut the stack of sheets down the middle');
    expect(fake.printed.at(-1)).not.toContain('Not for print.');
    // The PDF to print is the sheets; the single pages are kept beside it for the review.
    expect(new TextDecoder().decode((await store.readBytes('output/v0002/builds/spiral-draft/r2.pdf')).subarray(0, 25))).toBe('%PDF-sheets cut-and-stack');
    expect(await store.exists('output/v0002/builds/spiral-draft/r2-pages.pdf')).toBe(true);
    // The reviewer sees the book pages and the first sheet, and checks the choices against the profile.
    const review = provider.calls.findLast((c) => c.json?.name === 'designer_pdf-review');
    expect(review?.messages.at(-1)?.images?.length).toBe(6);
    expect(promptOf(review)).toContain(`What the designer understood: ${understood}`);
    expect(promptOf(review)).toContain('the last two pictures are the first sheet, front and back');
    // The choices are kept with the layout, so the next build starts from them.
    expect(JSON.parse(await store.read('assistant/pdf-profiles/spiral-draft.layout.json'))).toEqual({ sheets: 'cut-and-stack', paper, leaveOut: ['notes-for-later.md'], understood });
  });

  it('builds again after a build stopped during its review (review fault 9)', async () => {
    const { app, pid, path, store } = await setup();
    let first = true;
    provider = new FakeProvider({
      ...responders,
      'designer_pdf-review': () => {
        if (first) {
          first = false;
          throw new Error('The connection dropped.');
        }
        return { matches: true, problems: [], forAuthor: [], notes: 'Checked.' };
      },
    });
    fake.provider = provider;
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    expect(await store.exists('output/v0001/builds/childrens-book/r1.pdf')).toBe(true);
    expect((await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book']?.status).toBe('failed');

    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book'];
    expect(build?.status).toBe('ready');
    expect(build?.rounds.map((r) => r.n)).toEqual([2]);
    expect(await store.exists('output/v0001/builds/childrens-book/r2.pdf')).toBe(true);
  });

  it('applies the author’s note to the last layout, and can keep it in the profile', async () => {
    const { app, pid, path, store } = await setup();
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/printable-draft`, payload: { confirmed: true } });
    await waitForJobs(path);
    provider.calls.length = 0;
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/printable-draft`, payload: { confirmed: true, note: 'Capitalize chapter titles', remember: true } });
    await waitForJobs(path);

    const layout = promptOf(provider.calls[0]);
    expect(layout).toContain('- Capitalize chapter titles');
    expect(layout).toContain('## The current layout');
    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['printable-draft'];
    expect(build?.rounds.at(-1)?.reason).toBe('Your note: Capitalize chapter titles');
    expect(fake.printed.at(-1)).toContain('text-transform: uppercase');
    expect(await store.read('assistant/pdf-profiles/printable-draft.md')).toContain('## Notes from builds\n\n- Capitalize chapter titles');
  });

  it('never passes a round whose text does not fit its box, whatever the review says', async () => {
    const { app, pid, path } = await setup();
    fake.overflows = [[{ element: 'section.chapter[data-file="chapter-01.md"] > div.run (2nd)', byPx: 48 }]];
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book'];
    expect(build?.rounds.map((r) => r.matches)).toEqual([false, true]);
    expect(build?.rounds[0]?.problems[0]).toMatch(/^section\.chapter\[data-file="chapter-01\.md"\] > div\.run \(2nd\): its content is 0\.50 in taller than its box/);
    expect(promptOf(provider.calls[1])).toContain('## Measured while printing');
    expect(promptOf(provider.calls[2])).toContain('its content is 0.50 in taller than its box');
  });

  it('lets the printer fit type, and never accepts rules written for one chapter', async () => {
    const { app, pid, path } = await setup();
    layouts = ['.chapter[data-file="chapter-01.md"] .run { font-size: 13pt; }', '/* not by data-file */ .run { height: 6in; --fit-min: 14pt; }'];
    fake.fitted = [[], [{ element: 'section.chapter[data-file="chapter-01.md"] > div.run', fromPt: 17, toPt: 15.5 }]];
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book'];
    // The review passed round 1, but the per-chapter rule alone sends it back.
    expect(build?.rounds.map((r) => r.matches)).toEqual([false, true]);
    expect(build?.rounds[0]?.problems[0]).toMatch(/^The CSS targets particular chapters/);
    expect(build?.rounds[1]?.fitted).toEqual(['section.chapter[data-file="chapter-01.md"] > div.run: type made smaller from 17 pt to 15.5 pt so its text fits']);
    // The fitting property is registered, so only the box that sets it is fitted.
    expect(fake.printed[1]).toContain("@property --fit-min { syntax: '<length>'; inherits: false; initial-value: 0px; }");
    const secondReview = promptOf(provider.calls[3]);
    expect(secondReview).toContain('## Fitted while printing');
    expect(secondReview).toContain('## Earlier reviews of this build');
    expect(secondReview).toContain('Round 1 (First layout): fix: The CSS targets particular chapters');
  });

  it('stops for the author instead of another round when only they can settle it', async () => {
    const { app, pid, path } = await setup();
    reviews = [{ matches: true, forAuthor: ['Pages 32 and 34: large type and one page per passage pull against each other.'] }];
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book'];
    expect(build?.rounds).toHaveLength(1);
    expect(build?.rounds[0]).toMatchObject({ matches: true, problems: [], forAuthor: ['Pages 32 and 34: large type and one page per passage pull against each other.'] });
  });

  it('asks again for a malformed review without re-sending the pages', async () => {
    const { app, pid, path, store } = await setup();
    reviews = [{ matches: 'yes' }];
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    const reviewCalls = provider.calls.filter((c) => c.json?.name === 'designer_pdf-review');
    expect(reviewCalls).toHaveLength(2);
    expect(reviewCalls[0]?.messages.at(-1)?.images).toHaveLength(4);
    expect(reviewCalls[1]?.messages.some((m) => m.images?.length)).toBe(false);
    const runs = await store.listFiles('assistant/runs');
    const review = await store.read(runs.find((f) => f.endsWith('designer-pdf-review.md')) ?? '');
    expect(review).toContain('Rejected (');
  });

  it('lets the Producer change a profile when the author takes the designer’s question to chat', async () => {
    const { app, pid, store } = await setup();
    provider = new FakeProvider({
      ...responders,
      producer_chat: () => ({ reply: 'Done.', pdfProfiles: [{ slug: 'childrens-book', name: "Children's book", description: 'Large type; a long passage runs onto a second text page.' }] }),
    });
    fake.provider = provider;
    const turn = await app.inject({ method: 'POST', url: `/api/projects/${pid}/chat`, payload: { text: 'Let long passages run onto a second page.' } });
    expect(promptOf(provider.calls[0])).toContain('### Children\'s book (slug: childrens-book)');
    expect(turn.json().producer.text).toContain('PDF profile saved: Children\'s book.');
    expect(await store.read('assistant/pdf-profiles/childrens-book.md')).toContain('a long passage runs onto a second text page');
  });

  it('waits for the required fields and a first version', async () => {
    const { app, pid } = await setup({ ...ALL_FIELDS, audienceMaturity: '' });
    const run = await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    expect(run.statusCode).toBe(409);
    expect(run.json().error).toMatch(/A build needs these fields first/);
  });

  it('shows the reviewer a whole short book, and the start, facing pairs and end of a long one', () => {
    expect(reviewPages(51)).toHaveLength(51);
    expect(reviewPages(100)).toEqual([1, 2, 3, 4, 5, 30, 31, 50, 51, 70, 71, 99, 100]);
  });

  it('never passes a layout relying on left/right breaks, and fails a picture still on the wrong side', async () => {
    const { app, pid, path } = await setup();
    // Round 1 leans on break-before: left, which Chrome ignores; round 2 uses --page-side but the printer still finds one box on the wrong side.
    layouts = ['figure { break-before: left; }', 'figure { --page-side: left; }', 'figure { --page-side: left; break-before: page; }'];
    fake.arranged = [
      { split: [], blanks: [], wrongSide: [] },
      { split: [{ element: 'section.chapter[data-file="chapter-01.md"] > div.run', pages: 2 }], blanks: ['section.chapter[data-file="chapter-01.md"] > figure.picture'], wrongSide: [{ element: 'section.chapter[data-file="chapter-02.md"] > figure.picture', side: 'left', page: 7 }] },
    ];
    await app.inject({ method: 'POST', url: `/api/projects/${pid}/pdf-builds/childrens-book`, payload: { confirmed: true } });
    await waitForJobs(path);
    const build = (await app.inject({ method: 'GET', url: `/api/projects/${pid}/pdf-builds` })).json<PdfBuildsState>().builds['childrens-book'];
    expect(build?.rounds.map((r) => r.matches)).toEqual([false, false, true]);
    expect(build?.rounds[0]?.problems[0]).toMatch(/^The CSS uses break-before or break-after with left or right, which Chrome ignores/);
    expect(build?.rounds[1]?.problems[0]).toMatch(/^section\.chapter\[data-file="chapter-02\.md"\] > figure\.picture: starts on page 7, not a left-hand page/);
    expect(build?.rounds[1]?.arranged).toEqual([
      'section.chapter[data-file="chapter-01.md"] > div.run: its text shared out over 2 pages',
      'section.chapter[data-file="chapter-01.md"] > figure.picture: a blank page put before it, to start it on its side',
    ]);
    // The reviewer is told what the printer arranged; the third layout sees both earlier rounds, so it keeps round 1's fix.
    expect(promptOf(provider.calls[3])).toContain('## Arranged while printing');
    const third = promptOf(provider.calls[4]);
    expect(third).toContain('## Earlier rounds of this build');
    expect(third).toContain('Round 1 (First layout): fix: The CSS uses break-before or break-after with left or right');
    // The designer is told the truth about left/right breaks, and how to ask the printer instead.
    expect(promptOf(provider.calls[0])).toContain('Chrome ignores break-before / break-after: left and right');
    expect(promptOf(provider.calls[0])).toContain('--split: paragraphs');
  });
});