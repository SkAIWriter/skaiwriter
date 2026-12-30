import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { FACT_GROUPS, type FactGroup, type RuleEffect, type SequelQuestion } from '@skai/shared';
import { withLock } from '../concurrency';
import { sortPaths, type FileMap } from '../projects/content';
import { SEQUEL_DIR } from '../projects/folders';
import type { ProjectStore } from '../projects/projectStore';
import { parseProvenance, withoutTags } from '../sauce/provenance';
import { joinPath, normalizePath } from '../storage/types';

/*
 * What a sequel's setup knows (spec §10.13): the old facts as they were judged, the questions, and
 * the steps taken since, in order. What is in and what is out is always worked out from the
 * steps (`outcome`), so undoing an instruction is only leaving its step out.
 */

export class SequelError extends Error {}

const FactSchema = z.object({
  id: z.string(),
  section: z.string(),
  text: z.string(),
  was: z.string(),
  domain: z.string(),
  source: z.string(),
  status: z.string(),
  modality: z.string(),
  /** Null until it is judged. */
  group: z.enum(FACT_GROUPS).nullable(),
  chapter: z.string(),
  quote: z.string(),
  why: z.string(),
});
export type Fact = z.infer<typeof FactSchema>;

/** A heading of a sauce file; the facts under it, up to the next heading, belong to it. */
const SectionSchema = z.object({ id: z.string(), file: z.string(), level: z.number(), title: z.string() });
export type Section = z.infer<typeof SectionSchema>;

const QuestionSchema = z.object({
  id: z.string(),
  text: z.string(),
  about: z.array(z.string()),
  factIds: z.array(z.string()),
  /** Each choice, and the facts it lets in; the question's other facts stay out. */
  options: z.array(z.object({ label: z.string(), keep: z.array(z.string()) })),
  /** What a kept fact counts as once it is settled: the book's own words, or background. Null keeps what it was. */
  settledAs: z.enum(['book', 'background']).nullable(),
});
export type Question = z.infer<typeof QuestionSchema>;

const AnswerSchema = z.object({ id: z.string(), option: z.number().nullable(), words: z.string() });

export const EffectSchema = z.object({
  understood: z.string(),
  leaveOut: z.array(z.string()),
  bringIn: z.array(z.string()),
  rewrite: z.array(z.object({ id: z.string(), text: z.string() })),
  add: z.array(FactSchema),
  addSections: z.array(SectionSchema),
  answers: z.array(AnswerSchema),
  reword: z.array(z.object({ id: z.string(), text: z.string() })),
  ask: z.array(QuestionSchema),
});
export type Effect = z.infer<typeof EffectSchema>;

const StepSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('rule'), id: z.string(), text: z.string(), effect: EffectSchema }),
  z.object({ kind: z.literal('answer'), answer: AnswerSchema }),
  z.object({ kind: z.literal('reopen'), id: z.string() }),
  z.object({ kind: z.literal('switch'), id: z.string(), included: z.boolean() }),
]);

const SetupSchema = z.object({
  of: z.string(),
  stage: z.enum(['ready', 'review', 'ending']),
  sections: z.array(SectionSchema),
  facts: z.array(FactSchema),
  questions: z.array(QuestionSchema),
  /** Instructions given before the check, until the check works out what each does. */
  early: z.array(z.object({ id: z.string(), text: z.string() })),
  steps: z.array(StepSchema),
  proposal: z.object({ id: z.string(), text: z.string(), effect: EffectSchema }).nullable(),
  ending: z.string(),
  opening: z.string(),
  problem: z.string().nullable(),
});
export type Setup = z.infer<typeof SetupSchema>;

const STATE = joinPath(SEQUEL_DIR, 'state.json');

export async function readSetup(store: ProjectStore): Promise<Setup> {
  const raw = await store.readOptional(STATE);
  if (raw === null) throw new SequelError('This project has no sequel to set up.');
  return SetupSchema.parse(JSON.parse(raw));
}

/** Change the setup; changes run one at a time. */
export function updateSetup(store: ProjectStore, change: (s: Setup) => void): Promise<Setup> {
  return withLock(`sequel:${store.projectId}`, async () => {
    const s = await readSetup(store);
    change(s);
    await store.writeAssistant(STATE, JSON.stringify(s));
    return s;
  });
}

export const newId = () => randomUUID().slice(0, 8);

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^\s*[-*]\s+/;

/** Old sauce as sections and facts. A line that is not a bullet still counts, so nothing is lost without a word. */
export function splitSauce(files: FileMap): { sections: Section[]; facts: Fact[] } {
  const sections: Section[] = [];
  const facts: Fact[] = [];
  for (const file of sortPaths(Object.keys(files))) {
    const open = (level: number, title: string) => {
      const section = { id: `s${sections.length + 1}`, file, level, title };
      sections.push(section);
      return section;
    };
    let section: Section | null = null;
    for (const raw of (files[file] ?? '').split('\n')) {
      if (!raw.trim()) continue;
      const heading = HEADING.exec(raw);
      if (heading) {
        section = open(heading[1]?.length ?? 1, heading[2] ?? '');
        continue;
      }
      section ??= open(1, file.replace(/^.*\//, '').replace(/\.\w+$/, ''));
      const line = raw.replace(BULLET, '').trim();
      const text = withoutTags(line);
      const tags = parseProvenance(/\{([^{}]*)\}\s*$/.exec(line)?.[1] ?? '');
      const p = typeof tags === 'string' ? { domain: 'story', source: 'ai', status: 'planned', modality: 'fact' } : tags;
      if (text) facts.push({ id: `f${facts.length + 1}`, section: section.id, text, was: '', ...p, group: null, chapter: '', quote: '', why: '' });
    }
  }
  return { sections, facts };
}

export async function newSetup(store: ProjectStore, of: string, sauce: FileMap): Promise<void> {
  const setup: Setup = { of, stage: 'ready', ...splitSauce(sauce), questions: [], early: [], steps: [], proposal: null, ending: '', opening: '', problem: null };
  await store.writeAssistant(STATE, JSON.stringify(setup));
}

export interface FactNow extends Fact {
  group: FactGroup;
  included: boolean;
}

export interface Outcome {
  facts: Map<string, FactNow>;
  sections: Section[];
  questions: { question: Question; view: SequelQuestion }[];
}

const IN: ReadonlySet<FactGroup> = new Set<FactGroup>(['book', 'background', 'guidance']);

/** Everything as it stands: the judgements, then each step in order. `extra` tries an instruction out without applying it. */
export function outcome(s: Setup, extra?: { id: string; text: string; effect: Effect }): Outcome {
  const facts = new Map<string, FactNow>(s.facts.map((f) => [f.id, { ...f, group: f.group ?? 'unclear', included: f.group !== null && IN.has(f.group) }]));
  const sections = [...s.sections];
  const questions = new Map(s.questions.map((q) => [q.id, { ...q }]));
  const answered = new Map<string, { text: string; byRule: boolean }>();
  const include = (id: string, on: boolean) => {
    const f = facts.get(id);
    // The book is the authority: what it contradicts can't be let in, only said another way.
    if (f && !(on && f.group === 'contradicted')) f.included = on;
  };
  const answer = (a: z.infer<typeof AnswerSchema>, byRule: boolean) => {
    const q = questions.get(a.id);
    if (!q) return;
    const option = a.option === null ? undefined : q.options[a.option];
    const words = a.words.trim();
    if (!option && !words) return;
    for (const id of q.factIds) {
      const kept = option?.keep.includes(id) ?? false;
      const f = facts.get(id);
      if (f && kept && q.settledAs) f.group = q.settledAs;
      include(id, kept);
    }
    const said = `${q.id}-said`;
    facts.delete(said);
    if (!option) {
      const like = facts.get(q.factIds[0] ?? '');
      facts.set(said, { id: said, section: like?.section ?? s.sections[0]?.id ?? '', text: words, was: like?.text ?? '', domain: like?.domain ?? 'story', source: 'author', status: 'background', modality: like?.modality ?? 'fact', group: 'background', included: true, chapter: '', quote: '', why: 'You said so.' });
    }
    answered.set(q.id, { text: option?.label ?? words, byRule });
  };
  const steps = extra ? [...s.steps, { kind: 'rule' as const, ...extra }] : s.steps;
  for (const step of steps) {
    if (step.kind === 'switch') include(step.id, step.included);
    else if (step.kind === 'answer') answer(step.answer, false);
    else if (step.kind === 'reopen') {
      answered.delete(step.id);
      facts.delete(`${step.id}-said`);
      const q = questions.get(step.id);
      for (const id of q?.factIds ?? []) {
        const f = facts.get(id);
        if (f && q?.settledAs) f.group = 'unclear';
        include(id, false);
      }
    } else {
      const e = step.effect;
      sections.push(...e.addSections);
      for (const f of e.add) facts.set(f.id, { ...f, group: f.group ?? 'background', included: true });
      for (const r of e.rewrite) {
        const f = facts.get(r.id);
        // In the author's terms now, so the book no longer proves it: true for the sequel, and open to change.
        if (f && r.text.trim()) facts.set(f.id, { ...f, was: f.was || f.text, text: r.text.trim(), group: 'background', source: 'author', quote: '', why: `Your instruction: ${step.text}`, included: true });
      }
      for (const id of e.bringIn) include(id, true);
      for (const id of e.leaveOut) {
        include(id, false);
        const f = facts.get(id);
        if (f) f.why = `Your instruction: ${step.text}`;
      }
      for (const q of e.ask) questions.set(q.id, { ...q });
      for (const r of e.reword) {
        const q = questions.get(r.id);
        if (q && r.text.trim()) q.text = r.text.trim();
      }
      for (const a of e.answers) answer(a, true);
      // A question about nothing but what the instruction left out has nothing left to ask.
      const out = new Set(e.leaveOut);
      for (const q of questions.values()) if (!answered.has(q.id) && q.factIds.length && q.factIds.every((id) => out.has(id))) answered.set(q.id, { text: 'Left out', byRule: true });
    }
  }
  return {
    facts,
    sections,
    questions: [...questions.values()].map((question) => {
      const a = answered.get(question.id);
      return { question, view: { id: question.id, text: question.text, options: question.options.map((o) => o.label), about: question.about, answer: a?.text ?? null, byRule: a?.byRule ?? false } };
    }),
  };
}

/** What an instruction changes, against the setup as it stands without it. */
export function effectOf(s: Setup, rule: { id: string; text: string; effect: Effect }): { effect: RuleEffect; examples: { leavesOut: string[]; bringsIn: string[]; rewords: string[]; adds: string[] } } {
  const before = outcome(s);
  const after = outcome(s, rule);
  const out = { leavesOut: [] as string[], bringsIn: [] as string[], rewords: [] as string[], adds: [] as string[] };
  for (const f of after.facts.values()) {
    const was = before.facts.get(f.id);
    if (!was) out.adds.push(f.text);
    else if (was.text !== f.text) out.rewords.push(`${was.text} → ${f.text}`);
    else if (was.included && !f.included) out.leavesOut.push(f.text);
    else if (!was.included && f.included) out.bringsIn.push(f.text);
  }
  const open = (o: Outcome) => o.questions.filter((q) => q.view.answer === null).map((q) => q.question.id);
  const still = new Set(open(after));
  return {
    effect: { leavesOut: out.leavesOut.length, bringsIn: out.bringsIn.length, rewords: out.rewords.length, adds: out.adds.length, answers: open(before).filter((id) => !still.has(id)).length, stillOpen: still.size },
    examples: out,
  };
}

/** A usable sauce file name for one an agent gave. */
export function sauceFile(name: string): string {
  const clean = name.replace(/^(assistant\/)?sauce\//, '').trim();
  return /^[^.][^]*\.md$/.test(clean) && !clean.split('/').includes('..') ? normalizePath(clean) : 'notes.md';
}

/** The section of that file and title, made in `sections` when there is none. */
export function sectionFor(sections: Section[], file: string, title: string): Section {
  const f = sauceFile(file);
  const t = title.replace(/^#+\s*/, '').trim();
  const found = sections.find((x) => x.file === f && x.title === t) ?? (t ? undefined : sections.find((x) => x.file === f));
  if (found) return found;
  const made = { id: `s-${newId()}`, file: f, level: t && sections.some((x) => x.file === f) ? 2 : 1, title: t || f.replace(/^.*\//, '').replace(/\.md$/, '') };
  sections.push(made);
  return made;
}

/** The sequel's sauce: what is in, under the old headings, with the tags that say where each fact stands. */
export function newSauce(o: Outcome): FileMap {
  const out: FileMap = {};
  const lines = (id: string) =>
    [...o.facts.values()]
      .filter((f) => f.section === id && f.included)
      .map((f) => `- ${f.text} {${f.domain} · ${f.source} · ${f.group === 'book' ? 'previous' : 'background'} · ${f.modality}}`);
  for (const file of sortPaths([...new Set(o.sections.map((x) => x.file))])) {
    const own = o.sections.filter((x) => x.file === file).map((x) => ({ ...x, lines: lines(x.id) }));
    const parts = own.flatMap((x, i) => {
      // A heading stays when it, or a heading under it, has a fact.
      const end = own.findIndex((y, j) => j > i && y.level <= x.level);
      if (!own.slice(i, end < 0 ? undefined : end).some((y) => y.lines.length)) return [];
      return [`${'#'.repeat(x.level)} ${x.title}`, ...(x.lines.length ? [x.lines.join('\n')] : [])];
    });
    if (parts.length) out[file] = `${parts.join('\n\n')}\n`;
  }
  return out;
}
