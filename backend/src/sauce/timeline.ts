import { wordsOf, type Finding } from '@skai/shared';
import { scanFacts, type Provenance } from './provenance';

/**
 * A timeline event in sauce (see agents/conventions.ts):
 *   - 2047-05-03 14:00 CET · Paris, Café de Flore · Jane, Michael — What happens. {tags}
 */
export interface TimelineEvent {
  file: string;
  line: number;
  /** Sortable key, "YYYY-MM-DD HH:MM" with missing parts as zeros. */
  when: string;
  /** True when the event gives a time of day, so clashes can be checked. */
  precise: boolean;
  rawTime: string;
  place: string;
  participants: string[];
  text: string;
  provenance: Provenance | null;
}

const TIME = /^(\d{1,4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:[ T](\d{1,2}):(\d{2}))?/;

export function timeKey(raw: string): { when: string; precise: boolean } | null {
  const m = TIME.exec(raw.trim());
  if (!m?.[1]) return null;
  const pad = (v: string | undefined, n: number) => (v ?? '0').padStart(n, '0');
  return {
    when: `${pad(m[1], 4)}-${pad(m[2], 2)}-${pad(m[3], 2)} ${pad(m[4], 2)}:${pad(m[5], 2)}`,
    precise: m[4] !== undefined,
  };
}

/**
 * Two names are the same person when they are equal, or when one is the other's leading words
 * ("Jane" and "Jane Doe"). Until 2026-12-06 any two names with the same first word matched, so
 * "Jane Doe" and "Jane Smith" were one person and a viewpoint snapshot could include events the
 * character was not at (review fault 6). A name shared by two characters still matches both.
 */
export function sameName(a: string, b: string): boolean {
  const words = (s: string) => wordsOf(s.toLocaleLowerCase());
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length);
  if (!short?.length || !long) return false;
  return short.every((w, i) => w === long[i]);
}

export function parseEvents(sauce: Record<string, string>): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  for (const [file, content] of Object.entries(sauce)) {
    for (const fact of scanFacts(file, content)) {
      const body = fact.text.replace(/\{[^{}]*\}\s*$/, '').trim();
      const dash = body.indexOf(' — ');
      if (dash < 0) continue;
      const head = body.slice(0, dash).split(' · ');
      if (head.length !== 3) continue;
      const [rawTime = '', place = '', who = ''] = head.map((h) => h.trim());
      const key = timeKey(rawTime);
      if (!key) continue;
      events.push({
        file,
        line: fact.line,
        when: key.when,
        precise: key.precise,
        rawTime,
        place,
        participants: who.split(',').map((p) => p.trim()).filter(Boolean),
        text: body.slice(dash + 3).trim(),
        provenance: fact.provenance,
      });
    }
  }
  return events.sort((a, b) => a.when.localeCompare(b.when));
}

/** Errors braided time makes checkable without a model call (spec §6.2). */
export function timelineFindings(sauce: Record<string, string>): Finding[] {
  const findings: Finding[] = [];
  const events = parseEvents(sauce).filter((e) => e.precise);
  for (let i = 0; i < events.length; i++) {
    for (let j = i + 1; j < events.length && events[j]?.when === events[i]?.when; j++) {
      const a = events[i];
      const b = events[j];
      if (!a || !b || a.place.toLowerCase() === b.place.toLowerCase()) continue;
      for (const who of a.participants) {
        if (b.participants.some((p) => sameName(p, who))) {
          findings.push({
            agent: 'timeline',
            severity: 'issue',
            text: `${who} is in two places at ${a.rawTime}: ${a.place} (sauce/${a.file} line ${a.line}) and ${b.place} (sauce/${b.file} line ${b.line}).`,
            resolved: false,
            escalated: false,
          });
        }
      }
    }
  }
  return findings;
}
