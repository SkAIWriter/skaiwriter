import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { howToPrint, imposePdf, sheetOrder, type SheetSide } from '../providers/print/impose';

/** Cut every sheet down the middle and stack the left pile on the right: the pages in the order a reader meets them. */
function cutAndStack(sides: SheetSide[]): number[] {
  const left: number[] = [];
  const right: number[] = [];
  for (let i = 0; i < sides.length; i += 2) {
    const [front, back] = [sides[i], sides[i + 1]];
    if (!front || !back) throw new Error('a sheet has two sides');
    // Turned on the short side, the back of the left half is the back side's right half.
    left.push(front.left, back.right);
    right.push(front.right, back.left);
  }
  return [...left, ...right];
}

/** Nest the sheets, fold them in half and read through. */
function foldBooklet(sides: SheetSide[]): number[] {
  const sheets = [];
  for (let i = 0; i < sides.length; i += 2) sheets.push({ front: sides[i] as SheetSide, back: sides[i + 1] as SheetSide });
  const firstHalf = sheets.flatMap((s) => [s.front.right, s.back.left]);
  const secondHalf = [...sheets].reverse().flatMap((s) => [s.back.right, s.front.left]);
  return [...firstHalf, ...secondHalf];
}

describe('putting pages on sheets', () => {
  it.each([1, 4, 6, 9, 342])('cut and stack gives the %i pages in order, with blanks only at the end', (pages) => {
    const read = cutAndStack(sheetOrder(pages, 'cut-and-stack'));
    expect(read.filter((p) => p > 0)).toEqual(Array.from({ length: pages }, (_, i) => i + 1));
    expect(read.slice(pages).every((p) => p === 0)).toBe(true);
    expect(read.length % 4).toBe(0);
  });

  it.each([4, 7, 16, 30])('a folded booklet gives the %i pages in order', (pages) => {
    const read = foldBooklet(sheetOrder(pages, 'booklet'));
    expect(read.filter((p) => p > 0)).toEqual(Array.from({ length: pages }, (_, i) => i + 1));
    expect(read.slice(pages).every((p) => p === 0)).toBe(true);
  });

  it('with no paper given, places the pages on sheets twice as wide, two sides per sheet', async () => {
    const book = await PDFDocument.create();
    // Five pages with words and one blank page, as Chrome prints before a chapter that starts on the right.
    for (let i = 0; i < 6; i++) {
      const page = book.addPage([396, 612]);
      if (i !== 3) page.drawText(`Page ${i + 1}`, { x: 50, y: 500 });
    }
    const { pdf, sheets } = await imposePdf(await book.save(), 'cut-and-stack', null);
    const out = await PDFDocument.load(pdf);
    expect(sheets).toBe(2);
    expect(out.getPageCount()).toBe(4);
    expect(out.getPage(0).getSize()).toEqual({ width: 792, height: 612 });
  });

  // The designer chooses the paper from the author's words; the printer fits the pages to it.
  it('fits the pages to the paper the designer chose, smaller only when they must be', async () => {
    const pages = async (w: number, h: number, count: number) => {
      const book = await PDFDocument.create();
      for (let i = 0; i < count; i++) book.addPage([w * 72, h * 72]).drawText(`P${i + 1}`, { x: 20, y: 20 });
      return book.save();
    };
    const letter = { width: 11, height: 8.5 };
    expect((await imposePdf(await pages(5.5, 8.5, 4), 'cut-and-stack', letter)).scale).toBe(1);
    // 6 × 9 pages don't fit half a sheet of Letter: they print smaller, and the steps say so.
    const big = await imposePdf(await pages(6, 9, 4), 'cut-and-stack', letter);
    expect(big.scale).toBeCloseTo(5.5 / 6, 5);
    expect(howToPrint('cut-and-stack', big)).toContain('The book pages print at 91% of their size to fit the paper.');
    expect(howToPrint('cut-and-stack', big)).toMatch(/^Print on 11 × 8\.5 in paper, every page double-sided, turning on the short side/);
  });

  it('puts landscape pages one above the other on upright paper, turning on the long side', async () => {
    const book = await PDFDocument.create();
    for (let i = 0; i < 4; i++) book.addPage([612, 396]).drawText(`P${i + 1}`, { x: 20, y: 200 });
    const imposed = await imposePdf(await book.save(), 'cut-and-stack', { width: 8.5, height: 11 });
    const doc = await getDocument({ data: imposed.pdf.slice() }).promise;
    const halves: string[][] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const items = (await (await doc.getPage(i)).getTextContent()).items.flatMap((it) => ('str' in it ? [{ s: it.str, y: it.transform[5] as number }] : []));
      halves.push([items.find((t) => t.y >= 396)?.s ?? '', items.find((t) => t.y < 396)?.s ?? '']);
    }
    // Turned on the long side, top backs onto top: cut across, the top pile reads 1, 2 and the bottom 3, 4.
    expect(halves).toEqual([
      ['P1', 'P3'],
      ['P2', 'P4'],
    ]);
    expect(howToPrint('cut-and-stack', imposed)).toContain('turning on the long side');
    expect(howToPrint('cut-and-stack', imposed)).toContain('Cut the stack of sheets across the middle. Put the top pile on top of the bottom pile');
  });
});
