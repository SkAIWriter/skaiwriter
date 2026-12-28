import { createHash } from 'node:crypto';
import { marked, type Token, type Tokens } from 'marked';
import type { CoverVersion, EbookInfo } from '@skai/shared';
import { sortPaths } from '../projects/content';
import { NOTHING_PUBLISHED, readPublished } from '../projects/publication';
import { EXT, versionPictures } from '../projects/pictures';
import type { ProjectStore } from '../projects/projectStore';
import { getPrinter } from '../providers/print';
import { zip, type ZipEntry } from '../providers/zip';
import { currentCover, readSettings } from './cover';
import { escapeHtml, pictureOf, pictureSize, type BookPicture } from './html';

/**
 * The ebook (spec §10.6): the latest version as a reflowable EPUB 3, the format Amazon KDP and
 * most stores take. Made from the draft and its pictures with no model call, so it costs nothing
 * and is made fresh on each download. The text flows: no page sizes, no fixed type sizes, so the
 * reader's device sets the type and the pages.
 */

export interface EbookBook {
  /** A stable id for this version of this project, for the package. */
  id: string;
  version: number;
  title: string;
  author: string;
  language: string;
  /** When the book was made, as `YYYY-MM-DDThh:mm:ssZ`. */
  modified: string;
  chapters: { file: string; markdown: string }[];
  pictures: Map<string, BookPicture>;
  cover: BookPicture | null;
}

export class EbookError extends Error {}

/**
 * Pictures wider than this are scaled down and saved as JPEG. Amazon charges a delivery fee per
 * megabyte on every sale at the 70% royalty: Circle Pond's 14 two-thousand-pixel pictures made a
 * 48 MB EPUB (2026-12-07), about $7 a copy. 1600 px fills a tablet screen.
 */
export const EBOOK_PICTURE_PX = 1600;

/** Every file in the package is under this folder. */
const ROOT = 'OEBPS';

const STYLE = `body { margin: 0 4%; line-height: 1.45; }
h1, h2, h3, h4 { text-align: center; line-height: 1.2; page-break-after: avoid; break-after: avoid; }
p { margin: 0 0 0.8em; }
blockquote { margin: 1em 5%; }
hr { border: 0; text-align: center; margin: 1.5em 0; }
hr::after { content: "* * *"; }
figure.picture { margin: 1em 0; text-align: center; page-break-inside: avoid; break-inside: avoid; }
figure.picture img { max-width: 100%; max-height: 95vh; height: auto; }
figcaption { font-size: 0.9em; font-style: italic; margin-top: 0.4em; }
section.title-page { text-align: center; margin-top: 25%; }
section.title-page .author { margin-top: 2em; font-size: 1.2em; }
body.cover { margin: 0; padding: 0; text-align: center; }
body.cover img { max-width: 100%; max-height: 100vh; height: auto; }
`;

/** A chapter's title in the contents: its first heading, else its place in the book. */
function chapterTitle(markdown: string, n: number): string {
  const heading = marked.lexer(markdown).find((t): t is Tokens.Heading => t.type === 'heading');
  return heading?.text.trim() || `Section ${n}`;
}

function chapterHref(file: string): string {
  return `text/${file.replace(/\.md$/i, '').replace(/[^A-Za-z0-9._-]+/g, '-')}.xhtml`;
}

function pictureHref(id: string, picture: BookPicture): string {
  return `images/${id}.${EXT[picture.mime] ?? 'img'}`;
}

/**
 * HTML from marked, made well-formed XHTML: void elements closed, and named entities XML
 * doesn't know written as numbers.
 */
function xhtml(html: string): string {
  return html
    .replace(/<(br|hr|img|wbr|col|area|source|input)\b([^>]*?)\s*\/?>/gi, '<$1$2/>')
    .replace(/&nbsp;/g, '&#160;')
    .replace(/&mdash;/g, '&#8212;')
    .replace(/&ndash;/g, '&#8211;')
    .replace(/&hellip;/g, '&#8230;');
}

function page(title: string, language: string, body: string, bodyClass = ''): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<!DOCTYPE html>',
    `<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeHtml(language)}" lang="${escapeHtml(language)}">`,
    `<head><meta charset="utf-8"/><title>${escapeHtml(title)}</title><link rel="stylesheet" type="text/css" href="${bodyClass === 'cover' ? '' : '../'}style.css"/></head>`,
    `<body${bodyClass ? ` class="${bodyClass}"` : ''}>`,
    body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function chapterBody(markdown: string, pictures: Map<string, BookPicture>): string {
  const parts: string[] = [];
  let run: Token[] = [];
  const flush = () => {
    if (run.length) parts.push(xhtml(marked.parser(Object.assign(run, { links: {} }))));
    run = [];
  };
  for (const token of marked.lexer(markdown)) {
    const pic = pictureOf(token);
    if (!pic) {
      run.push(token);
      continue;
    }
    flush();
    const picture = pictures.get(pic.id);
    // A picture with no file is left out; its caption alone would read as a stray line.
    if (picture) parts.push(`<figure class="picture"><img src="../${pictureHref(pic.id, picture)}" alt="${escapeHtml(pic.caption)}"/><figcaption>${escapeHtml(pic.caption)}</figcaption></figure>`);
  }
  flush();
  return parts.join('\n');
}

/** Every file of the EPUB, in package order: `mimetype` first and uncompressed, as the format requires. */
export function epubEntries(book: EbookBook): ZipEntry[] {
  const text = (s: string) => new Uint8Array(Buffer.from(s, 'utf8'));
  const lang = book.language;
  const chapters = book.chapters.map((c, i) => ({ ...c, href: chapterHref(c.file), title: chapterTitle(c.markdown, i + 1), id: `ch${String(i + 1).padStart(3, '0')}` }));
  const used = new Set(book.chapters.flatMap((c) => marked.lexer(c.markdown).flatMap((t) => pictureOf(t)?.id ?? [])));
  const pictures = [...book.pictures].filter(([id]) => used.has(id));

  const entries: ZipEntry[] = [
    { name: 'mimetype', data: text('application/epub+zip'), stored: true },
    {
      name: 'META-INF/container.xml',
      data: text(`<?xml version="1.0" encoding="utf-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">\n  <rootfiles><rootfile full-path="${ROOT}/content.opf" media-type="application/oebps-package+xml"/></rootfiles>\n</container>\n`),
    },
    { name: `${ROOT}/style.css`, data: text(STYLE) },
  ];

  const manifest: string[] = [
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
    '<item id="style" href="style.css" media-type="text/css"/>',
  ];
  const spine: string[] = [];

  if (book.cover) {
    const href = `cover.${EXT[book.cover.mime] ?? 'img'}`;
    entries.push({ name: `${ROOT}/${href}`, data: book.cover.data }, { name: `${ROOT}/cover.xhtml`, data: text(page(book.title, lang, `<img src="${href}" alt="${escapeHtml(book.title)}"/>`, 'cover')) });
    manifest.push(`<item id="cover-image" href="${href}" media-type="${book.cover.mime}" properties="cover-image"/>`, '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>');
    spine.push('<itemref idref="cover" linear="no"/>');
  }

  const titlePage = `<section class="title-page" epub:type="titlepage"><h1>${escapeHtml(book.title)}</h1>${book.author ? `<p class="author">${escapeHtml(book.author)}</p>` : ''}</section>`;
  entries.push({ name: `${ROOT}/text/title.xhtml`, data: text(page(book.title, lang, titlePage)) });
  manifest.push('<item id="title" href="text/title.xhtml" media-type="application/xhtml+xml"/>');
  spine.push('<itemref idref="title"/>');

  for (const c of chapters) {
    entries.push({ name: `${ROOT}/${c.href}`, data: text(page(c.title, lang, `<section epub:type="chapter">\n${chapterBody(c.markdown, book.pictures)}\n</section>`)) });
    manifest.push(`<item id="${c.id}" href="${c.href}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="${c.id}"/>`);
  }
  pictures.forEach(([id, picture], i) => {
    entries.push({ name: `${ROOT}/${pictureHref(id, picture)}`, data: picture.data });
    manifest.push(`<item id="img${String(i + 1).padStart(3, '0')}" href="${pictureHref(id, picture)}" media-type="${picture.mime}"/>`);
  });

  const nav = page(
    book.title,
    lang,
    `<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>\n${chapters.map((c) => `<li><a href="${c.href}">${escapeHtml(c.title)}</a></li>`).join('\n')}\n</ol></nav>\n<nav epub:type="landmarks" hidden="hidden"><ol><li><a epub:type="bodymatter" href="${chapters[0]?.href ?? 'text/title.xhtml'}">Start</a></li></ol></nav>`,
  ).replace('href="../style.css"', 'href="style.css"');
  // The EPUB 2 contents, for older readers.
  const ncx = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">',
    `<head><meta name="dtb:uid" content="${book.id}"/><meta name="dtb:depth" content="1"/><meta name="dtb:totalPageCount" content="0"/><meta name="dtb:maxPageNumber" content="0"/></head>`,
    `<docTitle><text>${escapeHtml(book.title)}</text></docTitle>`,
    '<navMap>',
    ...chapters.map((c, i) => `<navPoint id="np${i + 1}" playOrder="${i + 1}"><navLabel><text>${escapeHtml(c.title)}</text></navLabel><content src="${c.href}"/></navPoint>`),
    '</navMap>',
    '</ncx>',
    '',
  ].join('\n');
  const opf = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="' + escapeHtml(lang) + '">',
    '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">',
    `<dc:identifier id="book-id">${book.id}</dc:identifier>`,
    `<dc:title>${escapeHtml(book.title)}</dc:title>`,
    book.author ? `<dc:creator>${escapeHtml(book.author)}</dc:creator>` : '',
    `<dc:language>${escapeHtml(lang)}</dc:language>`,
    `<meta property="dcterms:modified">${book.modified}</meta>`,
    // For EPUB 2 readers, Kindle's older converters among them.
    book.cover ? '<meta name="cover" content="cover-image"/>' : '',
    '</metadata>',
    `<manifest>\n${manifest.join('\n')}\n</manifest>`,
    `<spine toc="ncx">\n${spine.join('\n')}\n</spine>`,
    '</package>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
  entries.push({ name: `${ROOT}/nav.xhtml`, data: text(nav) }, { name: `${ROOT}/toc.ncx`, data: text(ncx) }, { name: `${ROOT}/content.opf`, data: text(opf) });
  return entries;
}

/** The parts of the book the ebook is made from, and why it can't be made yet. */
async function gather(store: ProjectStore): Promise<{ info: EbookInfo; book: Omit<EbookBook, 'cover'> | null; cover: Awaited<ReturnType<typeof currentCover>> }> {
  const draft = await readPublished(store);
  const meta = await store.readMeta();
  const words = (await readSettings(store)).words;
  const cover = await currentCover(store);
  const title = words.title.trim() || meta.fields.workingTitle?.trim() || 'Untitled';
  const author = words.author.trim();
  const language = meta.fields.language?.trim() || 'en';
  const files = sortPaths(Object.keys(draft.files));
  const chapters = files.map((file) => ({ file, markdown: draft.files[file] ?? '' }));
  const pictures = draft.version ? await versionPictures(store, draft.version, draft.files) : new Map<string, BookPicture>();
  const safe = title.replace(/[^\w .-]+/g, '').trim() || 'Book';
  const info: EbookInfo = {
    version: draft.version,
    title,
    author,
    language,
    chapters: chapters.map((c, i) => ({ file: c.file, title: chapterTitle(c.markdown, i + 1) })),
    pictures: pictures.size,
    cover: cover?.n ?? null,
    fileName: `${safe} - v${draft.version}.epub`,
    problem: draft.excluded.length && !files.length ? NOTHING_PUBLISHED : draft.version === 0 || !files.length ? 'There is no draft yet. Merge your changes into a first version, then make the ebook.' : null,
  };
  if (info.problem) return { info, book: null, cover };
  return {
    info,
    book: {
      id: `urn:uuid:${uuidFrom(`${store.projectId}\n${draft.version}`)}`,
      version: draft.version,
      title,
      author,
      language,
      modified: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
      chapters,
      pictures,
    },
    cover,
  };
}

/** A UUID-shaped id that is the same each time for the same text. */
function uuidFrom(text: string): string {
  const h = createHash('sha256').update(text).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h.slice(16, 17), 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** The front of a wraparound cover, cut at the trim: the ebook's cover. */
async function frontOf(store: ProjectStore, cover: CoverVersion): Promise<BookPicture> {
  const { size, geometry } = cover;
  const px = geometry.px.width / geometry.fullWidth;
  const front = await getPrinter().crop(await store.readBytes(cover.files.png), {
    x: (size.bleed + size.trimWidth + geometry.spine) * px,
    y: size.bleed * px,
    width: size.trimWidth * px,
    height: size.trimHeight * px,
  });
  return { data: front.data, mime: front.mime };
}

export async function ebookInfo(store: ProjectStore): Promise<EbookInfo> {
  return (await gather(store)).info;
}

export async function buildEbook(store: ProjectStore): Promise<{ data: Uint8Array; name: string }> {
  const { info, book, cover } = await gather(store);
  if (!book) throw new EbookError(info.problem ?? 'Nothing to make');
  // The cover is cut from the print cover only when the book is made, not when it is described.
  const pictures = new Map<string, BookPicture>();
  for (const [id, picture] of book.pictures) pictures.set(id, await smaller(picture));
  return { data: zip(epubEntries({ ...book, pictures, cover: cover ? await frontOf(store, cover) : null })), name: info.fileName };
}

/** A picture at most EBOOK_PICTURE_PX wide; one already that small is left as it is. */
async function smaller(picture: BookPicture): Promise<BookPicture> {
  const size = pictureSize(picture.data, picture.mime);
  if (!size || size.width <= EBOOK_PICTURE_PX) return picture;
  const out = await getPrinter().preview(picture.data, EBOOK_PICTURE_PX);
  return { data: out.data, mime: out.mime };
}
