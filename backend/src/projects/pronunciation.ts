import { z } from 'zod';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import type { PronunciationHint } from '../providers/tts';
import type { ProjectStore } from './projectStore';
import { PRONUNCIATION_FILE } from './folders';

/**
 * How read-aloud should say the book's names and words. The Producer keeps this list
 * from what the author says in chat; the author may also edit the file. It feeds every
 * read-aloud call, never the writing agents. Nothing here looks inside the book's text:
 * the speech service applies the notes, so it works in any language.
 */
const HintSchema = z.object({
  note: z.string(),
  term: z.string().default(''),
  sayAs: z.string().default(''),
});
const FileSchema = z.object({ pronunciation: z.array(HintSchema).default([]) });

const HEADER = `# How read-aloud says this book's names and words. The Producer keeps this list from
# what you tell it in chat; you can also edit it here. Each entry has a note (the rule,
# in your words), and, for one name or word, the term as written and how it is said.
`;

export class PronunciationFileError extends Error {}

export async function readPronunciation(store: ProjectStore): Promise<PronunciationHint[]> {
  const raw = await store.readOptional(PRONUNCIATION_FILE);
  if (!raw?.trim()) return [];
  const parsed = FileSchema.safeParse(parseYaml(raw) ?? {});
  if (!parsed.success) throw new PronunciationFileError(`${PRONUNCIATION_FILE} can't be read: ${parsed.error.issues[0]?.message ?? 'bad format'}. Fix it on the canvas or ask the Producer to rewrite it.`);
  return parsed.data.pronunciation.map((h) => ({ note: h.note.trim(), term: h.term.trim(), sayAs: h.sayAs.trim() })).filter((h) => h.note || (h.term && h.sayAs));
}

export async function writePronunciation(store: ProjectStore, hints: PronunciationHint[]): Promise<void> {
  await store.writeAssistant(PRONUNCIATION_FILE, `${HEADER}\n${stringifyYaml({ pronunciation: hints })}`);
}

/** The list as the Producer sees it in its brief. */
export function renderPronunciation(hints: PronunciationHint[]): string {
  return hints.map((h) => `- ${h.note}${h.term ? ` [term: ${h.term}; said: ${h.sayAs}]` : ''}`).join('\n') || '(none)';
}
