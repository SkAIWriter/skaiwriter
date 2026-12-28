import { z } from 'zod';
import type { PdfProfile } from '@skai/shared';
import { SHEET_ARRANGEMENTS, type Paper, type SheetArrangement } from '../providers/print/impose';
import { PDF_PROFILES_DIR } from '../projects/folders';
import type { ProjectStore } from '../projects/projectStore';
import { joinPath } from '../storage/types';

/**
 * PDF build profiles (spec §10.3): how the author wants a PDF to look, in their own words,
 * under a name. Every project starts with these; from then on the project's files count.
 */
export const DEFAULT_PROFILES: PdfProfile[] = [
  {
    slug: 'childrens-book',
    name: "Children's book",
    description: `A picture book to read aloud to young children.

- Square pages, 8.5 × 8.5 inches, in reading order, so a two-page view shows each spread.
- Each picture on a page of its own, as large as the page allows, centred both ways.
- The words that go with a picture on the facing page, vertically centred, in large, friendly type with generous line spacing.
- No paragraph indent; a little space between paragraphs.
- Each chapter starts on a new page. Chapter titles small and quiet.
- A title page with the book's title. Small page numbers at the foot of text pages only.`,
  },
  {
    slug: 'printable-draft',
    name: 'Printable draft',
    description: `A manuscript to print and mark up with a pen.

- US Letter, portrait, 1-inch margins.
- A plain serif at 12 pt, double-spaced, left-aligned with a ragged right edge.
- First-line paragraph indent of half an inch, no space between paragraphs.
- Each chapter starts on a new page, with its title a third of the way down.
- Pictures at the text width where they fall, small enough to keep the text flowing, with the caption below in italics.
- A title page with the title, the format and the version. Page numbers at the top right, not on the title page.`,
  },
  {
    // The author's own profile (2026-12-14), made a default at their request. Its words ask for
    // the sheets and the paper; the designer chooses them (cut and stack, 11 × 8.5 in).
    slug: 'printable-spiral-bound-paperback-draft',
    name: 'Printable spiral-bound paperback draft',
    description: `A 5.5 × 8.5 inch draft book, printed at home and spiral bound.

- Landscape pages, so that when printed double-sided and cut in half vertically, the two halves stack to complete the book.
- A title page and front matter first, then all chapters in order, each starting on a right-hand page.`,
  },
];

const NOTES_HEADING = '## Notes from builds';

function file(slug: string, ext: 'md' | 'css' | 'layout.json'): string {
  return joinPath(PDF_PROFILES_DIR, `${slug}.${ext}`);
}

function render(name: string, description: string): string {
  return `# ${name.trim()}\n\n${description.trim()}\n`;
}

function parse(slug: string, text: string): PdfProfile {
  const lines = text.split('\n');
  const first = lines.findIndex((l) => l.trim());
  const heading = /^#\s+(.+)$/.exec(lines[first] ?? '');
  return { slug, name: heading?.[1]?.trim() ?? slug, description: (heading ? lines.slice(first + 1) : lines).join('\n').trim() };
}

function slugFor(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'profile'
  );
}

/** The project's profiles; a project that has never had any gets the defaults. */
export async function listProfiles(store: ProjectStore): Promise<PdfProfile[]> {
  if (!(await store.exists(PDF_PROFILES_DIR))) {
    for (const p of DEFAULT_PROFILES) await store.writeAssistant(file(p.slug, 'md'), render(p.name, p.description));
  }
  const out: PdfProfile[] = [];
  for (const entry of await store.list(PDF_PROFILES_DIR)) {
    if (entry.kind !== 'file' || !entry.name.endsWith('.md')) continue;
    const slug = entry.name.slice(0, -3);
    out.push(parse(slug, (await store.readOptional(file(slug, 'md'))) ?? ''));
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function readProfile(store: ProjectStore, slug: string): Promise<PdfProfile | null> {
  const profile = (await listProfiles(store)).find((p) => p.slug === slug);
  return profile ?? null;
}

/**
 * Save a profile in the author's words, kept in author/ like every other input. A new
 * profile (no slug) gets one from its name; a profile keeps its slug when renamed.
 */
export async function saveProfile(store: ProjectStore, slug: string | null, name: string, description: string): Promise<PdfProfile> {
  if (!name.trim()) throw new ProfileError('A profile needs a name');
  const existing = await listProfiles(store);
  let target = slug;
  if (!target) {
    const base = slugFor(name);
    target = base;
    for (let i = 2; existing.some((p) => p.slug === target); i++) target = `${base}-${i}`;
  } else if (!existing.some((p) => p.slug === target)) throw new ProfileError(`No profile "${slug}"`);
  const text = render(name, description);
  await store.recordAuthorInput('builds', `profile ${name}`, text);
  await store.writeAssistant(file(target, 'md'), text);
  return parse(target, text);
}

/** Remove a profile and its saved layout. Its builds stay in the version folders. */
export async function deleteProfile(store: ProjectStore, slug: string): Promise<void> {
  if (!(await readProfile(store, slug))) throw new ProfileError(`No profile "${slug}"`);
  await store.removeAssistant(file(slug, 'md'));
  await store.removeAssistant(file(slug, 'css'));
  await store.removeAssistant(file(slug, 'layout.json'));
}

/** Keep a note the author gave a build in the profile, so every later build follows it. */
export async function addProfileNote(store: ProjectStore, slug: string, note: string): Promise<void> {
  const profile = await readProfile(store, slug);
  if (!profile) throw new ProfileError(`No profile "${slug}"`);
  const description = profile.description.includes(NOTES_HEADING) ? `${profile.description}\n- ${note.trim()}` : `${profile.description}\n\n${NOTES_HEADING}\n\n- ${note.trim()}`;
  await saveProfile(store, slug, profile.name, description);
}

/**
 * The profile's last layout, where the next build starts: the CSS, and the designer's choices
 * that CSS can't hold (how pages go on sheets, files left out, what it understood).
 */
export interface PdfLayout {
  css: string;
  sheets: SheetArrangement;
  /** The paper the sheets print on, in inches; 0 × 0 when there are no sheets. */
  paper: Paper;
  leaveOut: string[];
  understood: string;
}

const LayoutChoices = z.object({ sheets: z.enum(SHEET_ARRANGEMENTS), paper: z.object({ width: z.number(), height: z.number() }).default({ width: 0, height: 0 }), leaveOut: z.array(z.string()), understood: z.string() });

/** The choices saved beside a layout's CSS; a layout from before 2026-12-14 has none: one page per sheet, nothing left out. */
export function layoutChoices(raw: string | null): Omit<PdfLayout, 'css'> {
  const parsed = raw === null ? null : LayoutChoices.safeParse(JSON.parse(raw));
  return parsed?.success ? parsed.data : { sheets: 'none', paper: { width: 0, height: 0 }, leaveOut: [], understood: '' };
}

export function layoutChoicesFile(layout: PdfLayout): string {
  return `${JSON.stringify({ sheets: layout.sheets, paper: layout.paper, leaveOut: layout.leaveOut, understood: layout.understood }, null, 2)}\n`;
}

export async function readLayout(store: ProjectStore, slug: string): Promise<PdfLayout | null> {
  const css = await store.readOptional(file(slug, 'css'));
  if (css === null) return null;
  return { css, ...layoutChoices(await store.readOptional(file(slug, 'layout.json'))) };
}

export async function saveLayout(store: ProjectStore, slug: string, layout: PdfLayout): Promise<void> {
  await store.writeAssistant(file(slug, 'css'), layout.css);
  await store.writeAssistant(file(slug, 'layout.json'), layoutChoicesFile(layout));
}

/** Draft files were renamed: each profile's list of files to leave out follows. */
export async function renameInLayouts(store: ProjectStore, rename: (names: string[]) => string[]): Promise<void> {
  for (const { slug } of await listProfiles(store)) {
    const layout = await readLayout(store, slug);
    if (layout?.leaveOut.length) await saveLayout(store, slug, { ...layout, leaveOut: rename(layout.leaveOut) });
  }
}

export class ProfileError extends Error {}
