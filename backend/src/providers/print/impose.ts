import { PDFDocument } from 'pdf-lib';

/**
 * Putting printed book pages onto paper (imposition), two pages per side of a sheet, so the
 * sheets can be printed double-sided and cut or folded into the book. CSS and Chrome print one
 * page per sheet in reading order and cannot do this; Project N's spiral-bound draft failed three
 * rounds on 2026-12-13 because the designer was asked to do it in CSS.
 *
 * The designer chooses the paper, from the author's words. Paper wider than tall holds the two
 * pages side by side and is turned on its short side when printed double-sided; paper taller
 * than wide holds them one above the other and is turned on its long side. Either way the back
 * of each half is the same half of the back side, as `sheetOrder` assumes.
 */
export const SHEET_ARRANGEMENTS = ['none', 'cut-and-stack', 'booklet'] as const;
export type SheetArrangement = (typeof SHEET_ARRANGEMENTS)[number];
export type Arrangement = Exclude<SheetArrangement, 'none'>;

/** Paper in inches, as the sheet is used (width across, height down). */
export interface Paper {
  width: number;
  height: number;
}

/**
 * One side of a sheet: the book pages on its first and second halves (1-based; 0 is a blank).
 * Halves are left and right on paper wider than tall, top and bottom on paper taller than wide.
 */
export interface SheetSide {
  left: number;
  right: number;
}

export interface Imposed {
  pdf: Uint8Array;
  sheets: number;
  /** 1 when the pages print at their own size; less when they were made smaller to fit the paper. */
  scale: number;
  /** The paper used, in inches: the designer's, or two pages' worth when it gave none. */
  paper: Paper;
}

const PT = 72;

/** What the person printing does, in plain words, for this arrangement on this paper. */
export function howToPrint(arrangement: Arrangement, imposed: Pick<Imposed, 'scale' | 'paper'>): string {
  const sideBySide = imposed.paper.width >= imposed.paper.height;
  const turn = sideBySide ? 'turning on the short side (often called "flip on short edge")' : 'turning on the long side (often called "flip on long edge")';
  const middle = sideBySide ? 'down the middle' : 'across the middle';
  const paper = `${trim(imposed.paper.width)} × ${trim(imposed.paper.height)} in paper`;
  const steps =
    arrangement === 'cut-and-stack'
      ? `Cut the stack of sheets ${middle}. Put the ${sideBySide ? 'left-hand' : 'top'} pile on top of the ${sideBySide ? 'right-hand' : 'bottom'} pile: the pages are then in reading order, ready to bind.`
      : `Keep the sheets in order, fold the whole stack in half ${middle}, and staple along the fold: the pages are then in reading order.`;
  const scaled = imposed.scale < 1 ? ` The book pages print at ${Math.floor(imposed.scale * 100)}% of their size to fit the paper.` : '';
  return `Print on ${paper}, every page double-sided, ${turn}. ${steps}${scaled}`;
}

const trim = (inches: number) => String(Math.round(inches * 100) / 100);

/**
 * The order of book pages on the sheet sides, front then back for each sheet. `pages` is
 * padded up to a multiple of four with blanks (0). The second half of a back side backs onto
 * the first half of its front.
 *
 * Cut and stack: the first halves, stacked, hold the first half of the book; the second halves
 * the rest. Booklet (saddle stitch): the sheets nest, the first sheet holding the outermost pages.
 */
export function sheetOrder(pages: number, arrangement: Arrangement): SheetSide[] {
  const n = Math.max(4, Math.ceil(pages / 4) * 4);
  const page = (p: number) => (p <= pages ? p : 0);
  const sides: SheetSide[] = [];
  for (let i = 0; i < n / 4; i++) {
    if (arrangement === 'cut-and-stack') {
      const h = n / 2;
      sides.push({ left: page(2 * i + 1), right: page(h + 2 * i + 1) });
      sides.push({ left: page(h + 2 * i + 2), right: page(2 * i + 2) });
    } else {
      sides.push({ left: page(n - 2 * i), right: page(2 * i + 1) });
      sides.push({ left: page(2 * i + 2), right: page(n - 2 * i - 1) });
    }
  }
  return sides;
}

/**
 * Place the PDF's pages on the paper, two to a side, as `sheetOrder` says. Pages are copied as
 * they are (text stays text), centred in their half, and made smaller only when they don't fit.
 * With no usable paper, the sheet is two pages' worth at their own size.
 */
export async function imposePdf(pdf: Uint8Array, arrangement: Arrangement, paper: Paper | null): Promise<Imposed> {
  const source = await PDFDocument.load(pdf);
  const out = await PDFDocument.create();
  // A page with nothing drawn on it has no content to copy: it stays a blank half.
  const embedded = await Promise.all(source.getPages().map((page) => (page.node.Contents() ? out.embedPage(page) : Promise.resolve(undefined))));
  const { width: w, height: h } = source.getPage(0).getSize();
  const usable = paper && paper.width > 0 && paper.height > 0;
  const [W, H] = usable ? [paper.width * PT, paper.height * PT] : h >= w ? [w * 2, h] : [w, h * 2];
  const sideBySide = W >= H;
  const [halfW, halfH] = sideBySide ? [W / 2, H] : [W, H / 2];
  const scale = Math.min(1, halfW / w, halfH / h);
  const [pw, ph] = [w * scale, h * scale];
  // Where each half's page goes: centred in the half. The second half is right, or bottom.
  const at = (second: boolean) => ({
    x: (sideBySide && second ? halfW : 0) + (halfW - pw) / 2,
    y: (!sideBySide && !second ? halfH : 0) + (halfH - ph) / 2,
  });
  const sides = sheetOrder(source.getPageCount(), arrangement);
  sides.forEach((side, i) => {
    const sheet = out.addPage([W, H]);
    // Paper turned on its long side keeps top over top, so a back side's halves swap: the page
    // that backs onto the front's first half goes in the first half too.
    const back = i % 2 === 1;
    const [first, second] = !sideBySide && back ? [side.right, side.left] : [side.left, side.right];
    for (const [p, isSecond] of [
      [first, false],
      [second, true],
    ] as const) {
      const page = p ? embedded[p - 1] : undefined;
      if (page) sheet.drawPage(page, { ...at(isSecond), width: pw, height: ph });
    }
  });
  return { pdf: await out.save(), sheets: sides.length / 2, scale, paper: { width: W / PT, height: H / PT } };
}
