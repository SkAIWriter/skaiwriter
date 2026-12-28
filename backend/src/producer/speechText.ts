import { withoutImages } from '@skai/shared';
import type { PronunciationHint } from '../providers/tts';

/*
 * What read-aloud sends to the voice: prose without markup, in short pieces, with the pauses
 * between them. Everything here is mechanical and works in any language.
 */

/** Seconds of silence before a piece: within a scene, at a scene break, and between chapters. */
export const PAUSES = { piece: 0.5, scene: 2, section: 3 } as const;

export interface SpeechPiece {
  text: string;
  /** Silence before it, in seconds; none before the first. */
  pause: number;
}

/** Read-aloud reads prose, not Markdown markup. Pictures are not read. */
export function speakableText(markdown: string): string {
  return withoutImages(markdown)
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>]+/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** The scenes of a text. A paragraph with no letter or digit in it (⁂, * * *, ---) is a break: a pause, not words. */
function scenesOf(markdown: string): string[] {
  const scenes: string[][] = [[]];
  for (const para of withoutImages(markdown).split(/\n\s*\n/)) {
    if (!para.trim()) continue;
    if (/[\p{L}\p{N}]/u.test(para)) scenes.at(-1)?.push(para);
    else scenes.push([]);
  }
  return scenes.map((s) => speakableText(s.join('\n\n'))).filter(Boolean);
}

const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** A paragraph too long for one piece, split between sentences, or between words when one sentence is too long. */
function splitParagraph(para: string, max: number): string[] {
  if (para.length <= max) return [para];
  const out: string[] = [];
  let current = '';
  for (const { segment } of sentences.segment(para)) {
    for (const part of segment.length > max ? (segment.match(new RegExp(`[^]{1,${max}}(?=\\s|$)`, 'g')) ?? [segment]) : [segment]) {
      if (current && current.length + part.length > max) {
        out.push(current.trim());
        current = '';
      }
      current += part;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/** Whole paragraphs, as many as fit in each piece. */
export function chunkText(text: string, max: number): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const piece of text.split(/\n\n+/).flatMap((p) => splitParagraph(p, max))) {
    if (current && current.length + piece.length + 2 > max) {
      chunks.push(current);
      current = '';
    }
    current = current ? `${current}\n\n${piece}` : piece;
  }
  if (current) chunks.push(current);
  return chunks;
}

/** Sections (the chapters of a book) as pieces to read, in order. A piece never runs across a scene or a section. */
export function piecesOf(sections: string[], max: number): SpeechPiece[] {
  const pieces: SpeechPiece[] = [];
  for (const section of sections) {
    scenesOf(section).forEach((scene, s) => {
      chunkText(scene, max).forEach((text, c) => {
        pieces.push({ text, pause: !pieces.length ? 0 : c ? PAUSES.piece : s ? PAUSES.scene : PAUSES.section });
      });
    });
  }
  return pieces;
}

/** Lower case, without accents, to compare a file's name with a word. */
function plain(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

/**
 * The chapter with its heading said in full: "# One" in chapter-01.md is "Chapter One". Only a file
 * named after the author's word gets it, so a prologue keeps its own heading.
 */
export function withSpokenHeading(markdown: string, fileName: string, chapterWord: string): string {
  const heading = /^\s*#\s+(.+)/.exec(markdown)?.[1]?.trim();
  if (!heading || !chapterWord || !plain(fileName).startsWith(plain(chapterWord)) || plain(heading).includes(plain(chapterWord))) return markdown;
  // The full stop gives the voice a stop before the first sentence.
  return markdown.replace(/^\s*#\s+.+/, () => `# ${chapterWord} ${heading}${/[\p{L}\p{N}]$/u.test(heading) ? '.' : ''}`);
}

/**
 * The text with the author's own cases written the way they are said. A model told only by a note
 * said the same name three ways in one chapter (2026-12-28); given the respelling it was right each time.
 * Whole words only, so a short name is never changed inside a longer word.
 */
export function respell(text: string, cases: PronunciationHint[]): string {
  const said = new Map(cases.filter((h) => h.term && h.sayAs).map((h) => [h.term, h.sayAs]));
  if (!said.size) return text;
  const terms = [...said.keys()].sort((a, b) => b.length - a.length).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${terms.join('|')})(?![\\p{L}\\p{N}])`, 'gu'), (term) => said.get(term) ?? term);
}
