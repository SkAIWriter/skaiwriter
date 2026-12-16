import { z } from 'zod';

/**
 * Pictures in the draft (spec §10.2). A picture is one Markdown image on a line of its
 * own, pointing at `images/<id>`: `![Mia at the pond](images/mia-at-the-pond-3fa2)`.
 * The id names a record in assistant/images/<id>/ (every prompt and attempt) and, once
 * committed, the chosen picture in the version's images/ folder. These helpers read only
 * that Markdown structure, never the story's words, so they work in any language.
 */

/** Ids are lowercase letters, digits and hyphens. */
export const IMAGE_ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

const IMAGE_LINE = /^[ \t]*!\[([^\]\n]*)\]\(images\/([a-z0-9][a-z0-9-]{0,79})\)[ \t]*$/gm;

/** The Markdown line that places a picture. */
export function imageLine(id: string, caption: string): string {
  return `![${caption.replace(/[[\]\n]/g, ' ').trim()}](images/${id})`;
}

/** Every picture placed in a Markdown file, in order. */
export function imagesIn(markdown: string): { id: string; caption: string }[] {
  return [...markdown.matchAll(IMAGE_LINE)].map((m) => ({ id: m[2] ?? '', caption: m[1] ?? '' }));
}

/** The text without its picture lines: what is read aloud, and what an images-only edit leaves unchanged. */
export function withoutImages(markdown: string): string {
  return markdown.replace(IMAGE_LINE, '').replace(/\n{3,}/g, '\n\n').trim();
}

/** True when two versions of a file differ only in the pictures placed in them. */
export function differsOnlyInImages(before: string, after: string): boolean {
  return before !== after && withoutImages(before) === withoutImages(after);
}

/**
 * Where each Markdown block of a file starts and ends: runs of non-blank lines, split at
 * blank lines. Picture planning numbers these so an agent can say "after block 4" and a
 * picture line goes in without the words being touched.
 */
export function blocksOf(markdown: string): { start: number; end: number }[] {
  const out: { start: number; end: number }[] = [];
  const re = /[^\n]*\S[^\n]*(?:\n[^\n]*\S[^\n]*)*/g;
  for (const m of markdown.matchAll(re)) out.push({ start: m.index, end: m.index + m[0].length });
  return out;
}

/** Put picture lines in after the given blocks (0: before the first), leaving every other character as it was. */
export function insertAfterBlocks(markdown: string, inserts: { after: number; line: string }[]): string {
  const blocks = blocksOf(markdown);
  const at = (after: number) => (after <= 0 ? 0 : (blocks[Math.min(after, blocks.length) - 1]?.end ?? markdown.length));
  const sorted = inserts.map((x, i) => ({ ...x, i, pos: at(x.after) })).sort((a, b) => b.pos - a.pos || b.i - a.i);
  let out = markdown;
  for (const x of sorted) out = x.pos === 0 ? `${x.line}\n\n${out}` : `${out.slice(0, x.pos)}\n\n${x.line}${out.slice(x.pos)}`;
  return out;
}

/** The text with one picture's line taken out. */
export function removeImage(markdown: string, id: string): string {
  return markdown.replace(IMAGE_LINE, (line: string, _caption: string, lineId: string) => (lineId === id ? '' : line)).replace(/\n{3,}/g, '\n\n');
}

/** The picture's shape on the page. */
export const IMAGE_SHAPES = ['portrait', 'square', 'landscape'] as const;
export type ImageShape = (typeof IMAGE_SHAPES)[number];

export const ImageAttemptSchema = z.object({
  /** From 1, in the order made. */
  n: z.number().int().positive(),
  /** The author's prompt, as typed. */
  prompt: z.string(),
  /** The project art style that was added to the prompt. */
  style: z.string(),
  /** "provider/model". */
  model: z.string(),
  shape: z.enum(IMAGE_SHAPES),
  /** Ids of earlier pictures sent along as references (their chosen attempts). */
  references: z.array(z.string()).default([]),
  /** The picture, beside the record: a1.png, a2.jpg … */
  file: z.string(),
  mime: z.string(),
  at: z.string(),
  /** The prompt as kept in author/images/. */
  authorRef: z.string(),
  /** What the model said instead of, or as well as, the picture. */
  note: z.string().default(''),
});
export type ImageAttempt = z.infer<typeof ImageAttemptSchema>;

export const ImageRecordSchema = z.object({
  id: z.string().regex(IMAGE_ID),
  /** Shown under the picture and given as its description to agents and screen readers. */
  caption: z.string(),
  createdAt: z.string(),
  attempts: z.array(ImageAttemptSchema).default([]),
  /** The attempt the author chose, or null before they choose. */
  chosen: z.number().int().positive().nullable().default(null),
});
export type ImageRecord = z.infer<typeof ImageRecordSchema>;

/** A picture a proposal will put in the new version: which attempt of which record. */
export const ProposalImageSchema = z.object({
  id: z.string(),
  caption: z.string(),
  attempt: z.number().int().positive(),
  /** Where the attempt is, under assistant/images/. */
  source: z.string(),
  /** True when the version before had a different picture (or none) under this id. */
  changed: z.boolean(),
});
export type ProposalImage = z.infer<typeof ProposalImageSchema>;

/** A picture a merge planned: placed in the proposed draft, made when the author commits. */
export const PlannedImageSchema = z.object({
  id: z.string().regex(IMAGE_ID),
  caption: z.string(),
  /** The prompt the planner wrote; the art style is added when the picture is made. */
  prompt: z.string(),
  shape: z.enum(IMAGE_SHAPES),
  /** Earlier pictures (made or planned ahead of this one) to send along for consistency. */
  references: z.array(z.string()).default([]),
  /** The draft file it is placed in. */
  path: z.string(),
});
export type PlannedImage = z.infer<typeof PlannedImageSchema>;
