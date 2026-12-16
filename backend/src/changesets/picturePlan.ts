import { z } from 'zod';
import { blocksOf, IMAGE_SHAPES, imageLine, imagesIn, insertAfterBlocks, removeImage, type PlannedImage } from '@skai/shared';
import { runAgent } from '../agents/runner';
import { sortPaths, type FileMap } from '../projects/content';
import { listImages } from '../projects/pictures';
import type { ProjectStore } from '../projects/projectStore';
import { newId, readStyle } from '../producer/images';

/**
 * Picture planning (spec §10.2): when the author asks for pictures, or the format calls for
 * them, the Producer decides where each goes and writes its prompt. Placement is by block
 * number, so the words are never touched; the pictures are made when the author commits.
 */
const PicturePlanOut = z.object({
  pictures: z
    .array(
      z.object({
        name: z.string().describe('A short name for this picture, unique in this plan: lowercase words joined by hyphens'),
        path: z.string().describe('The draft file it goes in, e.g. section-03.md'),
        after: z.number().int().describe('The number of the block it follows; 0 puts it before the first block'),
        caption: z.string().describe("A short caption in the book's language saying what the picture shows"),
        prompt: z.string().describe('The picture described for an illustrator who has not read the book'),
        shape: z.enum(IMAGE_SHAPES),
        references: z
          .array(z.string())
          .describe('Earlier pictures this one must match: ids of pictures already made, or names of pictures earlier in this list. Name the earlier pictures that show the characters in this one.'),
      }),
    )
    .describe('New pictures to add. Empty when none are needed.'),
  revise: z
    .array(
      z.object({
        id: z.string().describe('A planned picture'),
        caption: z.string(),
        prompt: z.string(),
        shape: z.enum(IMAGE_SHAPES),
        references: z.array(z.string()),
      }),
    )
    .describe('Planned pictures (not yet made) to change, given in full. Empty if none.'),
  remove: z.array(z.string()).describe('Ids of planned pictures (not yet made) to take out. Empty if none.'),
  notes: z.string(),
});

const RULES = [
  'Place each picture right after the block that tells the moment it shows. Spread them through the book as the format asks, and never put two pictures next to each other.',
  'Leave every placed picture where it is unless the author asks otherwise.',
  "Write each prompt for an illustrator who has not read the book: who is in it, what each character looks like (species, colors, size, markings, clothing), where it happens, what is happening, the mood, and the framing. Describe a recurring character the same way in every prompt, and list as references the earlier pictures that show them.",
  'Leave the art style out of the prompts: it is added to every one. Ask for no words or lettering in the pictures.',
  "Write the prompts in English, which image models follow best, whatever the book's language; write captions in the book's language.",
].join('\n');

function numbered(draft: FileMap): string {
  return sortPaths(Object.keys(draft))
    .map((path) => {
      const text = draft[path] ?? '';
      return `### ${path}\n\n${blocksOf(text)
        .map((b, i) => `[${i + 1}] ${text.slice(b.start, b.end)}`)
        .join('\n\n')}`;
    })
    .join('\n\n');
}

export interface PlanResult {
  /** Draft files that gained or lost picture lines. */
  changed: string[];
  planned: PlannedImage[];
  notes: string;
}

/**
 * Plan the pictures for this run's draft. `draft` is updated in place. `carried` are pictures a
 * reworked proposal planned already; they stay unless the plan revises or removes them.
 */
export async function planPictures(opts: {
  store: ProjectStore;
  traceId: string;
  runPath: string;
  material: string;
  draft: FileMap;
  carried: PlannedImage[];
  brief: string;
  cleanPath: (p: string) => string;
}): Promise<PlanResult> {
  const { store, draft } = opts;
  const made = await listImages(store);
  const style = await readStyle(store);
  const run = await runAgent({
    store,
    agent: 'producer',
    purpose: 'picture-plan',
    traceId: opts.traceId,
    runPath: opts.runPath,
    schema: PicturePlanOut,
    context: opts.material,
    brief: [
      '# Task: plan the pictures for this book',
      'Decide which pictures the book needs and where each goes, following the target format, the intents and the planning note below. The pictures are made when the author accepts this proposal.',
      RULES,
      `## Planning note\n\n${opts.brief || '(none)'}`,
      `## The art style\n\n${style || '(none given yet)'}`,
      `## Pictures already made\n\n${made.map((r) => `- ${r.id}: ${r.caption}${r.attempts.at(-1) ? ` (prompt: ${r.attempts.at(-1)?.prompt})` : ''}`).join('\n') || '(none)'}`,
      `## Pictures planned and not made yet\n\n${opts.carried.map((p) => `- ${p.id} in ${p.path}: ${p.caption} (${p.shape}; prompt: ${p.prompt}; references: ${p.references.join(', ') || 'none'})`).join('\n') || '(none)'}`,
      `## The draft, by numbered block\n\nThese replace the committed draft in the project material. Picture lines are blocks too.\n\n${numbered(draft)}`,
    ].join('\n\n'),
  });
  const out = run.output;

  const removed = new Set(out.remove.filter((id) => opts.carried.some((p) => p.id === id)));
  const changed = new Set<string>();
  for (const id of removed) {
    for (const [path, text] of Object.entries(draft)) {
      if (!imagesIn(text).some((i) => i.id === id)) continue;
      draft[path] = removeImage(text, id);
      changed.add(path);
    }
  }
  const planned = new Map(opts.carried.filter((p) => !removed.has(p.id)).map((p) => [p.id, p]));
  for (const r of out.revise) {
    const p = planned.get(r.id);
    if (p) planned.set(r.id, { ...p, caption: r.caption.trim() || p.caption, prompt: r.prompt, shape: r.shape, references: r.references });
  }

  const ids = new Map<string, string>();
  const inserts = new Map<string, { after: number; line: string }[]>();
  for (const pic of out.pictures) {
    const path = opts.cleanPath(pic.path);
    if (!(path in draft) || !pic.prompt.trim() || !pic.caption.trim()) continue;
    const id = newId(pic.name || pic.caption);
    ids.set(pic.name, id);
    const references = pic.references.map((r) => ids.get(r) ?? r);
    planned.set(id, { id, caption: pic.caption.trim(), prompt: pic.prompt.trim(), shape: pic.shape, references, path });
    inserts.set(path, [...(inserts.get(path) ?? []), { after: pic.after, line: imageLine(id, pic.caption) }]);
  }
  for (const [path, list] of inserts) {
    draft[path] = insertAfterBlocks(draft[path] ?? '', list);
    changed.add(path);
  }

  // Only what the draft still shows gets made, and references only to pictures that will exist.
  const shown = new Set(Object.values(draft).flatMap((t) => imagesIn(t).map((i) => i.id)));
  const known = new Set([...made.map((r) => r.id), ...planned.keys()]);
  const result = [...planned.values()].filter((p) => shown.has(p.id)).map((p) => ({ ...p, references: p.references.filter((r) => known.has(r) && r !== p.id) }));
  return {
    changed: sortPaths([...changed]),
    planned: result,
    notes: out.notes,
  };
}
