import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import puppeteer, { type Page } from 'puppeteer';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { FIT_PROPERTY, SIDE_PROPERTY, SPLIT_PROPERTY } from './fit';
import { imposePdf, type Arrangement, type Imposed, type Paper } from './impose';

/** A rendered page, for a model to look at. */
export interface PageImage {
  page: number;
  mime: 'image/jpeg' | 'image/png';
  data: Uint8Array;
}

/** A box whose content is taller than the box itself, so some of it is cut off or spills over. */
export interface Overflow {
  /** Where it is: the element and its nearest ancestors with data attributes, e.g. `section.chapter[data-file="a.md"] > div.run (2nd)`. */
  element: string;
  /** How much does not fit, in CSS pixels (96 per inch). */
  byPx: number;
}

/** A box whose type was made smaller so its content fits (see `FIT_TO_BOX`). */
export interface Fitted {
  element: string;
  fromPt: number;
  toPt: number;
}

/** A box whose content the printer shared out over several copies of it (`--split`). */
export interface Split {
  element: string;
  pages: number;
}

/** A box that should start on a left or right page (`--page-side`), and the page it starts on. */
export interface Sided {
  element: string;
  side: 'left' | 'right';
  page: number;
}

export interface Printed {
  pdf: Uint8Array;
  /** Done before fitting and measuring. */
  split: Split[];
  /** Boxes the printer put a blank page before, to start them on their side. */
  blanks: string[];
  /** Boxes still on the wrong side after that, as printed. */
  wrongSide: Sided[];
  /** Measured in print media before printing, after fitting. */
  overflows: Overflow[];
  /** Words drawn outside a box marked `data-keep-inside` or over one marked `data-keep-clear`, by how far. */
  outside: Overflow[];
  fitted: Fitted[];
}

/**
 * Prints HTML to PDF and renders PDF pages to pictures. Chrome lays the page out from the
 * HTML's own CSS (`@page` sets the size), so whoever writes the CSS decides the whole layout.
 */
export interface Printer {
  print(html: string, signal?: AbortSignal): Promise<Printed>;
  pageCount(pdf: Uint8Array): Promise<number>;
  /** Put the pages on the paper, two to a side, in the order the arrangement needs (`impose.ts`). */
  impose(pdf: Uint8Array, arrangement: Arrangement, paper: Paper | null): Promise<Imposed>;
  /** JPEG for a model to look at; PNG for an image to keep. */
  render(pdf: Uint8Array, pages: number[], widthPx: number, format?: 'jpeg' | 'png'): Promise<PageImage[]>;
  /** A picture made smaller (never larger) as JPEG, for a model to look at, with its full size. */
  preview(picture: Uint8Array, widthPx: number): Promise<{ mime: 'image/jpeg'; data: Uint8Array; width: number; height: number }>;
  /** Part of a picture, in its own pixels, as a JPEG: the front of a wraparound cover, say. */
  crop(picture: Uint8Array, rect: { x: number; y: number; width: number; height: number }): Promise<{ mime: 'image/jpeg'; data: Uint8Array; width: number; height: number }>;
}

/** Long enough for a picture book's pictures and any web fonts the CSS asks for. */
const PRINT_TIMEOUT_MS = 120_000;

const require = createRequire(import.meta.url);
/** pdf.js draws the PDF standard fonts from these files when a PDF doesn't embed them. */
const STANDARD_FONTS = `${join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts')}/`;

/** The links that mark where `--page-side` boxes start; never left in a printed PDF. */
const PAGE_MARK = 'https://page-mark.invalid/';

/** Page code naming an element by its class and its ancestors' data attributes, e.g. `section.chapter[data-file="a.md"] > div.run (2nd)`. */
const DESCRIBE = `const name = (e) => e.tagName.toLowerCase() + [...e.classList].map((c) => '.' + c).join('');
  const ordinal = (n) => n + (n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th');
  const describe = (el) => {
    const parts = [];
    for (let e = el.parentElement; e && e !== document.body; e = e.parentElement) {
      const data = [...e.attributes].filter((a) => a.name.startsWith('data-') && !a.name.startsWith('data-keep-')).map((a) => '[' + a.name + '="' + a.value + '"]').join('');
      if (data) parts.unshift(name(e) + data);
    }
    const siblings = el.parentElement ? [...el.parentElement.children].filter((s) => s.tagName === el.tagName) : [el];
    return [...parts, name(el) + (siblings.length > 1 ? ' (' + ordinal(siblings.indexOf(el) + 1) + ')' : '')].join(' > ');
  };`;

/**
 * Runs in the page: boxes whose content is taller than the box (a fixed height too small for
 * its text). Text in such a box is cut off or drawn over what follows when printed. It is
 * plain JavaScript text: a function passed to the page would carry the dev server's
 * transpiler helpers (`__name`), which don't exist there.
 */
const MEASURE_OVERFLOW = `(() => {
  ${DESCRIBE}
  const out = [];
  for (const el of document.body.querySelectorAll('*')) {
    const by = el.scrollHeight - el.clientHeight;
    if (el.clientHeight > 0 && by > 2 && getComputedStyle(el).display !== 'inline' && el.querySelector('*')) out.push({ element: describe(el), byPx: Math.round(by) });
  }
  // The innermost box is the one to fix; drop ancestors that only overflow because of it.
  return out.filter((o) => !out.some((other) => other !== o && other.element.startsWith(o.element + ' > ')));
})()`;

/**
 * Runs in the page: text drawn outside a box marked `data-keep-inside` (a cover's front, spine
 * or back), or over one marked `data-keep-clear` (a barcode box). Each run of text is measured
 * where it is drawn, transforms included, so a word too wide for a narrow spine is caught even
 * when its element's own box fits.
 */
const MEASURE_OUTSIDE = `(() => {
  ${DESCRIBE}
  const clear = [...document.querySelectorAll('[data-keep-clear]')].map((c) => c.getBoundingClientRect());
  const out = [];
  for (const box of document.querySelectorAll('[data-keep-inside]')) {
    const b = box.getBoundingClientRect();
    for (const el of box.querySelectorAll('*')) {
      let by = 0;
      for (const node of el.childNodes) {
        if (node.nodeType !== 3 || !node.textContent.trim()) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const r of range.getClientRects()) {
          by = Math.max(by, b.left - r.left, r.right - b.right, b.top - r.top, r.bottom - b.bottom);
          for (const c of clear) by = Math.max(by, Math.min(r.right - c.left, c.right - r.left, r.bottom - c.top, c.bottom - r.top));
        }
      }
      if (by > 1) out.push({ element: describe(el), byPx: Math.round(by) });
    }
  }
  return out;
})()`;

/**
 * Runs in the page: every box with `--split: paragraphs` whose content is taller than the box
 * has its children shared out over copies of it placed after it. The count is the fewest the
 * content needs at the box's height; the share is as even as it can be (the smallest height
 * limit that still needs no more copies); a copy never ends with a heading. Heights are measured
 * where the children are laid out, then any copy still too full passes its last child on.
 */
const SPLIT_INTO_PAGES = `(() => {
  ${DESCRIBE}
  const over = (el) => el.scrollHeight - el.clientHeight > 2;
  const heading = (el) => /^H[1-6]$/.test(el.tagName);
  const out = [];
  for (const el of [...document.body.querySelectorAll('*')]) {
    if (getComputedStyle(el).getPropertyValue('${SPLIT_PROPERTY}').trim() !== 'paragraphs') continue;
    if (el.clientHeight === 0 || el.children.length < 2 || !over(el)) continue;
    const name = describe(el);
    const cs = getComputedStyle(el);
    const room = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const gap = parseFloat(cs.rowGap) || 0;
    const kids = [...el.children];
    const h = kids.map((k) => { const s = getComputedStyle(k); return k.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom); });
    const size = (piece) => piece.reduce((n, i) => n + h[i], 0) + gap * Math.max(0, piece.length - 1);
    const share = (limit) => {
      const pieces = [[]];
      kids.forEach((_, i) => {
        const cur = pieces[pieces.length - 1];
        if (cur.length && size([...cur, i]) > limit) {
          const carry = [];
          while (cur.length > 1 && heading(kids[cur[cur.length - 1]])) carry.unshift(cur.pop());
          pieces.push([...carry, i]);
        } else cur.push(i);
      });
      return pieces;
    };
    const count = share(room).length;
    let lo = Math.max(...h, size(kids.map((_, i) => i)) / count), hi = room;
    for (let n = 0; n < 30 && hi - lo > 0.5; n++) { const mid = (lo + hi) / 2; if (share(mid).length <= count) hi = mid; else lo = mid; }
    const pieces = share(Math.min(room, hi));
    const boxes = [el];
    for (const piece of pieces.slice(1)) {
      const copy = el.cloneNode(false);
      copy.setAttribute('data-continued', '');
      for (const i of piece) copy.appendChild(kids[i]);
      boxes[boxes.length - 1].after(copy);
      boxes.push(copy);
    }
    for (let b = 0, guard = 0; b < boxes.length && guard < 500; guard++) {
      const box = boxes[b];
      if (!over(box) || box.children.length < 2) { b++; continue; }
      if (!boxes[b + 1]) { const copy = el.cloneNode(false); copy.setAttribute('data-continued', ''); box.after(copy); boxes.push(copy); }
      boxes[b + 1].prepend(box.lastElementChild);
    }
    out.push({ element: name, pages: boxes.length });
  }
  return out;
})()`;

/** Marks every `--page-side` box with a link the PDF keeps, so the printed page it starts on can be read back. */
const MARK_SIDES = `(() => {
  ${DESCRIBE}
  const out = [];
  for (const el of [...document.body.querySelectorAll('*')]) {
    const side = getComputedStyle(el).getPropertyValue('${SIDE_PROPERTY}').trim();
    if (side !== 'left' && side !== 'right') continue;
    const i = out.length;
    el.style.breakBefore = 'page';
    el.setAttribute('data-side-mark', String(i));
    const a = document.createElement('a');
    a.className = 'skai-page-mark';
    a.href = '${PAGE_MARK}' + i;
    a.style.cssText = 'display:block;width:1px;height:1px;margin:0 0 -1px 0;padding:0;border:0';
    el.prepend(a);
    out.push({ element: describe(el), side });
  }
  return out;
})()`;
const UNMARK_SIDES = `(() => { for (const a of document.querySelectorAll('a.skai-page-mark')) a.remove(); })()`;
const remarkSides = `(() => {
  for (const el of document.querySelectorAll('[data-side-mark]')) {
    const a = document.createElement('a');
    a.className = 'skai-page-mark';
    a.href = '${PAGE_MARK}' + el.getAttribute('data-side-mark');
    a.style.cssText = 'display:block;width:1px;height:1px;margin:0 0 -1px 0;padding:0;border:0';
    el.prepend(a);
  }
})()`;
const blanksBefore = (marks: number[]) => `(() => {
  for (const i of ${JSON.stringify(marks)}) {
    const el = document.querySelector('[data-side-mark="' + i + '"]');
    if (!el) continue;
    const blank = document.createElement('div');
    blank.className = 'blank-page';
    blank.setAttribute('aria-hidden', 'true');
    blank.style.cssText = 'break-before:page;break-after:page;height:1px;margin:0;padding:0;page:blank';
    el.before(blank);
  }
})()`;

/**
 * Runs in the page: for every box with a `--fit-min`, find the largest type size, between that
 * floor and its own size, at which its content fits, by halving the range. A measurement of
 * the laid-out boxes, the same in any language.
 */
const FIT_TO_BOX = `(() => {
  ${DESCRIBE}
  const PT = 96 / 72;
  const over = (el) => el.scrollHeight - el.clientHeight > 2;
  const out = [];
  for (const el of document.body.querySelectorAll('*')) {
    const min = parseFloat(getComputedStyle(el).getPropertyValue('${FIT_PROPERTY}'));
    if (!(min > 0) || el.clientHeight === 0 || !over(el)) continue;
    const from = parseFloat(getComputedStyle(el).fontSize);
    let lo = Math.min(min, from), hi = from;
    el.style.fontSize = lo + 'px';
    if (!over(el)) {
      while (hi - lo > PT / 4) {
        const mid = (lo + hi) / 2;
        el.style.fontSize = mid + 'px';
        if (over(el)) hi = mid; else lo = mid;
      }
      // Down to a whole half point, so the size reported is the size printed.
      lo = Math.max(Math.min(min, from), (Math.floor((lo / PT) * 2) / 2) * PT);
      el.style.fontSize = lo + 'px';
    }
    out.push({ element: describe(el), fromPt: Math.round((from / PT) * 2) / 2, toPt: Math.round((lo / PT) * 2) / 2 });
  }
  return out;
})()`;

/**
 * Runs in the page: the width of the default page's content box (its @page size less the left
 * and right margins), in CSS pixels, or null when the CSS sets no size. Chrome lays the print
 * out at that width but the page at the window's, so measuring and fitting must run at it:
 * at the default 800 px window, text wrapped wider and a 7 in box was fitted 70 px short
 * (Circle Pond v0006, 2026-12-04).
 */
const PAGE_CONTENT_WIDTH = `(() => {
  const NAMED = { letter: ['8.5in', '11in'], legal: ['8.5in', '14in'], ledger: ['11in', '17in'], a3: ['297mm', '420mm'], a4: ['210mm', '297mm'], a5: ['148mm', '210mm'], b4: ['250mm', '353mm'], b5: ['176mm', '250mm'] };
  const px = (v) => {
    if (!v || v === 'auto') return 0;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:absolute;visibility:hidden;width:' + v;
    document.body.appendChild(probe);
    const w = probe.getBoundingClientRect().width;
    probe.remove();
    return w;
  };
  let rule = null;
  const find = (rules) => { for (const r of rules) { if (r instanceof CSSPageRule && !r.selectorText) rule = r; else if (r.cssRules && !(r instanceof CSSPageRule)) find(r.cssRules); } };
  for (const sheet of document.styleSheets) { try { find(sheet.cssRules); } catch (e) { /* a cross-origin font sheet */ } }
  const size = rule ? rule.style.getPropertyValue('size').trim().toLowerCase().split(/\\s+/) : [];
  if (!size.length || !size[0]) return null;
  const landscape = size.includes('landscape');
  const named = size.find((w) => NAMED[w]);
  const [w, h] = named ? NAMED[named] : [size[0], size[1] || size[0]];
  const width = px(landscape ? h : w);
  if (!width) return null;
  return width - px(rule.style.getPropertyValue('margin-left')) - px(rule.style.getPropertyValue('margin-right'));
})()`;

/** pdf.js takes the bytes over, so it gets a copy. */
const open = (pdf: Uint8Array) => getDocument({ data: pdf.slice(), standardFontDataUrl: STANDARD_FONTS });

class ChromePrinter implements Printer {
  async print(html: string, signal?: AbortSignal): Promise<Printed> {
    const browser = await puppeteer.launch({ headless: true });
    const close = () => void browser.close();
    signal?.addEventListener('abort', close, { once: true });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: PRINT_TIMEOUT_MS });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.emulateMediaType('print');
      const width = (await page.evaluate(PAGE_CONTENT_WIDTH)) as number | null;
      if (width && width > 0) await page.setViewport({ width: Math.round(width), height: 1000 });
      const split = (await page.evaluate(SPLIT_INTO_PAGES)) as Split[];
      const fitted = (await page.evaluate(FIT_TO_BOX)) as Fitted[];
      const overflows = (await page.evaluate(MEASURE_OVERFLOW)) as Overflow[];
      const outside = (await page.evaluate(MEASURE_OUTSIDE)) as Overflow[];
      const toPdf = () => page.pdf({ preferCSSPageSize: true, printBackground: true, timeout: PRINT_TIMEOUT_MS });
      const { blanks, wrongSide } = await this.sides(page, toPdf);
      const pdf = await toPdf();
      return { pdf, split, blanks, wrongSide, overflows, outside, fitted };
    } finally {
      signal?.removeEventListener('abort', close);
      await browser.close();
    }
  }

  /**
   * Starts every `--page-side` box on its side: one print to read where each starts, a blank
   * page before each box on the wrong side (each blank moves everything after it by one page),
   * and one more print to check. Left pages are even, as page 1 is a right-hand page.
   */
  private async sides(page: Page, toPdf: () => Promise<Uint8Array>): Promise<{ blanks: string[]; wrongSide: Sided[] }> {
    const marks = (await page.evaluate(MARK_SIDES)) as { element: string; side: 'left' | 'right' }[];
    if (!marks.length) return { blanks: [], wrongSide: [] };
    const onSide = (side: 'left' | 'right', n: number) => (side === 'left' ? n % 2 === 0 : n % 2 === 1);
    const first = await this.markedPages(await toPdf());
    const blanks: number[] = [];
    marks.forEach((m, i) => {
      const at = first.get(i);
      if (at !== undefined && !onSide(m.side, at + blanks.length)) blanks.push(i);
    });
    await page.evaluate(UNMARK_SIDES);
    await page.evaluate(blanksBefore(blanks));
    await page.evaluate(remarkSides);
    const checked = await this.markedPages(await toPdf());
    await page.evaluate(UNMARK_SIDES);
    const wrongSide = marks.flatMap((m, i) => {
      const at = checked.get(i);
      return at !== undefined && !onSide(m.side, at) ? [{ ...m, page: at }] : [];
    });
    return { blanks: blanks.map((i) => marks[i]?.element ?? ''), wrongSide };
  }

  /** The page each mark starts on, read from the PDF's links. */
  private async markedPages(pdf: Uint8Array): Promise<Map<number, number>> {
    const task = open(pdf);
    try {
      const doc = await task.promise;
      const at = new Map<number, number>();
      for (let n = 1; n <= doc.numPages; n++) {
        for (const a of (await (await doc.getPage(n)).getAnnotations()) as { url?: string }[]) {
          const i = a.url?.startsWith(PAGE_MARK) ? Number(a.url.slice(PAGE_MARK.length)) : NaN;
          if (Number.isInteger(i) && !at.has(i)) at.set(i, n);
        }
      }
      return at;
    } finally {
      await task.destroy();
    }
  }

  impose(pdf: Uint8Array, arrangement: Arrangement, paper: Paper | null): Promise<Imposed> {
    return imposePdf(pdf, arrangement, paper);
  }

  async pageCount(pdf: Uint8Array): Promise<number> {
    const task = open(pdf);
    try {
      return (await task.promise).numPages;
    } finally {
      await task.destroy();
    }
  }

  async render(pdf: Uint8Array, pages: number[], widthPx: number, format: 'jpeg' | 'png' = 'jpeg'): Promise<PageImage[]> {
    const task = open(pdf);
    try {
      const doc = await task.promise;
      const out: PageImage[] = [];
      for (const n of pages.filter((p) => p >= 1 && p <= doc.numPages)) {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale: widthPx / page.getViewport({ scale: 1 }).width });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        // A white sheet behind the page, as on paper; a transparent PDF page would otherwise render black.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: ctx as unknown as CanvasRenderingContext2D, viewport }).promise;
        out.push(format === 'png' ? { page: n, mime: 'image/png', data: new Uint8Array(canvas.toBuffer('image/png')) } : { page: n, mime: 'image/jpeg', data: new Uint8Array(canvas.toBuffer('image/jpeg', 80)) });
        page.cleanup();
      }
      return out;
    } finally {
      await task.destroy();
    }
  }

  async preview(picture: Uint8Array, widthPx: number): Promise<{ mime: 'image/jpeg'; data: Uint8Array; width: number; height: number }> {
    const img = await loadImage(Buffer.from(picture));
    const scale = Math.min(1, widthPx / img.width);
    const canvas = createCanvas(Math.round(img.width * scale), Math.round(img.height * scale));
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    return { mime: 'image/jpeg', data: new Uint8Array(canvas.toBuffer('image/jpeg', 85)), width: img.width, height: img.height };
  }

  async crop(picture: Uint8Array, rect: { x: number; y: number; width: number; height: number }): Promise<{ mime: 'image/jpeg'; data: Uint8Array; width: number; height: number }> {
    const img = await loadImage(Buffer.from(picture));
    const x = Math.max(0, Math.round(rect.x));
    const y = Math.max(0, Math.round(rect.y));
    const width = Math.min(img.width - x, Math.round(rect.width));
    const height = Math.min(img.height - y, Math.round(rect.height));
    const canvas = createCanvas(width, height);
    canvas.getContext('2d').drawImage(img, x, y, width, height, 0, 0, width, height);
    return { mime: 'image/jpeg', data: new Uint8Array(canvas.toBuffer('image/jpeg', 92)), width, height };
  }
}

let printer: Printer | null = null;
export function getPrinter(): Printer {
  printer ??= new ChromePrinter();
  return printer;
}
