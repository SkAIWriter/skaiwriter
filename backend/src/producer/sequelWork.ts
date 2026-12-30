import { z } from 'zod';
import { runAgent } from '../agents/runner';
import { chapterSummaries } from '../changesets/summaries';
import { previousBookInFull, previousChapters, previousPapers } from '../changesets/previousBook';
import { mapLimit, withLock } from '../concurrency';
import { sortPaths, type FileMap } from '../projects/content';
import { RUNS_DIR, SEQUEL_DIR } from '../projects/folders';
import { currentJob } from '../projects/jobs';
import type { ProjectStore } from '../projects/projectStore';
import { plainWords } from '../projects/search';
import { joinPath } from '../storage/types';
import { newTraceId } from '../trace/tracer';
import { newId, outcome, readSetup, sectionFor, updateSetup, type Effect, type Fact, type Outcome, type Question, type Section, type Setup } from './sequelState';

/*
 * The agents' work in a sequel's setup (spec §10.13). The previous book's text is the only
 * authority, so it is the shared material of every judging call, and every quotation is looked
 * up in it. Each finished call is kept, so work that stops goes on where it was.
 */

export const FACTS_PER_CALL = 40;
export const PROOFS_PER_CALL = 40;
export const RULE_FACTS_PER_CALL = 250;
const AT_ONCE = 6;

const CALLS = joinPath(SEQUEL_DIR, 'calls.json');
const CallsSchema = z.record(z.string(), z.unknown());

interface Run {
  store: ProjectStore;
  traceId: string;
  runPath: string;
  /** A call answered once is not asked again. */
  memo: <S extends z.ZodType>(key: string, schema: S, ask: () => Promise<z.infer<S>>) => Promise<z.infer<S>>;
}

async function openRun(store: ProjectStore): Promise<Run> {
  const raw = await store.readOptional(CALLS);
  const calls = raw === null ? {} : CallsSchema.parse(JSON.parse(raw));
  return {
    store,
    traceId: newTraceId(),
    runPath: joinPath(RUNS_DIR, `${new Date().toISOString().replace(/[:.]/g, '-')}-sequel`),
    memo: async (key, schema, ask) => {
      const saved = schema.safeParse(calls[key]);
      if (key in calls && saved.success) return saved.data;
      const out = await ask();
      await withLock(`sequel-calls:${store.projectId}`, async () => {
        calls[key] = out;
        if (!currentJob()?.signal.aborted) await store.writeAssistant(CALLS, JSON.stringify(calls));
      });
      return out;
    },
  };
}

/** The first alone, then the rest side by side: the first writes the prompt cache the others read. */
async function firstThenRest<T, R>(items: T[], fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  if (!items.length) return [];
  const first = await fn(items[0] as T, 0);
  return [first, ...(await mapLimit(items.slice(1), AT_ONCE, (x, i) => fn(x, i + 1)))];
}

function chunks<T>(items: T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}

/** Finds a quotation in the book. The chapters are prepared once: thousands of quotations are looked up. */
class Quotations {
  private readonly plain: Map<string, string>;
  constructor(readonly chapters: FileMap) {
    this.plain = new Map(Object.entries(chapters).map(([name, text]) => [name, plainWords(text)]));
  }
  has(chapter: string, quote: string): boolean {
    const words = plainWords(quote);
    return words !== '' && (this.plain.get(chapter)?.includes(words) ?? false);
  }
  /** The chapter with these words: the one named, or else whichever has them. Null when none does. */
  find(named: string, quote: string): string | null {
    const names = [...this.plain.keys()];
    const likely = names.filter((n) => n === named || n.endsWith(`/${named}`));
    return [...likely, ...names].find((n) => this.has(n, quote)) ?? null;
  }
}

const rulesBlock = (rules: string[]) => (rules.length ? `## The author's instructions for the sequel\n\n${rules.map((r) => `- ${r}`).join('\n')}` : '');

/* ---------------- 1. Judge every old fact ---------------- */

const VERDICTS = ['says', 'contradicts', 'silent', 'how-to-write', 'plan', 'unsure'] as const;
const JudgeOut = z.object({
  verdicts: z.array(
    z.object({
      id: z.string(),
      verdict: z.enum(VERDICTS),
      text: z.string().describe('For "contradicts", what the book says instead. Otherwise the fact reworded only if it must be: to stand on its own, to say who claims it, or to take out chapter numbers and file names. Empty when the wording is fine.'),
      rest: z.string().describe('With "says" and "contradicts": the part of the fact the text neither shows nor contradicts, as a fact of its own. Empty when there is none.'),
      quote: z.string().describe('For "says" and "contradicts": the shortest passage that shows it, copied exactly from one chapter. Otherwise empty.'),
      chapter: z.string().describe('The file name of the chapter the quote is from; empty without a quote'),
      why: z.string().describe('For "contradicts" and "unsure": why, in one plain sentence to the author. Otherwise empty.'),
    }),
  ),
  headings: z.array(z.object({ id: z.string(), title: z.string() })).describe('Headings that must change because they number chapters wrongly or describe a plan. Usually empty.'),
});

const JUDGE_BRIEF = [
  '# Task: judge old sauce facts against the finished book',
  "A sequel is being set up. The previous book, in the material, is finished, and its text is the only authority. The facts below come from the notes kept while it was written: some are out of date, some were plans, some were cut. Judge each one against the text, not against the other facts. Give one verdict for every id.",
  [
    '- says: the text states it or plainly shows it. Quote the passage.',
    '- contradicts: the text says otherwise. Quote the passage, and give in text what the book says.',
    '- silent: the text neither states nor contradicts it, and it is a standing fact about a person, place, thing, rule or the real world that still fits.',
    '- how-to-write: about style, format, voice or audience rather than the story, and not tied to one chapter of the finished book.',
    '- plan: an event, scene, chapter plan or idea meant for the finished book that is not in it, or a note about writing one of its chapters.',
    '- unsure: the words in the text can fairly be read two ways, and it matters which. The author will decide each one of these, so use it seldom: when the text simply does not mention something, that is silent or plan.',
  ].join('\n'),
  'Be strict. "says" needs words in the text, not an inference the reader might make. When only a character says or believes it, the fact is that they say it: word it so. When part of a fact is wrong, it is "contradicts", with the right version in text. When the text shows only part of a fact and is silent on the rest, it is "says": put only the part it shows in text, and the other part in rest. Never call that unsure.',
  'Leave chapter numbers and file names out of the facts: the file names and the numbers in the headings may not agree, and the sequel has chapters of its own.',
].join('\n\n');

type Judged = z.infer<typeof JudgeOut>;

async function judge(run: Run, s: Setup, book: string, quotes: Quotations, rules: string[]): Promise<{ facts: Fact[]; sections: Section[] }> {
  const batches = chunks(s.facts, FACTS_PER_CALL);
  const titles = new Map(s.sections.map((x) => [x.id, x]));
  let done = 0;
  const ask = (facts: Fact[], more: string) =>
    runAgent({
      store: run.store,
      agent: 'continuity',
      purpose: 'sequel-judge',
      traceId: run.traceId,
      runPath: run.runPath,
      schema: JudgeOut,
      context: book,
      brief: [JUDGE_BRIEF, rulesBlock(rules), `## The facts\n\n${renderFacts(facts, titles)}`, more].filter(Boolean).join('\n\n'),
    }).then((r) => r.output);
  const results = await firstThenRest(batches, async (batch, i) => {
    const out = await run.memo(`judge:${i}`, JudgeOut, async (): Promise<Judged> => {
      const first = await ask(batch, '');
      // A verdict without its words in the book, or no verdict, is asked for once more.
      const bad = batch.filter((f) => problemWith(first, f.id, quotes));
      if (!bad.length) return first;
      const again = await ask(bad, 'You judged these before, but gave no verdict, or a quotation that is not in the book word for word. Judge them again. Copy each quotation exactly, from one place, without leaving words out.');
      const redone = new Set(again.verdicts.map((v) => v.id));
      return { verdicts: [...first.verdicts.filter((v) => !redone.has(v.id)), ...again.verdicts], headings: first.headings };
    });
    currentJob()?.progress(++done, batches.length);
    return out;
  });
  const verdicts = new Map(results.flatMap((r) => r.verdicts).map((v) => [v.id, v]));
  const headings = new Map(results.flatMap((r) => r.headings).map((h) => [h.id, h.title.replace(/^#+\s*/, '').trim()]));
  const all: Judged = { verdicts: [...verdicts.values()], headings: [] };
  const facts = s.facts.map((f): Fact => {
    const v = verdicts.get(f.id);
    const problem = problemWith(all, f.id, quotes);
    if (!v || problem) return { ...f, group: 'unclear', why: problem ?? '' };
    const text = v.text.trim();
    const where = v.quote.trim() ? (quotes.find(v.chapter, v.quote) ?? '') : '';
    const worded = { ...f, text: text || f.text, was: text && text !== f.text ? f.text : '', chapter: where, quote: where ? v.quote.trim() : '', why: v.why.trim() };
    if (v.verdict === 'says') return { ...worded, group: 'book' };
    // What the book says instead goes in as its own fact, below; the old one stays out.
    if (v.verdict === 'contradicts') return { ...f, chapter: where, quote: v.quote.trim(), group: 'contradicted', why: v.why.trim() };
    if (v.verdict === 'how-to-write') return { ...worded, group: 'guidance' };
    if (v.verdict === 'plan') return wasCut(f) ? { ...worded, group: 'cut', why: CUT } : { ...worded, group: 'plan' };
    if (v.verdict === 'unsure') return { ...worded, group: 'unclear' };
    return wasCut(f) ? { ...worded, group: 'cut', why: CUT } : { ...worded, group: 'background' };
  });
  const instead = facts.flatMap((f): Fact[] => {
    const says = f.group === 'contradicted' ? verdicts.get(f.id)?.text.trim() : '';
    return says ? [{ ...f, id: `${f.id}-book`, text: says, was: f.text, group: 'book' }] : [];
  });
  // What the book is silent on in a fact it partly shows stands on its own.
  const rests = s.facts.flatMap((f): Fact[] => {
    const v = verdicts.get(f.id);
    if (!v?.rest.trim() || (v.verdict !== 'says' && v.verdict !== 'contradicts') || problemWith(all, f.id, quotes)) return [];
    return [{ ...f, id: `${f.id}-rest`, text: v.rest.trim(), was: f.text, ...(wasCut(f) ? { group: 'cut', why: CUT } : { group: 'background', why: '' }) }];
  });
  return { facts: [...facts, ...instead, ...rests], sections: s.sections.map((x) => ({ ...x, title: headings.get(x.id) || x.title })) };
}

/** Sauce says a draft stated it. When the finished book does not, the author took it out. */
const wasCut = (f: Fact) => f.status === 'committed' && f.domain !== 'real';
const CUT = 'An earlier draft had it; the book does not.';

function problemWith(out: Judged, id: string, quotes: Quotations): string | null {
  const v = out.verdicts.find((x) => x.id === id);
  if (!v) return 'The agent gave no verdict on this one.';
  if (v.verdict !== 'says' && v.verdict !== 'contradicts') return null;
  if (!v.quote.trim() || !quotes.find(v.chapter, v.quote)) return 'The agent could not quote the book for it.';
  return v.verdict === 'contradicts' && !v.text.trim() ? 'The agent said the book contradicts it, but not what the book says.' : null;
}

/** Facts under their file and heading, as the agents read them. */
function renderFacts(facts: Fact[], sections: Map<string, Section>): string {
  const out: string[] = [];
  let at = '';
  for (const f of facts) {
    const x = sections.get(f.section);
    if (x && x.id !== at) out.push(`\n[${x.id}] ${x.file} › ${x.title}`);
    at = f.section;
    out.push(`- ${f.id}: ${f.text}${f.domain.startsWith('belief:') ? ` (believed by ${f.domain.slice('belief:'.length)})` : f.domain === 'real' ? ' (real world)' : ''}`);
  }
  return out.join('\n').trim();
}

/* ---------------- 2. What sauce never recorded, and where the book disagrees with itself ---------------- */

const ChapterOut = z.object({
  facts: z.array(
    z.object({
      file: z.string().describe('The sauce file it belongs in, one of those listed when it fits'),
      section: z.string().describe('The heading it belongs under, one of those listed when it fits'),
      text: z.string(),
      domain: z.string().describe('story, real, or belief:<character>'),
      modality: z.enum(['fact', 'forecast', 'opinion']),
      quote: z.string().describe('The shortest passage that shows it, copied exactly from this chapter'),
    }),
  ),
  clashes: z.array(
    z.object({
      question: z.string().describe('To the author, in one or two plain sentences: what does not agree, naming the chapters'),
      sides: z.array(z.object({ says: z.string().describe('The fact as this side has it'), chapter: z.string(), quote: z.string().describe('Copied exactly from that chapter') })),
    }),
  ),
});

async function readChapters(run: Run, facts: Fact[], sections: Section[], book: string, quotes: Quotations, rules: string[]): Promise<{ facts: Fact[]; sections: Section[]; questions: Question[] }> {
  const known = facts.filter((f) => f.group === 'book');
  const context = `${book}\n\n## Facts already taken from the book\n\n${renderFacts(known, new Map(sections.map((x) => [x.id, x])))}`;
  const files = `## Sauce files and their headings\n\n${[...new Set(sections.map((x) => x.file))].map((f) => `- ${f}: ${sections.filter((x) => x.file === f).map((x) => x.title).join(' | ')}`).join('\n')}`;
  const names = sortPaths(Object.keys(quotes.chapters));
  let done = 0;
  const results = await firstThenRest(names, async (name) => {
    const out = await run.memo(`chapter:${name}`, ChapterOut, async () =>
      (
        await runAgent({
          store: run.store,
          agent: 'continuity',
          purpose: 'sequel-chapter',
          traceId: run.traceId,
          runPath: run.runPath,
          schema: ChapterOut,
          context,
          brief: [
            `# Task: find what is still missing from ${name}`,
            'A sequel is being set up from the finished book in the material. The facts already taken from it are listed there too. Read this one chapter for two things.',
            '1. facts: what it establishes that a sequel must not get wrong, or could build on, and that the list does not have: people and what they know, want, own, owe or lost; what happened, where, when and to whom; places, objects, numbers, rules of the world; what is left open. Leave out what an earlier chapter already sets out, passing detail that nothing could turn on, and anything you would only infer. What only a character claims is recorded as their claim. Give facts of the story, not descriptions of how the chapter is written, and leave out chapter numbers.',
            '2. clashes: where this chapter disagrees with another chapter of the book. Report a clash only when this chapter is the later of the two, only when both cannot be true and a careful reader would notice. It is not a clash when things changed between the two, when a character lies or is mistaken, or when you only wonder why something happened.',
            files,
            rulesBlock(rules),
          ]
            .filter(Boolean)
            .join('\n\n'),
        })
      ).output,
    );
    currentJob()?.progress(++done, names.length);
    return { name, out };
  });
  const allSections = [...sections];
  const added: Fact[] = [];
  const questions: Question[] = [];
  let n = 0;
  const make = (section: string, text: string, chapter: string, quote: string, domain: string, modality: string, group: Fact['group']): Fact => ({ id: `b${++n}`, section, text: text.trim(), was: '', domain, source: 'author', status: 'committed', modality, group, chapter, quote: quote.trim(), why: '' });
  for (const { name, out } of results) {
    for (const f of out.facts) {
      if (!f.text.trim() || !quotes.has(name, f.quote)) continue;
      added.push(make(sectionFor(allSections, f.file, f.section).id, f.text, name, f.quote, /^(real|story|belief:.+)$/.test(f.domain) ? f.domain : 'story', f.modality, 'book'));
    }
    for (const c of out.clashes) {
      const sides = c.sides.flatMap((x) => {
        const where = quotes.find(x.chapter, x.quote);
        return where && x.says.trim() ? [{ ...x, where }] : [];
      });
      if (sides.length < 2) continue;
      const section = sectionFor(allSections, 'notes.md', '');
      const made = sides.map((x) => make(section.id, x.says, x.where, x.quote, 'story', 'fact', 'unclear'));
      added.push(...made);
      questions.push({
        id: `q-${made[0]?.id ?? newId()}`,
        text: c.question.trim(),
        about: sides.map((x) => `${x.where}: “${x.quote.trim()}”`),
        factIds: made.map((f) => f.id),
        options: [...made.map((f) => ({ label: f.text, keep: [f.id] })), { label: 'Leave it unsettled: the sequel avoids it', keep: [] }],
        settledAs: 'book',
      });
    }
  }
  return { facts: [...facts, ...added], sections: allSections, questions };
}

/* ---------------- 3. A second look at every quotation ---------------- */

const ProofOut = z.object({ fails: z.array(z.object({ id: z.string(), why: z.string().describe('What the passage does not show, in one plain sentence to the author') })) });
/** How much of the chapter each side of the quotation the second reader sees, in characters. */
const AROUND = 500;

async function proveQuotes(run: Run, facts: Fact[], quotes: Quotations): Promise<Fact[]> {
  const batches = chunks(facts.filter((f) => f.group === 'book'), PROOFS_PER_CALL);
  let done = 0;
  const results = await mapLimit(batches, AT_ONCE, async (batch, i) => {
    const out = await run.memo(`proof:${i}`, ProofOut, async () =>
      (
        await runAgent({
          store: run.store,
          agent: 'producer',
          purpose: 'sequel-proof',
          traceId: run.traceId,
          runPath: run.runPath,
          schema: ProofOut,
          brief: [
            '# Task: check that each passage shows its fact',
            'Another agent took these facts from a finished book and quoted a passage for each. Judge only from the passage and the text around it. List a fact in fails when the passage does not show it, shows only part of it, or shows only that a character says so while the fact states it as true. Leave the rest out.',
            batch.map((f) => `### ${f.id}\n\nFact: ${f.text}\n\nPassage: “${f.quote}”\n\nAround it (${f.chapter}):\n\n${around(quotes.chapters[f.chapter] ?? '', f.quote)}`).join('\n\n'),
          ].join('\n\n'),
        })
      ).output,
    );
    currentJob()?.progress(++done, batches.length);
    return out;
  });
  const failed = new Map(results.flatMap((r) => r.fails).map((f) => [f.id, f.why.trim()]));
  return facts.map((f) => (f.group === 'book' && failed.has(f.id) ? { ...f, group: 'unclear', why: failed.get(f.id) || 'The passage does not clearly show it.' } : f));
}

/** The paragraphs the quotation is in, with a little either side; the chapter's start when its exact place can't be told. */
function around(chapter: string, quote: string): string {
  const at = chapter.indexOf(quote.split('\n')[0] ?? quote);
  return at < 0 ? '(the quotation differs from the text only in spacing, quotes or emphasis)' : chapter.slice(Math.max(0, at - AROUND), at + quote.length + AROUND);
}

/* ---------------- The check ---------------- */

export async function checkFacts(store: ProjectStore): Promise<void> {
  const run = await openRun(store);
  const s = await readSetup(store);
  const job = currentJob();
  const quotes = new Quotations(await previousChapters(store));
  const book = await previousBookInFull(store);
  const rules = s.early.map((r) => r.text);
  job?.step('Judging every old fact against the book');
  const judged = await judge(run, s, book, quotes, rules);
  job?.step('Reading chapter by chapter for what is missing');
  const read = await readChapters(run, judged.facts, judged.sections, book, quotes, rules);
  job?.step('Checking every quotation again');
  const facts = await proveQuotes(run, read.facts, quotes);
  const inQuestion = new Set(read.questions.flatMap((q) => q.factIds));
  const unclear = facts
    .filter((f) => f.group === 'unclear' && !inQuestion.has(f.id))
    .map((f): Question => ({
      id: `q-${f.id}`,
      text: f.why || 'Is this true in the sequel?',
      about: [f.text, ...(f.quote ? [`${f.chapter}: “${f.quote}”`] : [])],
      factIds: [f.id],
      options: [{ label: 'Keep it, as background the story can change', keep: [f.id] }, { label: 'Leave it out', keep: [] }],
      settledAs: 'background',
    }));
  let next: Setup = { ...s, facts, sections: read.sections, questions: [...read.questions, ...unclear], stage: 'review' };
  // What the author asked before the check is worked out now, each on top of the one before.
  for (const rule of s.early) {
    job?.step('Applying your instructions');
    const effect = await workOut(run, next, rule);
    next = { ...next, steps: [...next.steps, { kind: 'rule', ...rule, effect }] };
  }
  await updateSetup(store, (x) => Object.assign(x, next, { early: [], problem: null }));
}

/* ---------------- An instruction from the author ---------------- */

const RuleFactsOut = z.object({
  leaveOut: z.array(z.string()).describe('Ids of facts now in that the instruction takes out'),
  bringIn: z.array(z.string()).describe('Ids of facts now out that the instruction brings in'),
  rewrite: z.array(z.object({ id: z.string(), text: z.string() })).describe('Facts the instruction changes, in full as they should now read'),
  ask: z.array(z.object({ factIds: z.array(z.string()), text: z.string() })).describe('Only where following the instruction leaves something that must be settled and that it does not settle: one plain question'),
});
const RuleAnswersOut = z.object({
  understood: z.string().describe('To the author: what you took the instruction to mean, in one or two plain sentences'),
  answers: z.array(z.object({ id: z.string(), option: z.number().int().describe('The number of the choice, or 0 when none fits and words is the answer'), words: z.string() })),
  reword: z.array(z.object({ id: z.string(), text: z.string() })).describe('Questions that still need the author but should now be asked differently'),
  add: z.array(z.object({ file: z.string(), section: z.string(), text: z.string() })).describe('New facts the author states in the instruction itself. Never your own ideas.'),
});

const ruleBrief = (text: string, earlier: string[]) => [
  `## The author's instruction\n\n${text}`,
  earlier.length ? `## Instructions already applied\n\n${earlier.map((r) => `- ${r}`).join('\n')}` : '',
  'Follow it by its meaning: a person may appear by name, nickname, role or relation. Do all of what it asks and nothing it does not. What the previous book says happened stays true whatever is left out here; leaving a fact out means the sequel does not use it.',
];

async function workOut(run: Run, s: Setup, rule: { id: string; text: string }): Promise<Effect> {
  const now = outcome(s);
  const sections = new Map(now.sections.map((x) => [x.id, x]));
  const earlier = s.steps.flatMap((x) => (x.kind === 'rule' ? [x.text] : []));
  const facts = [...now.facts.values()];
  const batches = chunks(facts, RULE_FACTS_PER_CALL);
  const open = now.questions.filter((q) => q.view.answer === null);
  const agent = { store: run.store, agent: 'producer', traceId: run.traceId, runPath: run.runPath };
  const [parts, answers] = await Promise.all([
    mapLimit(batches, AT_ONCE, (batch, i) =>
      run.memo(`rule:${rule.id}:${i}`, RuleFactsOut, async () =>
        (
          await runAgent({
            ...agent,
            purpose: 'sequel-rule',
            schema: RuleFactsOut,
            brief: [
              "# Task: apply the author's instruction to these facts",
              'A sequel is being set up. These are some of the facts it could start with, each marked in or out. Say which the instruction changes; leave the rest unmentioned. A fact that is only partly about what goes should be reworded to keep the rest, not lost.',
              ...ruleBrief(rule.text, earlier),
              `## The facts\n\n${['in', 'out'].map((w) => `### Now ${w}\n\n${renderFacts(batch.filter((f) => f.included === (w === 'in')), sections) || '(none)'}`).join('\n\n')}`,
            ]
              .filter(Boolean)
              .join('\n\n'),
          })
        ).output,
      ),
    ),
    run.memo(`rule:${rule.id}:answers`, RuleAnswersOut, async () =>
      (
        await runAgent({
          ...agent,
          purpose: 'sequel-answers',
          schema: RuleAnswersOut,
          brief: [
            "# Task: apply the author's instruction to the open questions",
            'A sequel is being set up, and these questions wait for the author. Answer the ones their instruction settles, reword the ones it changes, and leave the rest alone. The facts themselves are handled separately.',
            ...ruleBrief(rule.text, earlier),
            `## The open questions\n\n${open.map((q) => `### ${q.question.id}\n\n${q.view.text}\n\n${q.view.about.map((a) => `> ${a}`).join('\n')}\n\n${q.view.options.map((o, i) => `${i + 1}. ${o}`).join('\n')}`).join('\n\n') || '(none)'}`,
            `## Sauce files\n\n${[...new Set(now.sections.map((x) => x.file))].join(', ')}`,
          ]
            .filter(Boolean)
            .join('\n\n'),
        })
      ).output,
    ),
  ]);
  const isFact = (id: string) => now.facts.has(id);
  const addSections: Section[] = [...now.sections];
  const add = answers.add.filter((a) => a.text.trim()).map((a, i): Fact => ({ id: `r${rule.id}-${i}`, section: sectionFor(addSections, a.file, a.section).id, text: a.text.trim(), was: '', domain: 'story', source: 'author', status: 'planned', modality: 'fact', group: 'background', chapter: '', quote: '', why: `Your instruction: ${rule.text}` }));
  return {
    understood: answers.understood.trim(),
    leaveOut: parts.flatMap((p) => p.leaveOut).filter(isFact),
    bringIn: parts.flatMap((p) => p.bringIn).filter(isFact),
    rewrite: parts.flatMap((p) => p.rewrite).filter((r) => isFact(r.id)),
    add,
    addSections: addSections.slice(now.sections.length),
    answers: answers.answers.map((a) => ({ id: a.id, option: a.option > 0 ? a.option - 1 : null, words: a.words })),
    reword: answers.reword,
    ask: parts
      .flatMap((p) => p.ask)
      .map((a) => ({ text: a.text.trim(), factIds: a.factIds.filter(isFact) }))
      .filter((a) => a.text && a.factIds.length)
      .map((a, i) => ({
        id: `q-${rule.id}-${i}`,
        text: a.text,
        about: a.factIds.map((id) => now.facts.get(id)?.text ?? ''),
        factIds: a.factIds,
        options: [{ label: a.factIds.length > 1 ? 'Keep these as they are' : 'Keep it as it is', keep: a.factIds }, { label: a.factIds.length > 1 ? 'Leave them out' : 'Leave it out', keep: [] }],
        settledAs: null,
      })),
  };
}

/** Work out what an instruction does, for the author to see before it is applied. */
export async function proposeRule(store: ProjectStore, text: string): Promise<void> {
  const run = await openRun(store);
  const rule = { id: newId(), text };
  currentJob()?.step('Working out what your instruction changes');
  const effect = await workOut(run, await readSetup(store), rule);
  await updateSetup(store, (s) => {
    s.proposal = { ...rule, effect };
    s.problem = null;
  });
}

/* ---------------- Where the book ends ---------------- */

const EndingOut = z.object({ ending: z.string().describe('The page, in Markdown') });
const OpeningOut = z.object({ message: z.string().describe('Your message, in Markdown') });

export function factsBlock(o: Outcome): string {
  return renderFacts([...o.facts.values()].filter((f) => f.included), new Map(o.sections.map((x) => [x.id, x])));
}

export async function writeEnding(store: ProjectStore): Promise<void> {
  const run = await openRun(store);
  const s = await readSetup(store);
  const o = outcome(s);
  const rules = s.steps.flatMap((x) => (x.kind === 'rule' ? [x.text] : []));
  const job = currentJob();
  const common = { store, traceId: run.traceId, runPath: run.runPath };
  job?.step('Writing where the book ends');
  const ending = await runAgent({
    ...common,
    agent: 'continuity',
    purpose: 'sequel-ending',
    schema: EndingOut,
    context: await previousBookInFull(store),
    brief: [
      '# Task: write the page "Where the book ends"',
      'A sequel starts from the last page of the previous book. Write the page every agent will start from, and that the author will correct. Two pages at most, with a heading for each part: the last scene and its mood; where each person who matters is, and what they want now; who knows what, and who does not; what is unresolved; what a reader has been promised. Say only what the book says. Where it leaves something open, say that it is open, and do not suggest what comes next.',
      rulesBlock(rules),
      `## The facts the sequel starts with\n\n${factsBlock(o)}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  job?.step('Summarizing the chapters for later');
  await chapterSummaries(store, await previousChapters(store), run);
  job?.step('The Producer is preparing its first question');
  const papers = await previousPapers(store);
  const ideas = [...o.facts.values()].filter((f) => f.group === 'plan' && !f.included).map((f) => `- ${f.text}`);
  const opening = await runAgent({
    ...common,
    agent: 'producer',
    purpose: 'sequel-opening',
    schema: OpeningOut,
    brief: [
      '# Task: open the conversation about the sequel',
      "The author has just finished setting up the sequel, and this is your first message. Keep it short. Remind them in a sentence or two where the last book leaves us, then help them take the wheel: ask how much time has passed, whose story this is, and which open threads matter to them. If they left notes or unused ideas that bear on it, mention the most useful one or two by name. Do not propose a plot, and do not ask more than three questions.",
      rulesBlock(rules),
      `## Where the book ends\n\n${ending.output.ending}`,
      Object.keys(papers).length ? `## The author's notes\n\n${Object.entries(papers).map(([name, text]) => `### ${name}\n\n${text}`).join('\n\n')}` : '',
      ideas.length ? `## Ideas from the last book that were never used\n\n${ideas.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  await updateSetup(store, (x) => {
    x.ending = ending.output.ending.trim();
    x.opening = opening.output.message.trim();
    x.stage = 'ending';
    x.problem = null;
  });
}
