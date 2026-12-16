import { inflateRawSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { buildEbook, ebookInfo } from '../build/ebook';
import { zip } from '../providers/zip';
import { ALL_FIELDS, tempWorkspace } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

/** Read a zip back: each entry's name, method and text, in order. */
function unzip(data: Uint8Array): { name: string; stored: boolean; data: Buffer }[] {
  const b = Buffer.from(data);
  const out: { name: string; stored: boolean; data: Buffer }[] = [];
  let i = 0;
  while (b.readUInt32LE(i) === 0x04034b50) {
    const method = b.readUInt16LE(i + 8);
    const size = b.readUInt32LE(i + 18);
    const nameLength = b.readUInt16LE(i + 26);
    const extra = b.readUInt16LE(i + 28);
    const name = b.subarray(i + 30, i + 30 + nameLength).toString('utf8');
    const body = b.subarray(i + 30 + nameLength + extra, i + 30 + nameLength + extra + size);
    out.push({ name, stored: method === 0, data: method === 0 ? Buffer.from(body) : inflateRawSync(body) });
    i += 30 + nameLength + extra + size;
  }
  return out;
}

// A 1×1 PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

describe('the ebook (spec §10.6)', () => {
  it('writes a zip that reads back, in order', () => {
    const files = unzip(zip([{ name: 'mimetype', data: Buffer.from('application/epub+zip'), stored: true }, { name: 'a/b.txt', data: Buffer.from('hello '.repeat(50)) }]));
    expect(files.map((f) => [f.name, f.stored, f.data.toString()])).toEqual([
      ['mimetype', true, 'application/epub+zip'],
      ['a/b.txt', false, 'hello '.repeat(50)],
    ]);
  });

  it('makes a reflowable EPUB 3 of the latest version, with its pictures and contents', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'The Pond & Co' }));
    expect((await ebookInfo(store)).problem).toMatch(/no draft yet/);

    await store.writeVersion(
      1,
      {
        'draft/section-01.md': '# Morning\n\nThe pond woke.<br>\nIt was *cold* & grey.\n\n![A frog on a log](images/frog-1)\n\n---\n\nThe end.\n',
        'draft/section-02.md': 'No heading here, "just" words.\n',
      },
      { 'images/frog-1.png': PNG },
    );
    const info = await ebookInfo(store);
    expect(info).toMatchObject({ version: 1, title: 'The Pond & Co', author: '', language: 'en', pictures: 1, cover: null, problem: null, fileName: 'The Pond  Co - v1.epub' });
    expect(info.chapters).toEqual([
      { file: 'section-01.md', title: 'Morning' },
      { file: 'section-02.md', title: 'Section 2' },
    ]);

    const files = unzip((await buildEbook(store)).data);
    const text = (name: string) => files.find((f) => f.name === name)?.data.toString('utf8') ?? '';
    // The format requires mimetype first and uncompressed.
    expect(files[0]).toMatchObject({ name: 'mimetype', stored: true });
    expect(text('META-INF/container.xml')).toContain('full-path="OEBPS/content.opf"');

    const opf = text('OEBPS/content.opf');
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain('<dc:title>The Pond &amp; Co</dc:title>');
    expect(opf).toMatch(/<dc:identifier id="book-id">urn:uuid:[0-9a-f-]{36}<\/dc:identifier>/);
    expect(opf).toMatch(/<meta property="dcterms:modified">\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/meta>/);
    expect(opf).toContain('properties="nav"');
    expect(opf).toContain('<item id="img001" href="images/frog-1.png" media-type="image/png"/>');
    // No fixed layout: the text reflows.
    expect(opf).not.toContain('pre-paginated');
    expect(text('OEBPS/style.css')).not.toMatch(/font-size:\s*\d+(px|pt)/);
    // Every manifest item is in the package.
    for (const [, href] of opf.matchAll(/href="([^"]+)"/g)) expect(files.some((f) => f.name === `OEBPS/${href}`)).toBe(true);

    const one = text('OEBPS/text/section-01.xhtml');
    expect(one).toContain('<figure class="picture"><img src="../images/frog-1.png" alt="A frog on a log"/><figcaption>A frog on a log</figcaption></figure>');
    expect(one).toContain('<hr/>');
    expect(one).toContain('<br/>');
    expect(one).toContain('&amp; grey');
    // Well-formed: no void element left open.
    for (const f of files.filter((x) => x.name.endsWith('.xhtml'))) expect(f.data.toString()).not.toMatch(/<(br|hr|img)\b[^>]*[^/]>/);
    expect(text('OEBPS/nav.xhtml')).toContain('<li><a href="text/section-02.xhtml">Section 2</a></li>');
    expect(text('OEBPS/toc.ncx')).toContain('<content src="text/section-01.xhtml"/>');
  });
});
