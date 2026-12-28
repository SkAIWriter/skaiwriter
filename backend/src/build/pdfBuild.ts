import { z } from 'zod';
import { requireModelKey } from '../agents/modelKey';
import { missingRequiredFields, type CostEstimate, type PdfBuild, type PdfBuildsState, type PdfProfile, type PdfRound } from '@skai/shared';
import { BudgetExceededError, runAgent } from '../agents/runner';
import { loadAgent } from '../agents/definitions';
import { createLogger } from '../logger';
import { sortPaths } from '../projects/content';
import { excludedFiles, NOTHING_PUBLISHED, readPublished } from '../projects/publication';
import { PDF_BUILDS_DIR, RUNS_DIR, VERSION_PDF_BUILDS, versionDir } from '../projects/folders';
import { currentJob, startJob } from '../projects/jobs';
import { versionPictures } from '../projects/pictures';
import type { ProjectStore } from '../projects/projectStore';
import { resolveModel } from '../providers/llm/registry';
import { getPrinter } from '../providers/print';
import { joinPath } from '../storage/types';
import { loadPrices, priceFor, usdFor } from '../trace/prices';
import { costSummary, newTraceId } from '../trace/tracer';
import { BOOK_STRUCTURE, bookFacts, bookHtml, type BookInput } from './html';
import { addProfileNote, layoutChoices, layoutChoicesFile, listProfiles, readLayout, readProfile, saveLayout, type PdfLayout } from './profiles';
import { howToPrint, SHEET_ARRANGEMENTS } from '../providers/print/impose';

const log = createLogger('PdfBuild');

/**
 * PDF builds (spec §10.3). The designer agent turns a profile, the author's description of
 * the PDF, into CSS; Chrome prints the book's HTML with it; the designer then looks at
 * pictures of the printed pages and the layout is revised until they match the profile and
 * the author's notes, at most `MAX_ROUNDS` times per run. Every round's PDF and CSS go in
 * the version folder, written once; the state of each build is in assistant/pdf-builds/.
 */
const MAX_ROUNDS = 3;
/** Rendered page width for the review: enough to read body text and judge spacing. */
const REVIEW_WIDTH_PX = 600;
/**
 * Above this many pages, the review sees a sample of them. A sample missed a page whose text
 * was cut off (2026-12-04, a 51-page picture book), so a book this short is checked whole.
 */
const REVIEW_ALL_UP_TO = 64;

// Token guesses for the estimate: the brief (structure, facts, profile, CSS) and the reply.
const DESIGN_TOKENS = { input: 9000, output: 6000 };
const REVIEW_TOKENS = { input: 30000, output: 2000 };

const LayoutOut = z.object({
  understood: z
    .string()
    .describe(
      'What the author asked for, as you understood it, in plain words for the author to confirm: the page size, what is in the book and what is left out, and how the pages go on paper and are printed, cut or folded. No printing jargon.',
    ),
  sheets: z
    .enum(SHEET_ARRANGEMENTS)
    .describe(
      "How the printer puts the book's pages on paper. none: one book page per PDF page. cut-and-stack: two book pages side by side on each sheet, ordered so that the sheets, printed double-sided, cut down the middle and the two piles stacked, give the book in order (for example half-letter pages from letter paper, for a spiral or comb binding). booklet: two pages per sheet, ordered so the stack folds in half into a stapled booklet. Choose from what the author describes, whatever words they use. Your CSS always lays out single book pages.",
    ),
  paper: z
    .object({ width: z.number().describe('Inches across'), height: z.number().describe('Inches down') })
    .describe(
      "The paper the sheets print on, as the sheet is used, from the author's words or what is usual where they are (for example 11 × 8.5 for US Letter turned sideways, 11.69 × 8.27 for A4 turned sideways). Wider than tall puts the two pages side by side; taller than wide puts them one above the other. Pages that don't fit are made smaller. 0 × 0 when sheets is none.",
    ),
  leaveOut: z.array(z.string()).describe('Draft files to leave out of this PDF, by file name, only where the author asked for something to be left out. Empty otherwise.'),
  css: z.string().describe('The complete stylesheet for the book: single book pages'),
  notes: z.string().describe('What you chose where the profile left it open, in a sentence or two'),
});

const ReviewOut = z.object({
  matches: z.boolean().describe('True when the next layout has nothing left to fix: every point of the profile and the notes that a layout can meet is met'),
  problems: z.array(z.string()).describe('Each thing the next layout can fix, as one instruction for the designer naming the pages; empty when it matches'),
  forAuthor: z
    .array(z.string())
    .describe(
      'What only the author can settle, each in plain words naming the pages: two points of the profile that pull against each other here, a choice the profile leaves open that matters, or a problem in the book itself (a picture, the words). Never also in problems. Usually empty.',
    ),
  notes: z.string().describe('What you checked, in a sentence or two'),
});

/** The mechanical check on every layout: rules for one chapter break when the words change. */
const PER_CHAPTER = /data-file|\.chapter\s*:nth-/;
/** Chrome ignores left/right breaks; a layout that relies on them puts pages on the wrong side (Circle Pond v0008, 2026-12-07). */
const SIDE_BREAKS = /break-(?:before|after)\s*:\s*(?:left|right|recto|verso)\b/;
const SIDE_BREAKS_PROBLEM =
  'The CSS uses break-before or break-after with left or right, which Chrome ignores (it adds no blank page). Remove them and set --page-side: left or right on the box instead; the printer adds the blank pages.';
const PER_CHAPTER_PROBLEM =
  'The CSS targets particular chapters (by data-file or position). The words change with every version, so those rules break the next build. Replace them with rules that work for any chapter, using --fit-min for text that may not fit its box.';

export class PdfBuildError extends Error {}

/** Builds running now, by project, version and profile. Their state on disk says "running" too. */
const running = new Set<string>();
const key = (store: ProjectStore, version: number, slug: string) => `${store.projectId}\0${version}\0${slug}`;

function stateFile(version: number, slug: string): string {
  return joinPath(PDF_BUILDS_DIR, `v${String(version).padStart(4, '0')}-${slug}.json`);
}

async function readBuild(store: ProjectStore, version: number, slug: string): Promise<PdfBuild | null> {
  const text = await store.readOptional(stateFile(version, slug));
  if (!text) return null;
  const parsed = JSON.parse(text) as PdfBuild;
  // Rounds from before forAuthor, fitted and arranged were recorded.
  const build = {
    ...parsed,
    rounds: parsed.rounds.map((r) => ({ ...r, forAuthor: r.forAuthor ?? [], fitted: r.fitted ?? [], arranged: r.arranged ?? [], understood: r.understood ?? '', leftOut: r.leftOut ?? [], excluded: r.excluded ?? [], sheets: r.sheets ?? 0, howToPrint: r.howToPrint ?? '' })),
  };
  // A build the server forgot (it restarted mid-build) is not running any more.
  if (build.status === 'running' && !running.has(key(store, version, slug))) return { ...build, status: 'failed', error: 'The build stopped when SkAIWriter restarted. Run it again.' };
  return build;
}

async function writeBuild(store: ProjectStore, build: PdfBuild): Promise<void> {
  await store.writeAssistant(stateFile(build.version, build.profile), `${JSON.stringify({ ...build, updatedAt: new Date().toISOString() }, null, 2)}\n`);
}

/** Why nothing can be built yet, or null. */
async function blockedReason(store: ProjectStore): Promise<string | null> {
  if ((await store.latestVersion()) === 0) return 'Accept a first version to build a PDF';
  if (!Object.keys((await readPublished(store)).files).length) return NOTHING_PUBLISHED;
  const missing = missingRequiredFields(await store.readMeta());
  return missing.length ? `A build needs these fields first: ${missing.map((f) => f.label.toLowerCase()).join(', ')}` : null;
}

/** The most one run can cost: every round designed and reviewed. */
async function estimateRun(store: ProjectStore): Promise<CostEstimate> {
  const def = await loadAgent(store, 'designer');
  const resolved = resolveModel(def.provider, def.model);
  const price = priceFor(loadPrices(), resolved.provider.id, resolved.model);
  const perRound = price ? usdFor(price, DESIGN_TOKENS.input, DESIGN_TOKENS.output, 0) + usdFor(price, REVIEW_TOKENS.input, REVIEW_TOKENS.output, 0) : 0;
  const meta = await store.readMeta();
  const spent = await costSummary(store, meta);
  const usd = perRound * MAX_ROUNDS;
  return {
    usd,
    likelyUsd: perRound,
    inputTokens: (DESIGN_TOKENS.input + REVIEW_TOKENS.input) * MAX_ROUNDS,
    outputTokens: (DESIGN_TOKENS.output + REVIEW_TOKENS.output) * MAX_ROUNDS,
    calls: 2 * MAX_ROUNDS,
    exceedsCap: spent.totalUsd + usd > meta.budget.capUsd,
  };
}

/** Whether a round was printed with the files published now: a PDF made before the author excluded one still holds it. */
function upToDate(round: PdfRound, excluded: string[]): boolean {
  return round.excluded.join('\0') === excluded.join('\0');
}

/** The page counts of the latest version's PDF builds, to size a cover's spine (spec §10.5). */
export async function latestBuildPages(store: ProjectStore): Promise<{ label: string; pages: number }[]> {
  const version = await store.latestVersion();
  if (!version) return [];
  const prefix = `v${String(version).padStart(4, '0')}-`;
  const out: { label: string; pages: number }[] = [];
  const excluded = await excludedFiles(store, await store.readMeta(), version);
  for (const file of await store.listFiles(PDF_BUILDS_DIR).catch(() => [])) {
    const name = file.split('/').pop() ?? '';
    if (!name.startsWith(prefix) || !name.endsWith('.json')) continue;
    const build = await readBuild(store, version, name.slice(prefix.length, -'.json'.length));
    const last = build?.rounds.at(-1);
    if (build && last && upToDate(last, excluded)) out.push({ label: `${build.profileName} PDF of v${String(version).padStart(4, '0')}`, pages: last.pages });
  }
  return out;
}

/** The latest version's builds, by profile slug. No model is asked (the project's home page shows them with no key). */
export async function latestBuilds(store: ProjectStore): Promise<Pick<PdfBuildsState, 'version' | 'profiles' | 'builds' | 'outdated'>> {
  const version = await store.latestVersion();
  const profiles = await listProfiles(store);
  const builds: Record<string, PdfBuild> = {};
  for (const p of profiles) {
    const b = version ? await readBuild(store, version, p.slug) : null;
    if (b) builds[p.slug] = b;
  }
  const excluded = await excludedFiles(store, await store.readMeta(), version);
  const outdated = Object.entries(builds).flatMap(([slug, b]) => {
    const last = b.rounds.at(-1);
    return last && !upToDate(last, excluded) ? [slug] : [];
  });
  return { version, profiles, builds, outdated };
}

/** Profiles, the latest version's builds, and what a run costs. */
export async function pdfBuilds(store: ProjectStore): Promise<PdfBuildsState> {
  const { version, profiles, builds, outdated } = await latestBuilds(store);
  const estimate = await estimateRun(store);
  return { version, profiles, builds, outdated, estimates: Object.fromEntries(profiles.map((p) => [p.slug, estimate])), blocked: await blockedReason(store) };
}

/** The PDF of a build round (the latest when no round is given), for viewing or download. */
export async function buildFile(store: ProjectStore, version: number, slug: string, round?: number): Promise<{ data: Uint8Array; name: string }> {
  const build = await readBuild(store, version, slug);
  const r = round ? build?.rounds.find((x) => x.n === round) : build?.rounds.at(-1);
  if (!build || !r) throw new PdfBuildError('That build has no PDF yet');
  const title = ((await store.readMeta()).fields.workingTitle ?? 'Book').replace(/[^\w .-]+/g, '').trim() || 'Book';
  return { data: await store.readBytes(r.file), name: `${title} - ${build.profileName.replace(/[^\w .-]+/g, '')} - v${version}.pdf` };
}

async function loadBook(store: ProjectStore, version: number): Promise<BookInput & { excluded: string[] }> {
  const draft = await readPublished(store, version);
  const meta = await store.readMeta();
  return {
    title: meta.fields.workingTitle?.trim() || 'Untitled',
    format: meta.fields.targetFormat?.trim() ?? '',
    version,
    chapters: sortPaths(Object.keys(draft.files)).map((file) => ({ file, markdown: draft.files[file] ?? '' })),
    pictures: await versionPictures(store, version, draft.files),
    excluded: draft.excluded,
  };
}

/** The pages the reviewer sees: all of a short book; otherwise the start, facing pairs through the middle, and the end. */
export function reviewPages(count: number): number[] {
  if (count <= REVIEW_ALL_UP_TO) return Array.from({ length: count }, (_, i) => i + 1);
  const pages = new Set([1, 2, 3, 4, 5, count - 1, count]);
  for (const f of [0.3, 0.5, 0.7]) {
    const left = Math.max(2, Math.floor((count * f) / 2) * 2);
    pages.add(left);
    pages.add(left + 1);
  }
  return [...pages].filter((p) => p >= 1 && p <= count).sort((a, b) => a - b);
}

/** Every round so far, for the designer and the reviewer alike: what each fixed, found and left to the author. */
function earlierRounds(build: PdfBuild): string {
  return build.rounds.map((r) => `- Round ${r.n} (${r.reason}): ${r.matches ? 'matched' : `fix: ${r.problems.join(' / ')}`}${r.forAuthor.length ? `; for the author: ${r.forAuthor.join(' / ')}` : ''}. Checked: ${r.notes}`).join('\n');
}

function profileBlock(profile: PdfProfile, notes: PdfBuild['authorNotes']): string {
  return [
    `## The profile: "${profile.name}"\n\n${profile.description}`,
    notes.length ? `## Notes from the author for this build (they outrank the profile; the last is the newest)\n\n${notes.map((n) => `- ${n.text}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/**
 * Run a build of the latest version with a profile, as a background job. A note from the
 * author starts from the build's last layout and changes what the note asks; `remember`
 * also adds the note to the profile, so later builds follow it.
 */
export async function startPdfBuild(store: ProjectStore, slug: string, opts: { note?: string; remember?: boolean } = {}): Promise<PdfBuild> {
  requireModelKey();
  const blocked = await blockedReason(store);
  if (blocked) throw new PdfBuildError(blocked);
  const profile = await readProfile(store, slug);
  if (!profile) throw new PdfBuildError(`No profile "${slug}"`);
  const version = await store.latestVersion();
  if (running.has(key(store, version, slug))) throw new PdfBuildError(`"${profile.name}" is already being built`);
  const estimate = await estimateRun(store);
  if (estimate.exceedsCap) {
    const meta = await store.readMeta();
    throw new BudgetExceededError(`A build may cost up to $${estimate.usd.toFixed(2)}, which would pass the project's spend cap of $${meta.budget.capUsd.toFixed(2)}. Raise the cap in project settings to continue.`);
  }

  const note = opts.note?.trim() ?? '';
  const earlier = await readBuild(store, version, slug);
  const build: PdfBuild = earlier ?? { version, profile: slug, profileName: profile.name, status: 'running', rounds: [], authorNotes: [], updatedAt: '' };
  build.profileName = profile.name;
  build.status = 'running';
  delete build.error;
  if (note) {
    await store.recordAuthorInput('builds', `note ${profile.name}`, `${note}\n`);
    build.authorNotes.push({ at: new Date().toISOString(), text: note });
    if (opts.remember) await addProfileNote(store, slug, note);
  }
  running.add(key(store, version, slug));
  await writeBuild(store, build);

  startJob(
    store.projectId,
    {
      kind: 'pdf-build',
      label: `PDF: ${profile.name}`,
      detail: note ? `Your note: ${note}` : `Version ${version}`,
      onEnd: async (ended, err) => {
        running.delete(key(store, version, slug));
        if (ended.status === 'done') return;
        if (ended.status === 'failed') log.error({ err, projectId: store.projectId, slug }, 'PDF build failed');
        const now = (await readBuild(store, version, slug)) ?? build;
        await writeBuild(store, { ...now, status: 'failed', error: ended.status === 'cancelled' ? 'You stopped the build.' : (ended.error ?? 'The build failed.') });
      },
    },
    async () => {
      await runRounds(store, (await readProfile(store, slug)) ?? profile, build, note);
    },
  );
  return build;
}

/**
 * The next round's number. A round's files are saved, once, before its review, and the round is
 * recorded after it, so a build stopped during the review leaves files no round names. Numbering
 * past them lets the next build run; before 2026-12-06 it tried to write the same files again and
 * that version could never be rebuilt with the profile (review fault 9).
 */
async function nextRound(store: ProjectStore, build: PdfBuild, dir: string): Promise<number> {
  const saved = (await store.listFiles(joinPath(versionDir(build.version), dir)).catch(() => [])).map((f) => Number(/\/r(\d+)\.(pdf|css)$/.exec(f)?.[1] ?? 0));
  return Math.max(build.rounds.length, ...build.rounds.map((r) => r.n), ...saved) + 1;
}

/** The layout a round was printed with: its CSS and the choices saved beside it. */
async function roundLayout(store: ProjectStore, round: PdfRound): Promise<PdfLayout> {
  const base = round.file.replace(/\.pdf$/, '');
  return { css: await store.read(`${base}.css`), ...layoutChoices(await store.readOptional(`${base}.layout.json`)) };
}

/** The designer's current choices, for its own brief and the reviewer's. */
function choicesBlock(layout: PdfLayout): string {
  return [
    `What the designer understood: ${layout.understood || '(not said)'}`,
    `Pages on paper: ${layout.sheets === 'none' ? 'one book page per PDF page' : `${layout.sheets}, two book pages per side of ${layout.paper.width} × ${layout.paper.height} in paper, arranged by the printer`}`,
    `Left out: ${layout.leaveOut.length ? layout.leaveOut.join(', ') : 'nothing'}`,
  ].join('\n');
}

async function runRounds(store: ProjectStore, profile: PdfProfile, build: PdfBuild, note: string): Promise<void> {
  const job = currentJob();
  const traceId = newTraceId();
  const runPath = joinPath(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-pdf-${profile.slug}`);
  const book = await loadBook(store, build.version);
  const printer = getPrinter();
  const last = build.rounds.at(-1);
  let layout: PdfLayout | null = last ? await roundLayout(store, last) : await readLayout(store, profile.slug);
  // A note, or no layout to start from, needs the designer first; otherwise the saved layout is printed and reviewed as it is.
  let problems: string[] = [];
  let fittedBefore: string[] = [];
  let design = !layout || Boolean(note);
  let reason = note ? `Your note: ${note}` : layout ? 'The profile’s last layout' : 'First layout';

  const dir = joinPath(VERSION_PDF_BUILDS, profile.slug);
  for (let i = 0; i < MAX_ROUNDS; i++) {
    const n = await nextRound(store, build, dir);
    if (design || !layout) {
      job?.step(`The designer is laying out the book (round ${n})`);
      const out = await runAgent({
        store,
        agent: 'designer',
        purpose: 'pdf-layout',
        traceId,
        runPath,
        schema: LayoutOut,
        brief: [
          '# Task: lay out this book as a PDF',
          'Say what you understood the author to want, choose how the pages go on paper and what to leave out, and write the complete CSS for the book, following the profile and every note from the author.',
          profileBlock(profile, build.authorNotes),
          BOOK_STRUCTURE,
          `## The book\n\n${bookFacts(book)}`,
          layout ? `## The current layout\n\nChange what the notes and the review ask; keep what works.\n\n${choicesBlock(layout)}\n\n\`\`\`css\n${layout.css}\n\`\`\`` : '',
          problems.length ? `## What the review of the printed pages found\n\n${problems.map((p) => `- ${p}`).join('\n')}` : '',
          fittedBefore.length ? `## Type the printer made smaller last time, to fit\n\n${fittedBefore.map((f) => `- ${f}`).join('\n')}` : '',
          build.rounds.length > 1 ? `## Earlier rounds of this build\n\nKeep what earlier rounds fixed: a later fix must not undo an earlier one.\n\n${earlierRounds(build)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      });
      layout = { css: out.output.css, sheets: out.output.sheets, paper: out.output.paper, leaveOut: out.output.leaveOut, understood: out.output.understood };
    }
    const { css } = layout;

    // Files the author asked to leave out; a name that is no draft file is the designer's to fix.
    const files = new Set(book.chapters.map((c) => c.file));
    const leftOut = layout.leaveOut.filter((f) => files.has(f));
    const unknown = layout.leaveOut.filter((f) => !files.has(f));
    const printedBook = { ...book, chapters: book.chapters.filter((c) => !leftOut.includes(c.file)) };
    if (!printedBook.chapters.length) throw new PdfBuildError('The designer left every draft file out of the book. Say in the profile or a note what the PDF should hold, then build again.');

    job?.step(`Printing the PDF (round ${n})`);
    const printed = await printer.print(bookHtml(printedBook, css), job?.signal);
    const pdf = printed.pdf;
    // Measured, not judged: a box too small for its text hides words, whatever the pages look like.
    const fitted = printed.fitted.map((f) => `${f.element}: type made smaller from ${f.fromPt} pt to ${f.toPt} pt so its text fits`);
    const arranged = [
      ...printed.split.map((x) => `${x.element}: its text shared out over ${x.pages} pages`),
      ...printed.blanks.map((b) => `${b}: a blank page put before it, to start it on its side`),
    ];
    const wrongSide = printed.wrongSide.map((w) => `${w.element}: starts on page ${w.page}, not a ${w.side}-hand page, even after the printer added blank pages. Give it break-before: page and nothing that keeps it with what comes before.`);
    const overflows = printed.overflows.map((o) => `${o.element}: its content is ${(o.byPx / 96).toFixed(2)} in taller than its box, so text is cut off or spills over. Make that box fit its content, for example by letting it grow onto another page.`);
    const pages = await printer.pageCount(pdf);
    // Sheets: the book pages placed two to a side, which CSS cannot do. The PDF to print is then the sheets.
    const arrangement = layout.sheets === 'none' ? null : layout.sheets;
    const imposed = arrangement ? await printer.impose(pdf, arrangement, layout.paper) : null;
    const file = joinPath(versionDir(build.version), dir, `r${n}.pdf`);
    await store.addToVersion(build.version, joinPath(dir, `r${n}.css`), new TextEncoder().encode(css));
    await store.addToVersion(build.version, joinPath(dir, `r${n}.layout.json`), new TextEncoder().encode(layoutChoicesFile(layout)));
    await store.addToVersion(build.version, joinPath(dir, `r${n}.pdf`), imposed?.pdf ?? pdf);
    if (imposed) await store.addToVersion(build.version, joinPath(dir, `r${n}-pages.pdf`), pdf);

    job?.step(`The designer is checking the pages (round ${n})`);
    const reviewed = reviewPages(pages);
    const images = await printer.render(pdf, reviewed, REVIEW_WIDTH_PX);
    // The first sheet, front and back, so the reviewer sees the pages placed on paper.
    const sheetImages = imposed ? await printer.render(imposed.pdf, imposed.sheets ? [1, 2] : [], REVIEW_WIDTH_PX * 2) : [];
    const review = await runAgent({
      store,
      agent: 'designer',
      purpose: 'pdf-review',
      traceId,
      runPath,
      schema: ReviewOut,
      images: [...images, ...sheetImages].map((img) => ({ mime: img.mime, base64: Buffer.from(img.data).toString('base64') })),
      brief: [
        '# Task: check the printed PDF against the profile',
        `The book has ${pages} pages. The first ${images.length} pictures sent with this brief are book pages ${images.map((img) => img.page).join(', ')}, in that order.`,
        imposed
          ? `The printer then put the book pages on ${imposed.sheets} sheets of ${imposed.paper.width} × ${imposed.paper.height} in paper, two pages a side, as ${layout.sheets}${imposed.scale < 1 ? `, made smaller to ${Math.floor(imposed.scale * 100)}% to fit` : ''}; the last two pictures are the first sheet, front and back. The printer does this, not the CSS: judge the single book pages for the layout, and the sheet only for whether pages sit on it as the author asked. Blank halves pad the book to a multiple of four pages.`
          : '',
        'Check every point of the profile and every note from the author that these pages show. Report what a layout can fix as problems, naming the pages. Report only what you can see.',
        "Check also that what the designer understood, how the pages go on paper and what was left out match what the author asked. A mismatch is a problem for the designer: say what the author asked for. A file is left out only when the author asked for it to be.",
        'When two points of the profile pull against each other on these pages (for example, large type and the words fitting one page), or the fault is in the book itself (a picture, the words), the layout cannot settle it: put it in forAuthor, not problems. The author decides, and the next build follows.',
        build.rounds.length ? `## Earlier reviews of this build\n\nStay consistent with them: don't send back what an earlier review accepted unless the profile or a note requires it.\n\n${earlierRounds(build)}` : '',
        profileBlock(profile, build.authorNotes),
        `## The book\n\n${bookFacts(book)}`,
        `## The designer's choices\n\n${choicesBlock(layout)}`,
        `## The CSS it was printed with\n\n\`\`\`css\n${css}\n\`\`\``,
        overflows.length ? `## Measured while printing\n\nThese boxes are too small for their content:\n${overflows.map((o) => `- ${o}`).join('\n')}` : '',
        fitted.length ? `## Fitted while printing\n\nThe printer made this type smaller so the text fits, as the CSS allows (--fit-min):\n${fitted.map((f) => `- ${f}`).join('\n')}` : '',
        arranged.length ? `## Arranged while printing\n\nThe printer did this, as the CSS asks (--split, --page-side):\n${arranged.map((a) => `- ${a}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });

    const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const guard = [
      ...(PER_CHAPTER.test(rules) ? [PER_CHAPTER_PROBLEM] : []),
      ...(SIDE_BREAKS.test(rules) ? [SIDE_BREAKS_PROBLEM] : []),
      ...unknown.map((f) => `"${f}" was listed to leave out, but there is no such draft file. Use the file names in the book's list.`),
    ];
    const found = [...guard, ...overflows, ...wrongSide, ...(review.output.matches ? [] : review.output.problems)];
    // What the author must settle never sends the layout round again; it waits for them.
    const matches = !found.length;
    const round: PdfRound = {
      n,
      reason,
      file,
      pages,
      reviewed,
      matches,
      problems: found,
      forAuthor: review.output.forAuthor,
      fitted,
      arranged,
      notes: review.output.notes,
      understood: layout.understood,
      leftOut,
      excluded: book.excluded,
      sheets: imposed?.sheets ?? 0,
      howToPrint: arrangement && imposed ? howToPrint(arrangement, imposed) : '',
    };
    build.rounds.push(round);
    await writeBuild(store, build);
    if (round.matches) break;
    problems = round.problems;
    fittedBefore = fitted;
    design = true;
    reason = 'Fixing what the review found';
  }

  if (layout) await saveLayout(store, profile.slug, layout);
  build.status = 'ready';
  await writeBuild(store, build);
  log.info({ projectId: store.projectId, profile: profile.slug, rounds: build.rounds.length, matches: build.rounds.at(-1)?.matches }, 'PDF build ready');
}
