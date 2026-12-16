import { marked, type Token, type Tokens } from 'marked';
import { FIT_PROPERTY, PRINT_PROPERTIES_CSS, SIDE_PROPERTY, SPLIT_PROPERTY } from '../providers/print/fit';

/**
 * The book as HTML for a PDF build (spec §10.3). This part is fixed and plain: the words,
 * pictures and structure, with no styling. The designer agent writes all the CSS, so a
 * profile can ask for any layout CSS paged media can express.
 */

export interface BookPicture {
  data: Uint8Array;
  mime: string;
}

export interface BookInput {
  title: string;
  format: string;
  version: number;
  /** Draft files in reading order. */
  chapters: { file: string; markdown: string }[];
  pictures: Map<string, BookPicture>;
}

/** What the designer styles. It goes in the designer's brief, so keep it in step with `bookHtml`. */
export const BOOK_STRUCTURE = `The HTML you style (it has no other styling; your CSS is the whole design):

<body>
  <section class="title-page">
    <h1 class="book-title">…</h1> <p class="book-format">…</p> <p class="book-version">Version N</p>
  </section>
  <section class="chapter" data-file="section-01.md">   (one per draft file, in reading order)
    <div class="run">…</div>   the text between pictures, as HTML from Markdown: p, h1–h6, blockquote, ul/ol, hr, em, strong.
                               A chapter's own title, when it has one, is the h1 at the start of its first run.
                               A scene break is either an hr (a Markdown rule) or <p class="scene-break">⁂</p>, a paragraph
                               that is only a mark (⁂, * * *, a dash): style both, for example centred, with no indent.
    <figure class="picture portrait|landscape|square" data-id="…"><img src="…" alt="…"><figcaption>caption</figcaption></figure>
                               a picture comes right after the text it illustrates
    <div class="run">…</div>
  </section>
  …
</body>

Every chapter section has at least one run or picture; a chapter may start or end with a picture.

Chrome prints this with your CSS. It supports CSS paged media: @page with size and margin, @page :first, :left and :right,
named pages (page: name), the page-margin boxes (@top-center, @bottom-right and so on) with counter(page),
break-before / break-after / break-inside with page and avoid, and widows and orphans.
Chrome ignores break-before / break-after: left and right (it adds no blank page), so never use them: use ${SIDE_PROPERTY} below.
Pages are printed in reading order, one PDF page each; a two-page view in a PDF viewer shows facing pages.
To fill a page exactly (for example to centre something vertically), give the element the page's content height
(the page height minus its top and bottom margins) and use flexbox. Fonts: system fonts, or Google Fonts through @import.

The printer does three things CSS can't. Each works on any chapter, whatever its length or language:

Text too long for one page: give the box a fixed page height and set ${SPLIT_PROPERTY}: paragraphs on it (for example
\`.run { height: 6.7in; break-before: page; display: flex; flex-direction: column; justify-content: center; ${SPLIT_PROPERTY}: paragraphs; }\`).
The printer moves whole paragraphs into copies of the box placed after it, as many as needed and shared out evenly, and never
ends a copy with a heading. Each copy has the box's classes, so each page is its own box: centred, numbered and sized by your
rule. Copies after the first have the attribute data-continued. Never split text by counting paragraphs in CSS (:nth-child),
and never make a box taller than one page to hold several pages of text: Chrome cannot centre or split such a box page by page.

A box that must start on a left or right page: set ${SIDE_PROPERTY}: left (or right) on it. The printer starts it on a new page,
prints, sees where it lands and puts a blank page before it when it is on the wrong side. Page 1 is a right-hand page.
A blank page is a div.blank-page on the named page "blank": style it with @page blank (for example no page number).

Text that may not fit its box: set ${FIT_PROPERTY} on the box (for example \`.run { height: 6.8in; font-size: 17pt; ${FIT_PROPERTY}: 14pt; }\`).
The printer then shrinks that box's type, only as far as it must and never below that size, until its content fits.
It does this for any box, whatever the text, so one general rule covers every chapter in this version and the next.
Inside such a box give sizes in em, so they shrink with it. Boxes that still don't fit are measured and reported.

Pages on paper: your CSS lays out single book pages, with @page size the size of one finished book page (for
example 5.5in 8.5in). When the author wants the pages printed two to a sheet, to be cut and stacked or folded into a
booklet, choose that in sheets and choose the paper: after printing, the printer places the book pages on the paper,
two to a side, in the order cutting or folding needs, and makes them smaller only if they don't fit. Never make the pages landscape or put two pages side by side in CSS for this.

Write rules that work for any chapter. Never target a chapter by its data-file or its position: the words change
with every version, so a rule for one chapter breaks the next build. The data-file attribute is there only to name
a chapter in reports.`;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** The picture a paragraph places, when the paragraph is nothing but one picture line. */
export function pictureOf(token: Token): { id: string; caption: string } | null {
  if (token.type !== 'paragraph') return null;
  const only = (token as Tokens.Paragraph).tokens?.filter((t) => !(t.type === 'text' && !t.raw.trim()));
  const img = only?.length === 1 && only[0]?.type === 'image' ? (only[0] as Tokens.Image) : null;
  const m = img ? /^images\/([a-z0-9][a-z0-9-]*)$/.exec(img.href) : null;
  return m?.[1] && img ? { id: m[1], caption: img.text } : null;
}

/** Pixel size from a PNG's IHDR or a JPEG's start-of-frame marker; null when unreadable. */
export function pictureSize(data: Uint8Array, mime: string): { width: number; height: number } | null {
  const b = Buffer.from(data);
  if (mime === 'image/png' && b.length >= 24) return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  if (mime !== 'image/jpeg') return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1] ?? 0;
    const length = b.readUInt16BE(i + 2);
    // SOF0–SOF15 carry the size, except DHT (C4), JPG (C8) and DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + length;
  }
  return null;
}

function shapeOf(picture: BookPicture | undefined): 'portrait' | 'landscape' | 'square' {
  const size = picture ? pictureSize(picture.data, picture.mime) : null;
  if (!size) return 'square';
  const ratio = size.width / size.height;
  return ratio > 1.1 ? 'landscape' : ratio < 0.9 ? 'portrait' : 'square';
}

function figure(id: string, caption: string, picture: BookPicture | undefined): string {
  const src = picture ? `data:${picture.mime};base64,${Buffer.from(picture.data).toString('base64')}` : '';
  const img = src ? `<img src="${src}" alt="${escapeHtml(caption)}">` : '';
  return `<figure class="picture ${shapeOf(picture)}" data-id="${escapeHtml(id)}">${img}<figcaption>${escapeHtml(caption)}</figcaption></figure>`;
}

/**
 * A paragraph that is only a scene-break mark: no letter or digit in any script, such as ⁂,
 * "* * *" written as text, or a lone dash. CSS can't select a paragraph by its text, so the build
 * marks it; a Markdown rule (*** or ---) is already an hr. Project N's v0011 build (2026-12-14) went
 * three rounds trying to centre ⁂ breaks that arrived as plain indented paragraphs.
 */
export function sceneBreakOf(token: Token): Tokens.HTML | null {
  if (token.type !== 'paragraph') return null;
  const text = (token as Tokens.Paragraph).text.trim();
  if (!text || /[\p{L}\p{N}]/u.test(text)) return null;
  const html = `<p class="scene-break">${escapeHtml(text)}</p>\n`;
  return { type: 'html', raw: html, text: html, pre: false, block: true };
}

/** The book's HTML with the designer's CSS. */
export function bookHtml(book: BookInput, css: string): string {
  const chapters = book.chapters.map(({ file, markdown }) => {
    const parts: string[] = [];
    let run: Token[] = [];
    const flush = () => {
      const html = run.length ? marked.parser(Object.assign(run, { links: {} })) : '';
      if (html.trim()) parts.push(`<div class="run">${html}</div>`);
      run = [];
    };
    for (const token of marked.lexer(markdown)) {
      const pic = pictureOf(token);
      if (!pic) {
        run.push(sceneBreakOf(token) ?? token);
        continue;
      }
      flush();
      parts.push(figure(pic.id, pic.caption, book.pictures.get(pic.id)));
    }
    flush();
    return `<section class="chapter" data-file="${escapeHtml(file)}">\n${parts.join('\n')}\n</section>`;
  });
  return [
    '<!doctype html>',
    `<html><head><meta charset="utf-8"><title>${escapeHtml(book.title)}</title><style>\n${PRINT_PROPERTIES_CSS}\n${css}\n</style></head><body>`,
    `<section class="title-page"><h1 class="book-title">${escapeHtml(book.title)}</h1><p class="book-format">${escapeHtml(book.format)}</p><p class="book-version">Version ${book.version}</p></section>`,
    ...chapters,
    '</body></html>',
  ].join('\n');
}

/** Facts about the book the designer needs to plan pages, without the whole text. */
export function bookFacts(book: BookInput): string {
  // Characters, not words: it is what fills a page, and it means the same in every language.
  const size = (s: string) => s.replace(/\s+/g, ' ').trim().length;
  const lines = book.chapters.map(({ file, markdown }) => {
    const pieces: string[] = [];
    let text = '';
    for (const token of marked.lexer(markdown)) {
      const pic = pictureOf(token);
      if (!pic) {
        text += `${token.raw}\n`;
        continue;
      }
      if (text.trim()) pieces.push(`text of ${size(text)} characters`);
      text = '';
      pieces.push(`${shapeOf(book.pictures.get(pic.id))} picture`);
    }
    if (text.trim()) pieces.push(`text of ${size(text)} characters`);
    return `- ${file}: ${pieces.join(', ') || 'empty'}`;
  });
  return [`Title: ${book.title}`, `Format: ${book.format}`, `Chapters, in order, with their text runs and pictures:`, ...lines].join('\n');
}
