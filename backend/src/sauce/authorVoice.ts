import { z } from 'zod';
import type { Intent } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { AUTHOR_DIR, CHANGESET_ARCHIVE_DIR, PREVIOUS_VOICE } from '../projects/folders';
import { listKept } from '../projects/keepExact';

/** How much of the author's own writing the Voice agent sees. */
const CORPUS_CHARS = 40_000;

/** Uploads are wholly the author's. Canvas edits contribute only the words typed, via intent verbatim. */
const AUTHOR_PROSE_DIRS = [`${AUTHOR_DIR}/uploads`];

export interface AuthorCorpus {
  texts: string[];
  /** The author/ files the texts came from. */
  refs: string[];
}

/**
 * The author's own writing: uploads, and verbatim text (including words typed
 * in canvas edits) from every change-set. This is the Voice benchmark; the draft never is (spec §9).
 */
export async function loadAuthorCorpus(store: ProjectStore, pendingIntents: Intent[], maxChars = CORPUS_CHARS): Promise<AuthorCorpus> {
  const pieces: { at: string; text: string; ref: string }[] = [];
  for (const dir of AUTHOR_PROSE_DIRS) {
    for (const path of await store.listFiles(dir)) {
      pieces.push({ at: path.split('/').pop() ?? '', text: await store.read(path), ref: path });
    }
  }
  // Kept-exact text is the author's own writing too.
  for (const k of await listKept(store)) pieces.push({ at: k.added, text: k.text, ref: k.authorRef });
  const intents: Intent[] = [...pendingIntents];
  for (const path of await store.listFiles(CHANGESET_ARCHIVE_DIR)) {
    const raw: unknown = JSON.parse(await store.read(path));
    if (typeof raw === 'object' && raw !== null && 'intents' in raw && Array.isArray(raw.intents)) {
      intents.push(...(raw.intents as Intent[]));
    }
  }
  for (const i of intents) for (const v of i.verbatim) pieces.push({ at: i.createdAt, text: v, ref: i.authorRef });

  // A sequel starts with their writing from the previous book, used after anything newer.
  const earlier = await store.readOptional(PREVIOUS_VOICE);
  if (earlier !== null) for (const text of z.array(z.string()).parse(JSON.parse(earlier))) pieces.push({ at: '', text, ref: PREVIOUS_VOICE });

  // Most recent first, within the budget.
  pieces.sort((a, b) => b.at.localeCompare(a.at));
  const texts: string[] = [];
  const refs = new Set<string>();
  let used = 0;
  for (const p of pieces) {
    const text = p.text.trim();
    if (!text || used + text.length > maxChars) continue;
    texts.push(text);
    refs.add(p.ref);
    used += text.length;
  }
  return { texts, refs: [...refs].sort() };
}
