import { createHash } from 'node:crypto';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { ProjectStore } from './projectStore';
import { KEEP_EXACT_DIR } from './folders';

/**
 * Text the author asked to keep exactly as written: a turn of phrase or a whole
 * chapter. Nothing else the author writes is protected (spec Appendix A.3); this is
 * the author's explicit exception. No agent may alter a kept item; when a change
 * would need to, the run asks the author instead. The Producer decides what goes in,
 * by rule, from what the author says; checkers judge whether the draft honors it.
 * Nothing here inspects the text itself, so it works in any language.
 */
export interface KeptItem {
  id: string;
  path: string;
  text: string;
  /** Where the author wants it, in their words; empty when they did not say. */
  where: string;
  added: string;
  /** The author's message that asked for it. */
  authorRef: string;
}

/** Released items move here; the history of what was protected is kept. */
const RELEASED_DIR = `${KEEP_EXACT_DIR}/released`;

function parse(path: string, raw: string): KeptItem {
  const m = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/.exec(raw);
  const front = (m?.[1] ? (parseYaml(m[1]) as Record<string, unknown>) : {}) ?? {};
  const str = (k: string) => (typeof front[k] === 'string' ? (front[k] as string) : '');
  return {
    id: path.split('/').pop()?.replace(/\.md$/, '') ?? path,
    path,
    text: (m ? (m[2] ?? '') : raw).replace(/\n$/, ''),
    where: str('where'),
    added: str('added'),
    authorRef: str('authorRef'),
  };
}

export async function listKept(store: ProjectStore): Promise<KeptItem[]> {
  if (!(await store.exists(KEEP_EXACT_DIR))) return [];
  const files = (await store.listFiles(KEEP_EXACT_DIR)).filter((p) => p.endsWith('.md') && !p.startsWith(`${RELEASED_DIR}/`));
  const items = await Promise.all(files.map(async (p) => parse(p, await store.read(p))));
  return items.sort((a, b) => a.added.localeCompare(b.added));
}

export async function addKept(store: ProjectStore, text: string, where: string, authorRef: string): Promise<KeptItem> {
  const body = text.replace(/\r\n/g, '\n').trim();
  // A neutral id: the text may be in any language, so it is not derived from the words.
  const id = `kept-${createHash('sha256').update(body).digest('hex').slice(0, 8)}`;
  const path = `${KEEP_EXACT_DIR}/${id}.md`;
  const added = new Date().toISOString();
  await store.writeAssistant(path, `---\n${stringifyYaml({ where, added, authorRef }).trimEnd()}\n---\n\n${body}\n`);
  return { id, path, text: body, where, added, authorRef };
}

/** The author lets an item change again. It moves to released/, so the record stays. */
export async function releaseKept(store: ProjectStore, id: string): Promise<boolean> {
  const item = (await listKept(store)).find((k) => k.id === id);
  if (!item) return false;
  await store.writeAssistant(`${RELEASED_DIR}/${item.id}.md`, await store.read(item.path));
  await store.removeAssistant(item.path);
  return true;
}

/** The section every writer and planner sees. */
export function renderKept(items: KeptItem[]): string {
  if (!items.length) return '';
  return [
    '## Keep exactly as written',
    'The author asked for each of these to be used word for word. Never alter, trim or paraphrase one. Wherever one appears, it appears exactly. If the intents would require changing one, leave it unchanged and say so in keptConflicts; the author decides.',
    ...items.map((k) => `### [${k.id}]${k.where ? ` (where: ${k.where})` : ''}\n\n${k.text}`),
  ].join('\n\n');
}
