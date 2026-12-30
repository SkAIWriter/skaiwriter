import { createHash } from 'node:crypto';
import { z } from 'zod';
import { runAgent } from '../agents/runner';
import { sortPaths, type FileMap } from '../projects/content';
import { SUMMARIES_DIR } from '../projects/folders';
import type { ProjectStore } from '../projects/projectStore';
import { joinPath } from '../storage/types';

/**
 * A summary of each chapter, so an agent can see the whole book without reading all of it and
 * open the chapters it needs (runAgent's `library`). Every long-fiction system that scales keeps
 * something like this beside its story bible (DOME, SCORE, NarraWorld); sauce is the bible.
 *
 * A summary belongs to one exact text: it is stored under the text's SHA-256, so a chapter is
 * summarized once, and again only when its words change. Continuity writes them, from the
 * chapter alone, in the chapter's language.
 */

/** Summaries written at once. */
const AT_ONCE = 4;

const SummaryOut = z.object({
  summary: z.string().describe('The summary, in the chapter’s own language'),
});

const BRIEF = [
  '# Task: summarize one chapter for the other agents',
  'They will see your summary instead of the chapter, and decide from it whether they must read the chapter in full, so it has to tell them what is in it. Cover, in order:',
  '- what happens, scene by scene;',
  '- who is there, and what each wants, does, learns or hides;',
  '- where and when;',
  '- what it establishes: names, numbers, dates, money, objects, rules of the world;',
  '- threads it opens, moves on or closes;',
  '- how it ends, and the point of view and voice it is told in.',
  'Write about 200 to 400 words of plain prose and short lists, in the chapter’s own language. Report; do not judge it or suggest changes.',
].join('\n');

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Which text each chapter's latest summary was written from: path → the text's hash. */
const LATEST = joinPath(SUMMARIES_DIR, 'latest.json');
const LatestSchema = z.record(z.string(), z.string());

/** Put in front of a summary that was written from an earlier text of the chapter. */
export const EDITED_NOTE = '(This summary is of an earlier text of this chapter, which this merge has edited since. Read the chapter in full if the detail matters.)';

/**
 * Each chapter's summary, by path: read from the cache, or written now (a few at a time).
 *
 * `reuseEdited` is for a later round of a merge, whose edits are small: a chapter whose text has
 * no summary keeps the last summary written for it, marked as such, instead of getting a new
 * one. Project N's first merge (2026-12-06) wrote six new summaries in each later round, about
 * $0.50 and 2.5 minutes a round, for chapters a few lines had changed in. A chapter that has
 * never been summarized is summarized either way, and the next merge's first round writes fresh ones.
 */
export async function chapterSummaries(store: ProjectStore, draft: FileMap, run: { traceId: string; runPath?: string }, opts: { reuseEdited?: boolean } = {}): Promise<FileMap> {
  const out: FileMap = {};
  const todo: string[] = [];
  const rawLatest = await store.readOptional(LATEST);
  const parsedLatest = rawLatest === null ? null : LatestSchema.safeParse(JSON.parse(rawLatest));
  const latest: Record<string, string> = parsedLatest?.success ? parsedLatest.data : {};
  let moved = false;
  for (const path of sortPaths(Object.keys(draft))) {
    const hash = hashOf(draft[path] ?? '');
    const cached = await store.readOptional(joinPath(SUMMARIES_DIR, `${hash}.md`));
    if (cached !== null) {
      out[path] = cached;
      if (latest[path] !== hash) {
        latest[path] = hash;
        moved = true;
      }
      continue;
    }
    const earlier = opts.reuseEdited && latest[path] ? await store.readOptional(joinPath(SUMMARIES_DIR, `${latest[path]}.md`)) : null;
    if (earlier !== null) out[path] = `${EDITED_NOTE}\n\n${earlier.trim()}`;
    else todo.push(path);
  }
  for (let i = 0; i < todo.length; i += AT_ONCE) {
    await Promise.all(
      todo.slice(i, i + AT_ONCE).map(async (path) => {
        const text = draft[path] ?? '';
        const result = await runAgent({ store, agent: 'continuity', purpose: 'chapter-summary', traceId: run.traceId, runPath: run.runPath, schema: SummaryOut, brief: `${BRIEF}\n\n## ${path}\n\n${text}` });
        out[path] = result.output.summary.trim();
        await store.writeAssistant(joinPath(SUMMARIES_DIR, `${hashOf(text)}.md`), `${out[path]}\n`);
        latest[path] = hashOf(text);
        moved = true;
      }),
    );
  }
  if (moved) await store.writeAssistant(LATEST, `${JSON.stringify(latest, null, 2)}\n`);
  return out;
}

/** The summaries already written for these texts, for an estimate: it asks no model. */
export async function summariesWritten(store: ProjectStore, draft: FileMap): Promise<FileMap> {
  const out: FileMap = {};
  for (const [path, text] of Object.entries(draft)) {
    const cached = await store.readOptional(joinPath(SUMMARIES_DIR, `${hashOf(text)}.md`));
    if (cached !== null) out[path] = cached;
  }
  return out;
}

/** The draft as an index: every chapter, its length and its summary. It goes in the material. */
export function renderDraftIndex(title: string, draft: FileMap, summaries: FileMap): string {
  const names = sortPaths(Object.keys(draft));
  if (!names.length) return `## ${title}\n\n(none yet)`;
  return [
    `## ${title}`,
    'Each chapter is summarized here. You can ask to read any of them in full before you work.',
    ...names.map((n) => `### ${n} (${(draft[n] ?? '').length.toLocaleString('en-US')} characters)\n\n${summaries[n] ?? '(no summary)'}`),
  ].join('\n\n');
}
