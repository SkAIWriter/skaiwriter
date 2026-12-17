import { randomBytes } from 'node:crypto';
import { requireModelKey } from '../agents/modelKey';
import { z } from 'zod';
import {
  coverGeometry,
  coverSizeProblem,
  CoverSizeSchema,
  CoverWordsSchema,
  DEFAULT_COVER_SIZE,
  MM_PER_IN,
  type CostEstimate,
  type CoverArt,
  type CoverGeometry,
  type CoverRound,
  type CoverRunRequest,
  type CoverSettings,
  type CoverStudio,
  type CoverVersion,
} from '@skai/shared';
import { checkSpendCap, runAgent } from '../agents/runner';
import { loadAgent } from '../agents/definitions';
import { createLogger } from '../logger';
import { COVER_ART_DIR, COVER_RECORD, COVER_SETTINGS, COVER_STATE, coverDir, RUNS_DIR } from '../projects/folders';
import { currentJob, startJob } from '../projects/jobs';
import { attemptBytes, EXT, listImages, readImage, shownAttempt } from '../projects/pictures';
import type { ProjectStore } from '../projects/projectStore';
import { imageModel, imageModels, type ImageModel, type ReferenceImage } from '../providers/image';
import { resolveModel } from '../providers/llm/registry';
import { ProviderNotConfiguredError } from '../providers/llm/types';
import { getPrinter } from '../providers/print';
import { joinPath } from '../storage/types';
import { loadPrices, priceFor, usdFor } from '../trace/prices';
import { costSummary, newTraceId } from '../trace/tracer';
import { paintPicture, perImageUsd, readStyle } from '../producer/images';
import { COVER_STRUCTURE, coverFacts, coverHtml, type CoverInput } from './coverHtml';
import { pictureSize } from './html';
import { latestBuildPages } from './pdfBuild';

const log = createLogger('Cover');

/**
 * The cover maker (spec §10.5). An image model paints the wraparound art with no words; the
 * designer sets the words over it in the three panels; Chrome prints it at the exact size;
 * the designer looks at the result and revises the type, at most `MAX_ROUNDS` times. Each run
 * writes one cover version, all at once, in output/covers/cNNNN/.
 */
const MAX_ROUNDS = 3;
/** Wide enough for the reviewer to read the spine and the back text. */
const REVIEW_WIDTH_PX = 1800;
/** The art as the designer sees it while laying out. */
const ART_PREVIEW_PX = 1200;

// Token guesses for the estimate: a brief with the structure, the words and one picture, and the reply.
const LAYOUT_TOKENS = { input: 8000, output: 5000 };
const REVIEW_TOKENS = { input: 9000, output: 1500 };

const CoverLayoutOut = z.object({
  css: z.string().describe('The complete stylesheet for the words on the cover'),
  notes: z.string().describe('What you chose where the design left it open, in a sentence or two'),
});

const CoverReviewOut = z.object({
  matches: z.boolean().describe('True when the type has nothing left to fix: every word reads clearly over the art, and the design and the notes are met as far as type can meet them'),
  problems: z.array(z.string()).describe('Each thing the next layout of the words can fix, as one instruction for the designer naming the panel; empty when it matches'),
  forAuthor: z
    .array(z.string())
    .describe('What type cannot fix and only the author can settle, in plain words: a fault in the art (painted letters, a busy area where words must go, a subject cut by the spine), the words themselves, or the size. Never also in problems. Usually empty.'),
  notes: z.string().describe('What you checked, in a sentence or two'),
});

/** Said to the image model before the author's design. Fixed wording, never derived from the story. */
function artBrief(g: CoverGeometry, opts: { hasSubtitle: boolean; style: string; references: number; changing: string }): string {
  const pct = (n: number) => Math.round((n / g.fullWidth) * 100);
  const back = g.trim.x + (g.trim.width - g.spine) / 2;
  const unit = g.unit === 'mm' ? 'mm' : 'inches';
  return [
    `Paint one single, continuous, seamless painting, ${g.fullWidth} ${unit} wide by ${g.fullHeight} ${unit} tall. It will be printed as a book's wraparound cover, but paint it as one unbroken scene, like a single canvas: no panels, frames, borders, bands, strips, seams, blocks of flat colour or changes of style anywhere. Sky, sea, land and light flow freely across the whole width.`,
    `For your composition only (do not mark these anywhere): the right ${pct(g.fullWidth - back - g.spine)}% of the picture becomes the front cover, so put the main subject there; a narrow vertical line of the scene about ${pct(back)}% from the left edge becomes the spine; the left ${pct(back)}% becomes the back cover. The outer ${g.trim.x} ${unit} on every edge is trimmed off, so carry the painting right to the edges and keep nothing important there.`,
    `Paint no words, letters, numbers, logos or barcodes. Type is set over the painting afterwards: the title${opts.hasSubtitle ? ', a subtitle' : ''} near the top of the front and the author's name near its bottom, and a paragraph on the back. Let the painting be naturally quieter where they go (open sky, still water, soft shadow), painted with the same brushwork as the rest${g.barcode ? ', and quieter again at the bottom right of the back, where the barcode goes' : ''}.`,
    'Make the front strong on its own: it is seen as a small thumbnail in shops.',
    opts.style ? `The book's art style: ${opts.style}` : '',
    opts.references ? `The attached pictures${opts.changing ? ', after the first,' : ''} are illustrations from the book. Keep its characters looking the same and match their style.` : '',
    opts.changing ? `The first attached picture is the current cover art. Paint it again with this change, keeping everything else as it is: ${opts.changing}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

export class CoverError extends Error {}

/* ---------- State on disk ---------- */

interface CoverState {
  /** The cover the author uses; null means the newest. */
  current: number | null;
  run: { status: 'running' | 'failed'; error?: string; startedAt: string; art?: string } | null;
}

const running = new Set<string>();

async function readState(store: ProjectStore): Promise<CoverState> {
  const text = await store.readOptional(COVER_STATE);
  const state: CoverState = text ? (JSON.parse(text) as CoverState) : { current: null, run: null };
  // A run the server forgot (it restarted mid-run) is not running any more.
  if (state.run?.status === 'running' && !running.has(store.projectId)) state.run = { ...state.run, status: 'failed', error: 'The run stopped when SkAIWriter restarted. Run it again.' };
  return state;
}

async function writeState(store: ProjectStore, state: CoverState): Promise<void> {
  await store.writeAssistant(COVER_STATE, `${JSON.stringify(state, null, 2)}\n`);
}

/** The author's last cover settings: size, words and design. */
export async function readSettings(store: ProjectStore): Promise<CoverSettings> {
  const text = await store.readOptional(COVER_SETTINGS);
  if (text) return JSON.parse(text) as CoverSettings;
  const title = (await store.readMeta()).fields.workingTitle?.trim() ?? '';
  return { size: DEFAULT_COVER_SIZE, words: { title, subtitle: '', author: '', spine: title, back: '' }, design: '', model: null, references: [], useStyle: true };
}

export async function readCoverVersion(store: ProjectStore, n: number): Promise<CoverVersion> {
  const text = await store.readOptional(joinPath(coverDir(n), COVER_RECORD));
  if (!text) throw new CoverNotFoundError(`There is no cover c${String(n).padStart(4, '0')}`);
  return JSON.parse(text) as CoverVersion;
}

export class CoverNotFoundError extends Error {}

/** The cover the author chose, or the newest; null when there is none. */
export async function currentCover(store: ProjectStore): Promise<CoverVersion | null> {
  const n = (await readState(store)).current ?? (await store.latestCover());
  return n ? readCoverVersion(store, n) : null;
}

async function readArt(store: ProjectStore, id: string): Promise<{ art: CoverArt; data: Uint8Array }> {
  const text = await store.readOptional(joinPath(COVER_ART_DIR, `${id}.json`));
  if (!text) throw new CoverError('That art is no longer there. Paint new art.');
  const art = JSON.parse(text) as CoverArt;
  return { art, data: await store.readBytes(art.file) };
}

/* ---------- Estimates ---------- */

async function layoutEstimate(store: ProjectStore): Promise<CostEstimate> {
  const def = await loadAgent(store, 'designer');
  const resolved = resolveModel(def.provider, def.model);
  const price = priceFor(loadPrices(), resolved.provider.id, resolved.model);
  const perRound = price ? usdFor(price, LAYOUT_TOKENS.input, LAYOUT_TOKENS.output, 0) + usdFor(price, REVIEW_TOKENS.input, REVIEW_TOKENS.output, 0) : 0;
  const spent = await costSummary(store, await store.readMeta());
  const usd = perRound * MAX_ROUNDS;
  return {
    usd,
    likelyUsd: perRound * 2,
    inputTokens: (LAYOUT_TOKENS.input + REVIEW_TOKENS.input) * MAX_ROUNDS,
    outputTokens: (LAYOUT_TOKENS.output + REVIEW_TOKENS.output) * MAX_ROUNDS,
    calls: 2 * MAX_ROUNDS,
    exceedsCap: spent.totalUsd + usd > spent.capUsd,
  };
}

function withArt(base: CostEstimate, artUsd: number, capLeft: number): CostEstimate {
  const usd = base.usd + artUsd;
  return { ...base, usd, likelyUsd: (base.likelyUsd ?? base.usd) + artUsd, exceedsCap: usd > capLeft };
}

/* ---------- The studio ---------- */

/** How many cover versions there are, and the one in use (the author's pick, or the newest). No model is asked. */
export async function coverSummary(store: ProjectStore): Promise<{ count: number; current: number | null }> {
  const latest = await store.latestCover();
  return { count: latest, current: (await readState(store)).current ?? (latest || null) };
}

export async function coverStudio(store: ProjectStore): Promise<CoverStudio> {
  const state = await readState(store);
  const latest = await store.latestCover();
  const versions: CoverVersion[] = [];
  for (let n = latest; n >= 1; n--) {
    const v = await readCoverVersion(store, n).catch(() => null);
    if (v) versions.push(v);
  }
  const models = imageModels();
  const keep = await layoutEstimate(store);
  const spent = await costSummary(store, await store.readMeta());
  const capLeft = spent.capUsd - spent.totalUsd;
  return {
    settings: await readSettings(store),
    versions,
    current: (await coverSummary(store)).current,
    run: state.run ? { status: state.run.status, error: state.run.error, startedAt: state.run.startedAt, hasArt: Boolean(state.run.art) } : null,
    models: models.map((m) => ({ id: `${m.provider}/${m.model}`, label: m.label, note: m.paintsLarge ? `${m.note}. Paints covers at 4K.` : m.note, estimateUsd: perImageUsd(m, true), maxReferences: m.maxReferences })),
    defaultModel: models[0] ? `${models[0].provider}/${models[0].model}` : null,
    pictures: (await listImages(store)).map((r) => ({ id: r.id, caption: r.caption, chosen: r.chosen, attempts: r.attempts.length })),
    hasStyle: Boolean(await readStyle(store)),
    pageCounts: await latestBuildPages(store),
    estimates: { keep, new: Object.fromEntries(models.map((m) => [`${m.provider}/${m.model}`, withArt(keep, perImageUsd(m, true) ?? 0, capLeft)])) },
    workingTitle: (await store.readMeta()).fields.workingTitle?.trim() ?? '',
  };
}

export async function chooseCover(store: ProjectStore, n: number): Promise<CoverStudio> {
  await readCoverVersion(store, n);
  await writeState(store, { ...(await readState(store)), current: n });
  return coverStudio(store);
}

/** One of a cover version's files, for viewing or download. */
export async function coverFile(store: ProjectStore, n: number, kind: 'png' | 'pdf' | 'art'): Promise<{ data: Uint8Array; mime: string; name: string }> {
  const v = await readCoverVersion(store, n);
  const title = v.words.title.replace(/[^\w .-]+/g, '').trim() || 'Book';
  const tag = `c${String(n).padStart(4, '0')}`;
  if (kind === 'pdf') return { data: await store.readBytes(v.files.pdf), mime: 'application/pdf', name: `${title} - cover ${tag}.pdf` };
  if (kind === 'png') return { data: await store.readBytes(v.files.png), mime: 'image/png', name: `${title} - cover ${tag}.png` };
  return { data: await store.readBytes(v.files.art), mime: v.art.mime, name: `${title} - cover art ${tag}.${EXT[v.art.mime] ?? 'png'}` };
}

/* ---------- A run ---------- */

/**
 * Make a cover version, as a background job: new art (or the art of `from`, or of the last run
 * that failed after painting), then the words laid out and reviewed.
 */
export async function startCover(store: ProjectStore, req: CoverRunRequest): Promise<CoverStudio> {
  requireModelKey();
  const size = CoverSizeSchema.parse(req.size);
  const words = CoverWordsSchema.parse(req.words);
  const problem = coverSizeProblem(size);
  if (problem) throw new CoverError(problem);
  if (running.has(store.projectId)) throw new CoverError('A cover is being made already. Wait for it to finish, or stop it in Tasks.');
  const state = await readState(store);
  const from = req.from ? await readCoverVersion(store, req.from) : null;
  const note = req.note.trim();
  const design = req.design.trim();

  // The art to keep: the version's, or the art a failed run already paid for.
  const keptArt = req.art === 'keep' ? (from ? from.art.id : state.run?.art) : undefined;
  if (req.art === 'keep' && !keptArt) throw new CoverError('There is no art to keep yet. Paint new art.');
  const model = req.art === 'new' ? (req.model ? imageModel(req.model) : (imageModels()[0] ?? null)) : null;
  if (req.art === 'new' && !model) throw new ProviderNotConfiguredError('Painting cover art needs an image model: add a Gemini or OpenAI key, set with the key icon (top right).');
  if (req.art === 'new' && !design && !note) throw new CoverError('Describe the cover’s design first.');

  const keep = await layoutEstimate(store);
  await checkSpendCap(store, keep.usd + (model ? perImageUsd(model, true) ?? 0 : 0), 'This cover');

  const settings: CoverSettings = { size, words, design, model: req.model, references: req.references, useStyle: req.useStyle };
  await store.writeAssistant(COVER_SETTINGS, `${JSON.stringify(settings, null, 2)}\n`);
  const authorRef = await store.recordAuthorInput(
    'covers',
    note ? 'cover note' : 'cover',
    [
      `# Cover${from ? ` from c${String(from.n).padStart(4, '0')}` : ''}`,
      note ? `## What to change\n\n${note}` : '',
      `## Design\n\n${design || '(none)'}`,
      `## Words\n\n${JSON.stringify(words, null, 2)}`,
      `## Size\n\n${JSON.stringify(size, null, 2)}`,
      `Art: ${req.art === 'keep' ? 'kept' : `new, from ${model?.provider}/${model?.model}`}`,
    ]
      .filter(Boolean)
      .join('\n\n') + '\n',
  );

  running.add(store.projectId);
  await writeState(store, { ...state, run: { status: 'running', startedAt: new Date().toISOString() } });
  startJob(
    store.projectId,
    {
      kind: 'cover',
      label: 'Cover',
      detail: note ? `Your note: ${note}` : req.art === 'new' ? 'New art and type' : 'New type on the same art',
      onEnd: async (ended, err) => {
        running.delete(store.projectId);
        if (ended.status === 'done') return;
        if (ended.status === 'failed') log.error({ err, projectId: store.projectId }, 'Cover failed');
        const now = await readState(store);
        await writeState(store, { ...now, run: { ...(now.run ?? { startedAt: new Date().toISOString() }), status: 'failed', error: ended.status === 'cancelled' ? 'You stopped the cover.' : (ended.error ?? 'The cover failed.') } });
      },
    },
    async () => {
      const job = currentJob();
      let art: { art: CoverArt; data: Uint8Array };
      if (keptArt) art = await readArt(store, keptArt);
      else {
        job?.step('Painting the cover art');
        art = await paintArt(store, { geometry: coverGeometry(size), design, note, words, settings, model: model!, from, authorRef });
        // Saved before the type is laid out, so a run that fails from here keeps its art.
        const now = await readState(store);
        await writeState(store, { ...now, run: { ...(now.run ?? { status: 'running', startedAt: new Date().toISOString() }), art: art.art.id } });
      }
      const version = await layOut(store, { size, words, design, note, from, art });
      await writeState(store, { current: null, run: null });
      log.info({ projectId: store.projectId, cover: version.n, rounds: version.rounds.length }, 'Cover ready');
    },
  );
  return coverStudio(store);
}

async function paintArt(
  store: ProjectStore,
  run: { geometry: CoverGeometry; design: string; note: string; words: CoverRunRequest['words']; settings: CoverSettings; model: ImageModel; from: CoverVersion | null; authorRef: string },
): Promise<{ art: CoverArt; data: Uint8Array }> {
  const { model, from } = run;
  const references: ReferenceImage[] = [];
  // Changing earlier art: that art goes first, so the model edits it.
  const changing = from && run.note ? run.note : '';
  if (changing && from) references.push({ data: await store.readBytes(from.files.art), mime: from.art.mime });
  const sent: string[] = [];
  for (const id of [...new Set(run.settings.references)].slice(0, Math.max(0, model.maxReferences - references.length))) {
    const record = await readImage(store, id).catch(() => null);
    const shown = record ? shownAttempt(record) : null;
    if (!record || !shown) continue;
    references.push(await attemptBytes(store, record, shown.n));
    sent.push(id);
  }
  const style = run.settings.useStyle ? await readStyle(store) : '';
  const prompt = [artBrief(run.geometry, { hasSubtitle: Boolean(run.words.subtitle.trim()), style, references: sent.length, changing }), run.design ? `The author's design for this cover:\n\n${run.design}` : ''].filter(Boolean).join('\n\n');
  const result = await paintPicture(store, model, { prompt, shape: 'landscape', aspect: run.geometry.fullWidth / run.geometry.fullHeight, large: true, references });
  const dims = pictureSize(result.data, result.mime) ?? { width: 0, height: 0 };
  const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}`;
  const file = joinPath(COVER_ART_DIR, `${id}.${EXT[result.mime] ?? 'png'}`);
  await store.writeAssistantBytes(file, result.data);
  const art: CoverArt = {
    id,
    model: `${model.provider}/${model.model}`,
    design: run.design,
    note: changing,
    from: changing && from ? from.art.id : null,
    references: sent,
    prompt,
    file,
    mime: result.mime,
    width: dims.width,
    height: dims.height,
    at: new Date().toISOString(),
    authorRef: run.authorRef,
  };
  await store.writeAssistant(joinPath(COVER_ART_DIR, `${id}.json`), `${JSON.stringify(art, null, 2)}\n`);
  return { art, data: result.data };
}

/** The art's resolution on the printed cover: it is scaled to cover the whole of it. */
function artDpi(g: CoverGeometry, art: CoverArt): number {
  const inches = (n: number) => (g.unit === 'mm' ? n / MM_PER_IN : n);
  if (!art.width || !art.height) return 0;
  return Math.round(Math.min(art.width / inches(g.fullWidth), art.height / inches(g.fullHeight)));
}

async function layOut(
  store: ProjectStore,
  run: { size: CoverRunRequest['size']; words: CoverRunRequest['words']; design: string; note: string; from: CoverVersion | null; art: { art: CoverArt; data: Uint8Array } },
): Promise<CoverVersion> {
  const job = currentJob();
  const traceId = newTraceId();
  const runPath = joinPath(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-cover`);
  const printer = getPrinter();
  const geometry = coverGeometry(run.size);
  const cover: CoverInput = { geometry, words: run.words, art: { data: run.art.data, mime: run.art.art.mime } };
  const preview = await printer.preview(run.art.data, ART_PREVIEW_PX);
  const artImage = { mime: preview.mime, base64: Buffer.from(preview.data).toString('base64') };
  const dpi = artDpi(geometry, run.art.art);

  let css = run.from ? await store.read(run.from.files.css) : '';
  let problems: string[] = [];
  const rounds: CoverRound[] = [];
  let pdf: Uint8Array = new Uint8Array();

  const context = [
    `## The design, in the author's words\n\n${run.design || '(none given)'}`,
    run.note ? `## The author's note for this cover (it outranks the design)\n\n${run.note}` : '',
    `## The cover\n\n${coverFacts(cover)}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  for (let n = 1; n <= MAX_ROUNDS; n++) {
    job?.step(`The designer is setting the words (round ${n})`);
    const out = await runAgent({
      store,
      agent: 'designer',
      purpose: 'cover-layout',
      traceId,
      runPath,
      schema: CoverLayoutOut,
      images: [artImage],
      brief: [
        '# Task: set the words on this book cover',
        'Write the CSS for the cover’s words, following the design and the author’s note. The picture sent with this brief is the cover art, the whole wraparound: back on the left, spine, front on the right. Place and colour the words so they read clearly over it and suit it.',
        COVER_STRUCTURE,
        context,
        css ? `## The current CSS\n\nChange what the note and the review ask; keep what works.\n\n\`\`\`css\n${css}\n\`\`\`` : '',
        problems.length ? `## What the review of the printed cover found\n\n${problems.map((p) => `- ${p}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });
    css = out.output.css;

    job?.step(`Printing the cover (round ${n})`);
    const printed = await printer.print(coverHtml(cover, css), job?.signal);
    pdf = printed.pdf;
    const measured = [
      ...printed.outside.map((o) => `${o.element}: its words go ${(o.byPx / 96).toFixed(2)} in outside its panel or over the barcode box. Keep every word inside its panel.`),
      ...printed.overflows.map((o) => `${o.element}: its content is ${(o.byPx / 96).toFixed(2)} in taller than its box, so words are cut off.`),
    ];
    const [shot] = await printer.render(pdf, [1], Math.min(REVIEW_WIDTH_PX, geometry.px.width));

    job?.step(`The designer is checking the cover (round ${n})`);
    const review = await runAgent({
      store,
      agent: 'designer',
      purpose: 'cover-review',
      traceId,
      runPath,
      schema: CoverReviewOut,
      images: shot ? [{ mime: shot.mime, base64: Buffer.from(shot.data).toString('base64') }] : [],
      brief: [
        '# Task: check the printed cover',
        'The picture sent with this brief is the whole printed cover, bleed included: back on the left, spine in the middle, front on the right. The outer edge is trimmed off.',
        'Check that every word is spelled as given, reads clearly over the art, and sits well; that the spine text runs along the spine, centred; that the front works as a small thumbnail; and that the design and the note are met as far as type can meet them. Report what the next layout of the words can fix as problems. What only the author can settle (the art, the words themselves, the size) goes in forAuthor.',
        rounds.length ? `## Earlier reviews of this cover\n\nStay consistent with them.\n\n${rounds.map((r) => `- Round ${r.n}: ${r.matches ? 'matched' : `fix: ${r.problems.join(' / ')}`}. Checked: ${r.notes}`).join('\n')}` : '',
        context,
        `## The CSS it was printed with\n\n\`\`\`css\n${css}\n\`\`\``,
        measured.length ? `## Measured while printing\n\n${measured.map((m) => `- ${m}`).join('\n')}` : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    });

    const found = [...measured, ...(review.output.matches ? [] : review.output.problems)];
    rounds.push({ n, matches: !found.length, problems: found, forAuthor: review.output.forAuthor, notes: review.output.notes });
    if (!found.length) break;
    problems = found;
  }

  job?.step('Saving the cover');
  const [png] = await printer.render(pdf, [1], geometry.px.width, 'png');
  if (!png) throw new CoverError('The printed cover had no page to save.');
  const n = (await store.latestCover()) + 1;
  const dir = coverDir(n);
  const artName = `art.${EXT[run.art.art.mime] ?? 'png'}`;
  const version: CoverVersion = {
    n,
    createdAt: new Date().toISOString(),
    size: run.size,
    geometry,
    words: run.words,
    design: run.design,
    note: run.note,
    from: run.from?.n ?? null,
    art: run.art.art,
    artDpi: dpi,
    rounds,
    files: { png: joinPath(dir, 'cover.png'), pdf: joinPath(dir, 'cover.pdf'), css: joinPath(dir, 'cover.css'), art: joinPath(dir, artName) },
  };
  await store.writeCover(n, { [COVER_RECORD]: `${JSON.stringify(version, null, 2)}\n`, 'cover.css': css }, { 'cover.png': png.data, 'cover.pdf': pdf, [artName]: run.art.data });
  return version;
}
