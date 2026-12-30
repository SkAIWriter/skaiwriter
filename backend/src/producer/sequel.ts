import { FACT_GROUPS, type ChatMessage, type FactGroup, type SequelAction, type SequelFacts, type SequelView } from '@skai/shared';
import { requireModelKey } from '../agents/modelKey';
import { previousBookInFull } from '../changesets/previousBook';
import { needsOutsideFix, pauseFor } from '../changesets/mergePause';
import { CHARS_PER_TOKEN, priceCalls, type PlannedCall } from '../changesets/mergeEstimate';
import { saucePath } from '../projects/content';
import { PREVIOUS_ENDING, PREVIOUS_EVIDENCE, PREVIOUS_IDEAS, PREVIOUS_LEFT_OUT, PREVIOUS_RULES, SEQUEL_DIR } from '../projects/folders';
import { runningJob, startJob } from '../projects/jobs';
import type { ProjectStore } from '../projects/projectStore';
import { costSummary } from '../trace/tracer';
import { appendChat } from './chat';
import { effectOf, newId, newSauce, outcome, readSetup, SequelError, updateSetup, type FactNow, type Setup } from './sequelState';
import { checkFacts, FACTS_PER_CALL, proposeRule, PROOFS_PER_CALL, RULE_FACTS_PER_CALL, writeEnding } from './sequelWork';

/* The setup page of a sequel (spec §10.13): what it shows, and what the author can do on it. */

const JOB = 'sequel' as const;
const FACTS_SHOWN = 300;

const rulesOf = (s: Setup) => s.steps.flatMap((x) => (x.kind === 'rule' ? [x] : []));

export async function sequelView(store: ProjectStore): Promise<SequelView> {
  const s = await readSetup(store);
  const o = outcome(s);
  const job = runningJob(store.projectId, JOB);
  const counts = Object.fromEntries(FACT_GROUPS.map((g) => [g, { total: 0, included: 0 }])) as SequelView['counts'];
  for (const f of o.facts.values()) {
    counts[f.group].total += 1;
    if (f.included) counts[f.group].included += 1;
  }
  return {
    of: s.of,
    stage: s.stage,
    running: job ? { jobId: job.id, step: job.step, done: job.done, total: job.total } : null,
    problem: job ? null : s.problem,
    factsToCheck: s.facts.length,
    rules: [...s.early.map((r) => ({ ...r, understood: '', effect: null })), ...rulesOf(s).map((r) => ({ id: r.id, text: r.text, understood: r.effect.understood, effect: null }))],
    proposal: s.proposal ? { id: s.proposal.id, text: s.proposal.text, understood: s.proposal.effect.understood, ...effectOf(s, s.proposal) } : null,
    questions: o.questions.map((q) => q.view),
    counts,
    ending: s.ending,
    // Nothing can be started while agents work, so there is nothing to price.
    estimate: job ? { checkUsd: 0, ruleUsd: 0, endingUsd: 0, exceedsCap: false } : await estimate(store, s, o.questions.length),
  };
}

async function estimate(store: ProjectStore, s: Setup, questions: number): Promise<SequelView['estimate']> {
  const bookT = (await previousBookInFull(store)).length / CHARS_PER_TOKEN;
  const factsT = s.facts.reduce((n, f) => n + f.text.length, 0) / CHARS_PER_TOKEN + s.facts.length * 12;
  const chapters = Math.max(1, Math.round(bookT / 4000));
  const times = (n: number, call: PlannedCall): PlannedCall[] => Array.from({ length: Math.ceil(n) }, () => call);
  const price = async (calls: PlannedCall[], materialT: number) => (await priceCalls(store, calls, materialT, true)).usd;
  // One instruction: every fact read once in parts, and the open questions.
  const rule = [
    ...times(s.facts.length / RULE_FACTS_PER_CALL, { agent: 'producer', input: factsT / Math.max(1, s.facts.length / RULE_FACTS_PER_CALL), material: false, output: 6000 }),
    { agent: 'producer', input: questions * 150, material: false, output: 6000 },
  ];
  const ruleUsd = await price(rule, 0);
  // Output sizes are what a pilot on 902 facts and 24 chapters used (2026-12-30), most of it thinking: 28K a judging call, 16K a chapter.
  const judging = times(s.facts.length / FACTS_PER_CALL, { agent: 'continuity', input: FACTS_PER_CALL * 60, material: true, output: FACTS_PER_CALL * 700 });
  const reading = times(chapters, { agent: 'continuity', input: 3000, material: true, output: 16_000 });
  const proving = times(s.facts.length / PROOFS_PER_CALL, { agent: 'producer', input: PROOFS_PER_CALL * 350, material: false, output: 6000 });
  const checkUsd = (await price(judging, bookT)) + (await price(reading, bookT + factsT / 2)) + (await price(proving, 0)) + ruleUsd * s.early.length;
  const ending: PlannedCall[] = [
    { agent: 'continuity', input: factsT, material: true, output: 16_000 },
    ...times(chapters, { agent: 'continuity', input: bookT / chapters, material: false, output: 900 }),
    { agent: 'producer', input: 8000, material: false, output: 1500 },
  ];
  const endingUsd = await price(ending, bookT);
  const next = s.stage === 'ready' ? checkUsd : endingUsd;
  const spent = await costSummary(store, await store.readMeta());
  return { checkUsd, ruleUsd, endingUsd, exceedsCap: spent.totalUsd + next > spent.capUsd };
}

export async function sequelFacts(store: ProjectStore, group: FactGroup, words: string): Promise<SequelFacts> {
  const o = outcome(await readSetup(store));
  const sections = new Map(o.sections.map((x) => [x.id, x]));
  const want = words.trim().toLocaleLowerCase();
  const found = [...o.facts.values()].filter((f) => f.group === group && (!want || `${f.text} ${sections.get(f.section)?.file ?? ''} ${sections.get(f.section)?.title ?? ''}`.toLocaleLowerCase().includes(want)));
  return {
    total: found.length,
    facts: found.slice(0, FACTS_SHOWN).map((f) => ({
      id: f.id,
      file: sections.get(f.section)?.file ?? '',
      section: sections.get(f.section)?.title ?? '',
      text: f.text,
      was: f.was,
      group: f.group,
      included: f.included,
      canInclude: f.group !== 'contradicted',
      chapter: f.chapter.replace(/^previous\/book-\d+\//, ''),
      quote: f.quote,
      why: f.why,
    })),
  };
}

const STAGE_OF: Record<SequelAction['action'], Setup['stage'][]> = {
  instruct: ['ready', 'review'],
  undo_rule: ['ready', 'review'],
  apply_rule: ['review'],
  discard_rule: ['review'],
  check: ['ready'],
  answer: ['review'],
  reopen: ['review'],
  leave_rest_out: ['review'],
  switch_fact: ['review'],
  write_ending: ['review'],
  back_to_review: ['ending'],
  finish: ['ending'],
};

export async function actOnSequel(store: ProjectStore, a: SequelAction): Promise<SequelView | null> {
  const s = await readSetup(store);
  if (runningJob(store.projectId, JOB)) throw new SequelError('Agents are still working on the sequel. Wait for them, or stop them first.');
  if (!STAGE_OF[a.action].includes(s.stage)) throw new SequelError('That is not possible at this step of the setup. Reload the page.');
  switch (a.action) {
    case 'instruct':
      if (s.stage === 'review') {
        requireModelKey();
        await store.recordAuthorInput('sequel', a.text.slice(0, 40), `${a.text}\n`);
        work(store, 'Working out your instruction', () => proposeRule(store, a.text));
      } else {
        await store.recordAuthorInput('sequel', a.text.slice(0, 40), `${a.text}\n`);
        await updateSetup(store, (x) => void x.early.push({ id: newId(), text: a.text }));
      }
      break;
    case 'undo_rule':
      await updateSetup(store, (x) => {
        x.early = x.early.filter((r) => r.id !== a.id);
        x.steps = x.steps.filter((r) => r.kind !== 'rule' || r.id !== a.id);
        // Worked out on top of the instruction just undone, so it may no longer be right.
        x.proposal = null;
      });
      break;
    case 'apply_rule':
      await updateSetup(store, (x) => {
        if (x.proposal) x.steps.push({ kind: 'rule', ...x.proposal });
        x.proposal = null;
      });
      break;
    case 'discard_rule':
      await updateSetup(store, (x) => {
        x.proposal = null;
      });
      break;
    case 'check':
      requireModelKey();
      work(store, 'Checking the old facts against the book', () => checkFacts(store));
      break;
    case 'answer':
      if (a.option === null && !a.words.trim()) throw new SequelError('Choose an answer, or write your own.');
      if (a.words.trim()) await store.recordAuthorInput('sequel', a.words.slice(0, 40), `${a.words}\n`);
      await updateSetup(store, (x) => void x.steps.push({ kind: 'answer', answer: { id: a.id, option: a.option, words: a.words } }));
      break;
    case 'reopen':
      await updateSetup(store, (x) => void x.steps.push({ kind: 'reopen', id: a.id }));
      break;
    case 'leave_rest_out':
      await updateSetup(store, (x) => {
        for (const q of outcome(x).questions) {
          // The choice that lets nothing in, which every question has.
          const none = q.question.options.findIndex((c) => !c.keep.length);
          if (q.view.answer === null) x.steps.push({ kind: 'answer', answer: { id: q.question.id, option: none, words: '' } });
        }
      });
      break;
    case 'switch_fact':
      await updateSetup(store, (x) => void x.steps.push({ kind: 'switch', id: a.id, included: a.included }));
      break;
    case 'write_ending': {
      const open = outcome(s).questions.filter((q) => q.view.answer === null).length;
      if (open) throw new SequelError(`Answer the ${open === 1 ? 'question' : `${open} questions`} left first, or leave the rest out.`);
      if (s.proposal) throw new SequelError('Apply or discard your last instruction first.');
      requireModelKey();
      work(store, 'Writing where the book ends', () => writeEnding(store));
      break;
    }
    case 'back_to_review':
      await updateSetup(store, (x) => {
        x.stage = 'review';
      });
      break;
    case 'finish':
      await finish(store, s, a.ending);
      return null;
  }
  return sequelView(store);
}

/** Run agents in the background. How it ended is kept with the setup; what it finished is not paid for twice. */
function work(store: ProjectStore, label: string, run: () => Promise<void>): void {
  startJob(
    store.projectId,
    {
      kind: JOB,
      label,
      onEnd: async (job, err) => {
        if (job.status === 'done') return;
        const why = job.status === 'cancelled' ? 'You stopped it.' : needsOutsideFix(err) || !(err instanceof Error) ? pauseFor(err).text : err.message;
        await updateSetup(store, (s) => {
          s.problem = why;
        });
      },
    },
    run,
  );
}

const reasoned = (f: FactNow) => `- ${f.text}${f.why ? `\n  - ${f.why}` : ''}`;

/** The author approved the ending: the sequel gets its sauce, and what the setup used is cleared away. */
async function finish(store: ProjectStore, s: Setup, ending: string): Promise<void> {
  const o = outcome(s);
  const facts = [...o.facts.values()];
  if (ending.trim() !== s.ending.trim()) await store.recordAuthorInput('sequel', 'where the book ends', `${ending}\n`);
  for (const [rel, text] of Object.entries(newSauce(o))) await store.writeAssistant(saucePath(rel), text);
  await store.writeAssistant(PREVIOUS_ENDING, `${ending.trim()}\n`);
  const rules = rulesOf(s);
  if (rules.length) await store.writeAssistant(PREVIOUS_RULES, `${rules.map((r) => `- ${r.text.replace(/\s+/g, ' ').trim()}`).join('\n')}\n`);
  const out = (g: FactGroup) => facts.filter((f) => f.group === g && !f.included);
  await store.writeAssistant(PREVIOUS_IDEAS, `# Ideas from the previous book that were never used\n\nNothing here has happened. Use or ignore any of it.\n\n${out('plan').map(reasoned).join('\n') || '(none)'}\n`);
  const LEFT: [FactGroup, string][] = [['contradicted', 'The book says otherwise'], ['cut', 'You cut it from the book'], ['unclear', 'Questions you settled by leaving it out'], ['book', 'In the book, but left out of the sequel'], ['background', 'Background left out'], ['guidance', 'Notes on writing left out']];
  await store.writeAssistant(PREVIOUS_LEFT_OUT, `# What the sequel left behind\n\n${LEFT.map(([g, title]) => ({ title, list: out(g) })).filter((x) => x.list.length).map((x) => `## ${x.title}\n\n${x.list.map(reasoned).join('\n')}`).join('\n\n') || '(nothing)'}\n`);
  await store.writeAssistant(PREVIOUS_EVIDENCE, `# Where the book says it\n\n${facts.filter((f) => f.included && f.group === 'book').map((f) => `- ${f.text}\n  - ${f.chapter}: “${f.quote.replace(/\s+/g, ' ')}”`).join('\n')}\n`);
  const message: ChatMessage = { role: 'producer', text: s.opening, at: new Date().toISOString(), intentIds: [] };
  if (s.opening) await appendChat(store, message);
  const meta = await store.readMeta();
  if (meta.sequel) await store.writeMeta({ ...meta, sequel: { ...meta.sequel, settingUp: false } });
  await store.removeAssistant(SEQUEL_DIR);
}
