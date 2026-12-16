import { describe, expect, it } from 'vitest';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { getPrinter } from '../providers/print';
import { PRINT_PROPERTIES_CSS } from '../providers/print/fit';
import { coverGeometry, DEFAULT_COVER_SIZE } from '@skai/shared';
import { coverHtml } from '../build/coverHtml';

const SMALL_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// The real printer, in Chrome: what it measures must match what it prints.
const page = (words: number, run: string) => `<!doctype html><html><head><style>${PRINT_PROPERTIES_CSS}
@page { size: 8.5in 8.5in; margin: 0.75in; }
body { margin: 0; font-family: serif; }
.run { height: 6in; font-size: 17pt; line-height: 1.5; overflow: hidden; ${run} }
</style></head><body><div class="run"><p>${Array.from({ length: words }, (_, i) => `word${i}`).join(' ')}</p></div></body></html>`;

describe('ChromePrinter', () => {
  it('measures and fits at the page’s width, not the window’s', async () => {
    // At Chrome's default 800 px window this text fits; on the 7 in (672 px) page it does not.
    const loose = await getPrinter().print(page(130, ''));
    expect(loose.overflows).toHaveLength(1);
    const fitted = await getPrinter().print(page(130, '--fit-min: 12pt;'));
    expect(fitted.overflows).toEqual([]);
    expect(fitted.fitted).toHaveLength(1);
    expect(fitted.fitted[0]?.toPt).toBeLessThan(17);
    expect((fitted.fitted[0]?.toPt ?? 0) * 2 % 1).toBe(0);
  }, 60_000);
});

describe('ChromePrinter on a cover', () => {
  const cover = (spineText: string) =>
    coverHtml(
      {
        geometry: coverGeometry({ ...DEFAULT_COVER_SIZE, pageCount: 300 }),
        words: { title: 'The Pond', subtitle: '', author: 'A. Writer', spine: spineText, back: 'Mia goes down to the pond.' },
        art: { data: SMALL_PNG, mime: 'image/png' },
      },
      // The designer tries to move the front panel and the art; the fixed geometry wins.
      `.front { left: 0; width: 20in; } .art { width: 10px; }
       .spine-text { writing-mode: vertical-rl; white-space: nowrap; font: 10pt serif; }
       .back-text { position: absolute; left: 3.7in; top: 7.5in; font: 11pt serif; }`,
    );

  it('measures words outside their panel or over the barcode, and prints at the exact size', async () => {
    const printer = getPrinter();
    const ok = await printer.print(cover('The Pond'));
    // Only the back text, placed over the barcode box.
    expect(ok.outside.map((o) => o.element)).toEqual(['section.back[data-panel="back"] > p']);
    // A word too wide for the 0.55 in spine, set across it.
    const wide = await printer.print(cover('The Pond · A. Writer').replace('writing-mode: vertical-rl;', ''));
    expect(wide.outside.map((o) => o.element)).toContain('section.spine[data-panel="spine"] > div.spine-text');

    const [png] = await printer.render(ok.pdf, [1], 3878, 'png');
    expect(png?.mime).toBe('image/png');
    // PNG width and height are bytes 16–23 of the header.
    const view = Buffer.from(png?.data ?? []);
    expect([view.readUInt32BE(16), view.readUInt32BE(20)]).toEqual([3878, 2775]);
  }, 60_000);
});

describe('ChromePrinter pagination', () => {
  /** The page each test link is printed on, read from the PDF, independently of the printer's own marks. */
  async function linkPages(pdf: Uint8Array): Promise<Record<string, number>> {
    const doc = await getDocument({ data: pdf.slice() }).promise;
    const at: Record<string, number> = {};
    for (let n = 1; n <= doc.numPages; n++) for (const a of (await (await doc.getPage(n)).getAnnotations()) as { url?: string }[]) if (a.url?.startsWith('https://test.invalid/')) at[a.url.slice(21)] ??= n;
    return at;
  }
  const para = (i: number, words: number) => `<p><a href="https://test.invalid/p${i}" style="display:inline-block;width:1px;height:1px"></a>${Array.from({ length: words }, (_, w) => `w${i}x${w}`).join(' ')}</p>`;
  const css = `@page { size: 5in 7in; margin: 0.5in; } @page blank { @bottom-center { content: none; } }
    body { margin: 0; font: 14pt/1.4 serif; }
    figure { margin: 0; height: 6in; break-before: page; --page-side: left; }
    .run { height: 6in; break-before: page; display: flex; flex-direction: column; justify-content: center; --split: paragraphs; }
    .chapter > .run:first-of-type { --page-side: right; }`;
  const book = (chapters: number[][]) =>
    `<!doctype html><html><head><style>${PRINT_PROPERTIES_CSS}\n${css}</style></head><body>${chapters
      .map((paras, c) => `<section class="chapter"><figure><a href="https://test.invalid/fig${c}" style="display:block;width:1px;height:1px"></a></figure><div class="run"><h2>Chapter ${c}</h2>${paras.map((w, i) => para(c * 100 + i, w)).join('')}</div></section>`)
      .join('')}</body></html>`;

  it('shares long text over evenly filled pages, breaking only between paragraphs', async () => {
    // Chapter 0 fits one page. Chapter 1's heading and seven paragraphs need four pages, two paragraphs a page at most.
    const printed = await getPrinter().print(book([[20, 20], [40, 40, 40, 40, 40, 40, 40]]));
    expect(printed.split.map((s) => s.pages)).toEqual([4]);
    expect(printed.overflows).toEqual([]);
    const at = await linkPages(printed.pdf);
    const pages = [100, 101, 102, 103, 104, 105, 106].map((i) => at[`p${i}`] ?? 0);
    // Every paragraph in order, and shared out evenly: no page holds three while another holds one.
    expect(pages).toEqual([...pages].sort((a, b) => a - b));
    const perPage = Object.values(pages.reduce<Record<number, number>>((n, p) => ({ ...n, [p]: (n[p] ?? 0) + 1 }), {}));
    expect(perPage).toHaveLength(4);
    expect(Math.max(...perPage) - Math.min(...perPage)).toBeLessThanOrEqual(1);
  }, 60_000);

  it('puts every picture on a left page and its text on the facing right page, adding blank pages', async () => {
    // Text runs of one, two, three and one pages: without blank pages the sides drift.
    const printed = await getPrinter().print(book([[20], [40, 40, 40, 40], [40, 40, 40, 40, 40, 40, 40, 40, 40], [20]]));
    expect(printed.wrongSide).toEqual([]);
    expect(printed.blanks.length).toBeGreaterThan(0);
    const at = await linkPages(printed.pdf);
    for (const c of [0, 1, 2, 3]) {
      expect(at[`fig${c}`]! % 2, `picture ${c} on page ${at[`fig${c}`]}`).toBe(0);
      expect(at[`p${c * 100}`], `chapter ${c}'s text faces its picture`).toBe(at[`fig${c}`]! + 1);
    }
    // The printer's own marks are gone from the PDF it returns.
    const doc = await getDocument({ data: printed.pdf.slice() }).promise;
    const urls = (await Promise.all(Array.from({ length: doc.numPages }, async (_, i) => ((await (await doc.getPage(i + 1)).getAnnotations()) as { url?: string }[]).map((a) => a.url ?? '')))).flat();
    expect(urls.some((u) => u.includes('page-mark'))).toBe(false);
  }, 60_000);
});

describe('ChromePrinter putting pages on sheets', () => {
  it('places Chrome’s pages on sheets in cut-and-stack order, text intact', async () => {
    const html = `<!doctype html><html><head><style>${PRINT_PROPERTIES_CSS}
@page { size: 5.5in 8.5in; margin: 0.5in; }
body { margin: 0; font: 14pt serif; } p { break-after: page; }
</style></head><body>${[1, 2, 3, 4, 5, 6].map((n) => `<p>PAGE-${n}</p>`).join('')}</body></html>`;
    const printer = getPrinter();
    const printed = await printer.print(html);
    expect(await printer.pageCount(printed.pdf)).toBe(6);
    const { pdf, sheets, scale } = await printer.impose(printed.pdf, 'cut-and-stack', { width: 11, height: 8.5 });
    expect(scale).toBe(1);
    expect(sheets).toBe(2);
    const doc = await getDocument({ data: pdf.slice() }).promise;
    expect(doc.numPages).toBe(4);
    // Each side's words, left half then right half: 8 pages padded, so half the book is 4 pages.
    const sides: string[][] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const half = (page.view[2] ?? 0) / 2;
      const items = (await page.getTextContent()).items.flatMap((it) => ('str' in it && it.str.startsWith('PAGE-') ? [{ s: it.str, x: it.transform[4] as number }] : []));
      sides.push([items.find((t) => t.x < half)?.s ?? '', items.find((t) => t.x >= half)?.s ?? '']);
    }
    expect(sides).toEqual([
      ['PAGE-1', 'PAGE-5'],
      ['PAGE-6', 'PAGE-2'],
      ['PAGE-3', ''],
      ['', 'PAGE-4'],
    ]);
  }, 60_000);
});
