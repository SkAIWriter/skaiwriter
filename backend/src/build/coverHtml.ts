import type { CoverGeometry, CoverRect, CoverWords } from '@skai/shared';
import { coverLength } from '@skai/shared';
import { FIT_PROPERTY, PRINT_PROPERTIES_CSS } from '../providers/print/fit';
import { escapeHtml } from './html';

/**
 * A cover as HTML (spec §10.5). The geometry is fixed here, from the author's size: the page,
 * the art across the whole cover, and the three panels the words may use (back, spine, front,
 * each inside its safe margin). The designer writes the CSS for the words only; the fixed
 * rules come after it and win, so no layout can move a panel or resize the cover.
 */

export interface CoverInput {
  geometry: CoverGeometry;
  words: CoverWords;
  art: { data: Uint8Array; mime: string };
}

/** What the designer styles. It goes in the designer's brief, so keep it in step with `coverHtml`. */
export const COVER_STRUCTURE = `The HTML you style (the art and the panels are placed already; your CSS styles the words):

<div class="cover">                 the whole cover, bleed included
  <img class="art">                 the painted art, filling the cover (object-fit: cover; you may set object-position)
  <section class="back">            the back cover's safe area
    <div class="back-text"><p>…</p>…</div>        the back-cover text, when there is any
  </section>
  <section class="spine">           the spine's safe area
    <div class="spine-text">…</div>               the spine words, only when the spine is wide enough
  </section>
  <section class="front">           the front cover's safe area
    <h1 class="title">…</h1> <p class="subtitle">…</p> <p class="author">…</p>   (empty ones are left out)
  </section>
  <div class="barcode-area"></div>  the printer's barcode box on the back, when it is kept clear
</div>

The cover, the art, the panels and the barcode box have fixed positions and sizes; rules that move or resize them are overridden.
Inside a panel you decide everything: display (flex or grid), alignment, spacing, padding, fonts, sizes, colours,
text shadows, a tinted band behind text so it reads over the art. Every word must stay inside its panel and off the
barcode box: words outside are measured and fail the round.
Spine text runs along the spine: rotate it (writing-mode: vertical-rl reads top to bottom, the English-language
convention; use the book's own convention for other languages) and keep it centred across the spine's width.
Fonts: system fonts, or Google Fonts through @import at the top of your CSS. Sizes in pt.
Text that may not fit its box: set ${FIT_PROPERTY} on the box; the printer shrinks its type, never below that size, until it fits.`;

const at = (unit: string, r: CoverRect) => `left: ${r.x}${unit} !important; top: ${r.y}${unit} !important; width: ${r.width}${unit} !important; height: ${r.height}${unit} !important;`;

/** The rules no layout may change, placed after the designer's. */
function fixedCss(g: CoverGeometry): string {
  const u = g.unit;
  return [
    `@page { size: ${g.fullWidth}${u} ${g.fullHeight}${u}; margin: 0; }`,
    'html, body { margin: 0 !important; padding: 0 !important; }',
    `.cover { position: relative !important; width: ${g.fullWidth}${u} !important; height: ${g.fullHeight}${u} !important; overflow: hidden !important; margin: 0 !important; transform: none !important; }`,
    '.art { position: absolute !important; left: 0 !important; top: 0 !important; width: 100% !important; height: 100% !important; object-fit: cover; margin: 0 !important; transform: none !important; }',
    '.back, .spine, .front, .barcode-area { position: absolute !important; box-sizing: border-box !important; margin: 0 !important; transform: none !important; }',
    `.back { ${at(u, g.panels.back)} }`,
    `.spine { ${at(u, g.panels.spine)} }`,
    `.front { ${at(u, g.panels.front)} }`,
    g.barcode ? `.barcode-area { ${at(u, g.barcode)} }` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

const paragraphs = (text: string) =>
  text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');

export function coverHtml(cover: CoverInput, css: string): string {
  const { geometry: g, words: w } = cover;
  const line = (tag: string, cls: string, text: string) => (text.trim() ? `<${tag} class="${cls}">${escapeHtml(text.trim())}</${tag}>` : '');
  const src = `data:${cover.art.mime};base64,${Buffer.from(cover.art.data).toString('base64')}`;
  return [
    '<!doctype html>',
    `<html><head><meta charset="utf-8"><title>${escapeHtml(w.title || 'Cover')}</title><style>\n${PRINT_PROPERTIES_CSS}\n${css}\n${fixedCss(g)}\n</style></head><body>`,
    '<div class="cover">',
    `<img class="art" src="${src}" alt="">`,
    `<section class="back" data-panel="back" data-keep-inside>${w.back.trim() ? `<div class="back-text">${paragraphs(w.back)}</div>` : ''}</section>`,
    `<section class="spine" data-panel="spine" data-keep-inside>${g.spineText ? line('div', 'spine-text', w.spine) : ''}</section>`,
    `<section class="front" data-panel="front" data-keep-inside>${line('h1', 'title', w.title)}${line('p', 'subtitle', w.subtitle)}${line('p', 'author', w.author)}</section>`,
    g.barcode ? '<div class="barcode-area" data-keep-clear></div>' : '',
    '</div>',
    '</body></html>',
  ].join('\n');
}

/** The cover's sizes and words for the designer's brief. */
export function coverFacts(cover: CoverInput): string {
  const { geometry: g, words: w } = cover;
  const len = (n: number) => coverLength(g.unit, n);
  const box = (r: CoverRect) => `${len(r.width)} wide × ${len(r.height)} tall`;
  return [
    `- The whole cover: ${len(g.fullWidth)} × ${len(g.fullHeight)}, bleed included (${g.px.width} × ${g.px.height} px at 300 DPI).`,
    `- Front panel (the words' safe area): ${box(g.panels.front)}. Back panel: ${box(g.panels.back)}.`,
    g.spineText ? `- Spine panel: ${box(g.panels.spine)}. The spine is ${len(g.spine)} wide.` : `- The spine is ${len(g.spine)} wide, too narrow for words, so it carries none.`,
    g.barcode ? `- The barcode box on the back: ${box(g.barcode)}, at the bottom right. Keep it clear of words.` : '',
    '',
    '## The words',
    '',
    `- Title: ${w.title.trim() || '(none)'}`,
    `- Subtitle: ${w.subtitle.trim() || '(none)'}`,
    `- Author: ${w.author.trim() || '(none)'}`,
    g.spineText ? `- Spine: ${w.spine.trim() || '(none)'}` : '',
    `- Back-cover text: ${w.back.trim() ? `\n\n${w.back.trim()}` : '(none)'}`,
  ]
    .filter((l) => l !== null)
    .join('\n');
}
