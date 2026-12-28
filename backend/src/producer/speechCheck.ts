import { diffArrays } from 'diff';
import { wordsOf } from '@skai/shared';

/** Words that seem not to have been said as written. */
export interface Misreading {
  before: string;
  wrote: string;
  after: string;
  heard: string;
}

interface Region extends Misreading {
  heardFrom: number;
  heardTo: number;
}

const CONTEXT_WORDS = 5;
/** Number words are often written back as digits, so a short stretch against digits proves nothing. */
const NUMBER_WORDS = 8;

const letters = (word: string) => word.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** How many single-letter changes turn one string into the other. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] ?? 0;
}

/**
 * Whether a stretch was really said differently. Transcribing makes its own small mistakes (a name
 * in two words, "waits" for "weights"), so what sounds alike passes: only missing, added or clearly
 * different words count. A slip of one letter ("ran" read as "rang") can't be told from those.
 */
function differs(wrote: string[], heard: string[]): boolean {
  const [a, b] = [wrote.map(letters).join(''), heard.map(letters).join('')];
  if (/\p{N}/u.test(a) !== /\p{N}/u.test(b) && a && b && Math.max(wrote.length, heard.length) <= NUMBER_WORDS) return false;
  const d = distance(a, b);
  return d >= 2 && (d >= 6 || d / Math.max(a.length, b.length) >= 0.5);
}

function regions(text: string, heardText: string): Region[] {
  const [wrote, heard] = [wordsOf(text), wordsOf(heardText)];
  const out: Region[] = [];
  let [w, h, i] = [0, 0, 0];
  const parts = diffArrays(wrote.map(letters), heard.map(letters));
  while (i < parts.length) {
    const [w0, h0] = [w, h];
    // A replacement comes as a removal and an addition, in either order: one stretch.
    while (parts[i]?.added || parts[i]?.removed) {
      if (parts[i]?.added) h += parts[i]?.value.length ?? 0;
      else w += parts[i]?.value.length ?? 0;
      i += 1;
    }
    if (w > w0 || h > h0) {
      const [a, b] = [wrote.slice(w0, w), heard.slice(h0, h)];
      if (differs(a, b)) {
        out.push({
          before: wrote.slice(Math.max(0, w0 - CONTEXT_WORDS), w0).join(' '),
          wrote: a.join(' '),
          after: wrote.slice(w, w + CONTEXT_WORDS).join(' '),
          heard: b.join(' '),
          heardFrom: h0,
          heardTo: h,
        });
      }
    } else {
      const same = parts[i]?.value.length ?? 0;
      w += same;
      h += same;
      i += 1;
    }
  }
  return out;
}

/**
 * Where what was heard differs from the text. The transcriber may write a respelled name either way,
 * so a place counts only when it differs both from the text as written and as it was sent to the voice.
 */
export function misreadings(asWritten: string, asSaid: string, heard: string): Misreading[] {
  const found = regions(asWritten, heard);
  const said = asSaid === asWritten ? found : regions(asSaid, heard);
  return found
    .filter((r) => said.some((s) => s.heardFrom <= r.heardTo && s.heardTo >= r.heardFrom))
    .map(({ before, wrote, after, heard: h }) => ({ before, wrote, after, heard: h }));
}
