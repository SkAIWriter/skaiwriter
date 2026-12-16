import { describe, expect, it } from 'vitest';
import { bookHtml } from '../build/html';

const book = (markdown: string) => bookHtml({ title: 'T', format: 'novel', version: 1, chapters: [{ file: 'chapter-01.md', markdown }], pictures: new Map() }, '');

describe('the book HTML', () => {
  // Project N's v0011 build (2026-12-14): ⁂ breaks came through as plain paragraphs, which no CSS can centre.
  it('marks a paragraph that is only a scene-break mark, in any script, and leaves words alone', () => {
    const html = book('# One\n\nJane left.\n\n⁂\n\nRoger stayed.\n\n* \\* \\*\n\n—\n\n***\n\n一二三\n\n42\n');
    expect(html).toContain('<p class="scene-break">⁂</p>');
    expect(html).toContain('<p class="scene-break">—</p>');
    expect(html).toContain('<hr>');
    // Words and numbers are never breaks, in any language.
    expect(html).toContain('<p>Jane left.</p>');
    expect(html).toContain('<p>一二三</p>');
    expect(html).toContain('<p>42</p>');
    // The break stays inside its run, so text on either side keeps one box.
    expect(html.match(/<div class="run">/g)).toHaveLength(1);
  });
});
