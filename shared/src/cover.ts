import { z } from 'zod';

/**
 * Covers (spec §10.5): a printed book's full wraparound cover, back on the left, then the
 * spine, front on the right. The size is worked out here, once, from the author's trim size,
 * page count and paper, so the dialog shows it as the author types and the backend lays the
 * cover out with the same numbers.
 */

export const COVER_UNITS = ['in', 'mm'] as const;
export type CoverUnit = (typeof COVER_UNITS)[number];
export const MM_PER_IN = 25.4;
/** Printers ask for 300 DPI; the PNG is rendered at it. */
export const COVER_DPI = 300;
/** Below this the spine carries no words: about 8 pt type inside the spine's own margins. */
export const SPINE_TEXT_MIN_IN = 0.2;
/** Words on the spine stay this far from its folds (KDP's figure). */
export const SPINE_SAFE_IN = 0.0625;
/** The printer's barcode box on the back cover, bottom right, this far inside the trim (KDP's figures). */
export const BARCODE_IN = { width: 2, height: 1.2, inset: 0.25 } as const;

/**
 * Paper thickness per page, in inches, as the printers publish it. Thickness is per page, not
 * per leaf: a 300-page book on white paper has a 300 × 0.002252 = 0.676 in spine. A printer
 * that gives pages per inch (PPI) means 1 ÷ PPI per page.
 */
export const PAPER_PRESETS = [
  { id: 'kdp-white', label: 'White paper, black ink (Amazon KDP)', inPerPage: 0.002252 },
  { id: 'kdp-cream', label: 'Cream paper, black ink (Amazon KDP)', inPerPage: 0.0025 },
  { id: 'kdp-standard-color', label: 'White paper, standard colour (Amazon KDP)', inPerPage: 0.002252 },
  { id: 'kdp-premium-color', label: 'White paper, premium colour (Amazon KDP)', inPerPage: 0.002347 },
] as const;
export const CUSTOM_PAPER = 'custom';

const positive = z.number().positive().finite();

export const CoverSizeSchema = z.object({
  unit: z.enum(COVER_UNITS),
  trimWidth: positive,
  trimHeight: positive,
  pageCount: z.number().int().positive(),
  /** A preset id from PAPER_PRESETS, or "custom". */
  paper: z.string(),
  /** Thickness of one page, in `unit`. */
  paperPerPage: positive,
  bleed: z.number().nonnegative().finite(),
  /** The spine from the printer's own calculator, in `unit`; null to work it out from the pages. */
  spine: positive.nullable(),
  /** How far words stay inside the trim on the front and back, in `unit`. */
  safeMargin: z.number().nonnegative().finite(),
  /** Keep the printer's barcode box clear on the back. */
  barcode: z.boolean(),
});
export type CoverSize = z.infer<typeof CoverSizeSchema>;

export const CoverWordsSchema = z.object({
  title: z.string().max(300),
  subtitle: z.string().max(500),
  author: z.string().max(300),
  spine: z.string().max(300),
  /** The back-cover text: a blurb, quotes, a short bio. Blank lines separate paragraphs. */
  back: z.string().max(6000),
});
export type CoverWords = z.infer<typeof CoverWordsSchema>;

export const DEFAULT_COVER_SIZE: CoverSize = {
  unit: 'in',
  trimWidth: 6,
  trimHeight: 9,
  pageCount: 200,
  paper: 'kdp-white',
  paperPerPage: 0.002252,
  bleed: 0.125,
  spine: null,
  safeMargin: 0.125,
  barcode: true,
};

/** A box on the cover, measured from its top-left corner (bleed included), in the cover's unit. */
export interface CoverRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CoverGeometry {
  unit: CoverUnit;
  /** The spine used: the author's own, or pages × thickness. */
  spine: number;
  /** pages × thickness, shown beside an override. */
  spineFromPages: number;
  fullWidth: number;
  fullHeight: number;
  /** The whole cover at COVER_DPI. */
  px: { width: number; height: number };
  /** Where the trim falls: the edges of the printed book. */
  trim: CoverRect;
  /** Where the words may go on each part: inside the trim and the safe margin. */
  panels: { back: CoverRect; spine: CoverRect; front: CoverRect };
  /** The barcode box on the back, when kept clear. */
  barcode: CoverRect | null;
  /** The spine is wide enough for words. */
  spineText: boolean;
}

const round = (n: number, places = 4) => Math.round(n * 10 ** places) / 10 ** places;
const toIn = (unit: CoverUnit, n: number) => (unit === 'mm' ? n / MM_PER_IN : n);
const fromIn = (unit: CoverUnit, n: number) => (unit === 'mm' ? n * MM_PER_IN : n);

/** The full cover from the author's numbers: bleed, back, spine, front, bleed across; bleed, trim, bleed down. */
export function coverGeometry(size: CoverSize): CoverGeometry {
  const { unit, trimWidth: tw, trimHeight: th, bleed: b, safeMargin: safe } = size;
  const spineFromPages = round(size.pageCount * size.paperPerPage);
  const spine = size.spine ?? spineFromPages;
  const fullWidth = round(2 * b + 2 * tw + spine);
  const fullHeight = round(2 * b + th);
  const spineSafe = Math.min(fromIn(unit, SPINE_SAFE_IN), spine / 4);
  const panel = (x: number, width: number, inset: number): CoverRect => ({ x: round(x + inset), y: round(b + safe), width: round(Math.max(0, width - 2 * inset)), height: round(Math.max(0, th - 2 * safe)) });
  const barcode = size.barcode
    ? {
        x: round(b + tw - fromIn(unit, BARCODE_IN.inset + BARCODE_IN.width)),
        y: round(b + th - fromIn(unit, BARCODE_IN.inset + BARCODE_IN.height)),
        width: round(fromIn(unit, BARCODE_IN.width)),
        height: round(fromIn(unit, BARCODE_IN.height)),
      }
    : null;
  return {
    unit,
    spine,
    spineFromPages,
    fullWidth,
    fullHeight,
    px: { width: Math.round(toIn(unit, fullWidth) * COVER_DPI), height: Math.round(toIn(unit, fullHeight) * COVER_DPI) },
    trim: { x: b, y: b, width: round(2 * tw + spine), height: th },
    panels: { back: panel(b, tw, safe), spine: panel(b + tw, spine, spineSafe), front: panel(b + tw + spine, tw, safe) },
    barcode,
    spineText: toIn(unit, spine) >= SPINE_TEXT_MIN_IN,
  };
}

/** A paper's thickness per page in `unit`, or null for a custom paper. */
export function paperThickness(paper: string, unit: CoverUnit): number | null {
  const preset = PAPER_PRESETS.find((p) => p.id === paper);
  return preset ? round(fromIn(unit, preset.inPerPage), 6) : null;
}

/** The same size in another unit: every length converted, the page count and choices kept. */
export function convertCoverSize(size: CoverSize, unit: CoverUnit): CoverSize {
  if (size.unit === unit) return size;
  const k = (n: number) => round(fromIn(unit, toIn(size.unit, n)), 6);
  return { ...size, unit, trimWidth: k(size.trimWidth), trimHeight: k(size.trimHeight), paperPerPage: k(size.paperPerPage), bleed: k(size.bleed), spine: size.spine === null ? null : k(size.spine), safeMargin: k(size.safeMargin) };
}

/** A length in the cover's unit, for people: "6.25 in", "152.4 mm". */
export function coverLength(unit: CoverUnit, n: number): string {
  return `${round(n, unit === 'mm' ? 1 : 3)} ${unit}`;
}

/** Why a size can't make a cover, or null. */
export function coverSizeProblem(size: CoverSize): string | null {
  const parsed = CoverSizeSchema.safeParse(size);
  if (!parsed.success) return 'Fill in the trim size, page count and paper thickness with numbers above zero.';
  const g = coverGeometry(size);
  const widthIn = toIn(size.unit, g.fullWidth);
  const heightIn = toIn(size.unit, g.fullHeight);
  if (widthIn > 60 || heightIn > 40) return `A ${coverLength(size.unit, g.fullWidth)} × ${coverLength(size.unit, g.fullHeight)} cover is larger than any book printer makes. Check the unit and the numbers.`;
  if (toIn(size.unit, size.safeMargin) * 2 >= toIn(size.unit, size.trimWidth)) return 'The safe margin leaves no room on the front.';
  return null;
}

/* ---------- What passes between the backend and the page ---------- */

/** The art one run painted. Kept in assistant/covers/art/, and copied into each cover version that uses it. */
export interface CoverArt {
  id: string;
  /** "provider/model". */
  model: string;
  /** The author's design words it was painted from. */
  design: string;
  /** The author's note asking for a change, when it was painted from earlier art. */
  note: string;
  /** The art it changed, when it was painted from earlier art. */
  from: string | null;
  /** Pictures from the book sent along. */
  references: string[];
  /** The whole prompt the model was given. */
  prompt: string;
  file: string;
  mime: string;
  width: number;
  height: number;
  at: string;
  authorRef: string;
}

/** One layout of the words and the designer's look at it. */
export interface CoverRound {
  n: number;
  matches: boolean;
  /** What the next layout fixes: the review's findings and every word measured outside its panel. */
  problems: string[];
  /** What only the author can settle (the art, the words, the size). Never sent back for another round. */
  forAuthor: string[];
  notes: string;
}

/** A cover version (c0001 …), written once in output/covers/. */
export interface CoverVersion {
  n: number;
  createdAt: string;
  size: CoverSize;
  geometry: CoverGeometry;
  words: CoverWords;
  design: string;
  /** The author's note for this run. */
  note: string;
  /** The cover version it was made from. */
  from: number | null;
  art: CoverArt;
  /** The art's resolution at the printed size. */
  artDpi: number;
  rounds: CoverRound[];
  /** Paths in the project. */
  files: { png: string; pdf: string; css: string; art: string };
}

/** What the dialog starts from: the author's last size, words and design. */
export interface CoverSettings {
  size: CoverSize;
  words: CoverWords;
  design: string;
  /** "provider/model", or null for the first image model with a key. */
  model: string | null;
  /** Pictures from the book to send as references. */
  references: string[];
  /** Add the book's art style to the art prompt. */
  useStyle: boolean;
}

export const COVER_ART_CHOICES = ['new', 'keep'] as const;
export type CoverArtChoice = (typeof COVER_ART_CHOICES)[number];
