import { z } from 'zod';
import type { Finding, ProjectMeta, WebSource } from '@skai/shared';
import { consulted, dedupeSources } from '../sauce/sources';
import { runAgent } from '../agents/runner';
import type { ProjectStore } from '../projects/projectStore';
import { renderFiles, type FileMap } from '../projects/content';
import { scanFacts } from '../sauce/provenance';
import { isWebSearchConfigured, searchWeb } from '../providers/search';
import { mapLimit } from '../concurrency';
import { checkCancelled, trackActivity } from '../projects/jobs';

const MAX_CLAIMS = 8;
const QUERIES_PER_CLAIM = 2;
const RESULTS_PER_QUERY = 4;
/** Searches at once. Each takes 10–30 seconds with grounding, so one at a time took minutes. */
const PARALLEL_SEARCHES = 4;

/** How a verdict's finding starts. These are this tool's own labels, never the story's words. */
const VERDICT = { supported: 'Supported', contradicted: 'Contradicted', unverified: 'Unverified' } as const;

/** A finding that is the fact-checker's verdict on one claim, which a later round carries instead of checking again. */
export function isVerdict(f: Finding): boolean {
  return f.agent === 'fact-checker' && Object.values(VERDICT).some((w) => f.text.startsWith(`${w}: `));
}

const PlanOut = z.object({
  outdated: z.array(z.number().int()).describe('Indexes of earlier verdicts that no longer apply, because the changed text no longer makes that claim. Empty when no earlier verdicts are given.'),
  claims: z.array(
    z.object({
      text: z.string().describe('The real-world claim, stated plainly'),
      sauceIndex: z.number().int().describe('Index of the sauce fact it comes from, or -1 if it comes from the draft'),
      queries: z.array(z.string()).describe('One or two web search queries that would confirm or refute it'),
    }),
  ),
});

const VerifyOut = z.object({
  verdicts: z.array(
    z.object({
      claimIndex: z.number().int(),
      verdict: z.enum(['supported', 'contradicted', 'unverified']),
      url: z.string().describe('The best supporting or refuting source; empty if none'),
      note: z.string().describe('One or two sentences on what the sources say'),
    }),
  ),
});

interface RealFact {
  file: string;
  line: number;
  text: string;
  source: string;
}

function realFacts(sauce: FileMap, files: string[]): RealFact[] {
  const out: RealFact[] = [];
  for (const file of files) {
    for (const f of scanFacts(file, sauce[file] ?? '')) {
      if (f.provenance?.domain === 'real') out.push({ file, line: f.line, text: f.text, source: f.provenance.source });
    }
  }
  return out;
}

function retag(content: string, line: number, url: string): string {
  const lines = content.split('\n');
  const target = lines[line - 1];
  if (target === undefined) return content;
  lines[line - 1] = target.replace(/\{\s*real\s*·\s*ai\s*·/, `{real · web:${url} ·`);
  return lines.join('\n');
}

export interface FactCheckResult {
  findings: Finding[];
  /** Sauce files whose AI-sourced facts are now cited to the web. */
  sauceUpdates: FileMap;
  /** Every page the searches returned, and the ones a verdict cited. */
  sources: WebSource[];
}

/**
 * What an earlier round of the same merge already checked: its verdicts, the pages it consulted,
 * and the sauce it checked them in.
 */
export interface EarlierCheck {
  findings: Finding[];
  sources: WebSource[];
  sauce: FileMap;
}

/**
 * Check real-world claims against the web (spec §5.3, §12). Runs only when
 * web search is configured and the run touches something real-world.
 *
 * A later round of a merge passes `earlier`: its verdicts stand, and only sauce facts that are
 * new or changed since, and the draft files that round changed, are looked at. With nothing new
 * there is no model call and no search. Project N's first merge (2026-12-06) ran 13, 16 and 15
 * searches in its three rounds, about 4.6 minutes each, on largely the same sauce.
 */
export async function factCheck(opts: {
  store: ProjectStore;
  meta: ProjectMeta;
  traceId: string;
  runPath: string;
  sauce: FileMap;
  touchedSauce: string[];
  changedDraft: FileMap;
  earlier?: EarlierCheck;
}): Promise<FactCheckResult> {
  const earlier = opts.earlier;
  // A fact line that was in the sauce an earlier round checked is not looked at again. Whole lines
  // are compared, tags and all; nothing reads the words.
  const known = new Set(earlier ? realFacts(earlier.sauce, Object.keys(earlier.sauce)).map((x) => `${x.file}\n${x.text}`) : []);
  const facts = realFacts(opts.sauce, opts.touchedSauce).filter((x) => !known.has(`${x.file}\n${x.text}`));
  let outdated = new Set<number>();
  /** The result, with the earlier round's verdicts that still apply in front. */
  const withEarlier = (r: FactCheckResult): FactCheckResult =>
    earlier ? { findings: [...earlier.findings.filter((_, i) => !outdated.has(i)), ...r.findings], sauceUpdates: r.sauceUpdates, sources: dedupeSources([...earlier.sources, ...r.sources]) } : r;
  const hasDraft = Object.keys(opts.changedDraft).length > 0;
  if (!facts.length && !hasDraft) return withEarlier({ findings: [], sauceUpdates: {}, sources: [] });
  if (!isWebSearchConfigured()) {
    const unverified = facts.filter((f) => f.source === 'ai').length;
    return withEarlier({
      findings: unverified
        ? [{ agent: 'fact-checker', severity: 'info', text: `${unverified} real-world claim(s) from the AI are unverified because web search is not configured.`, resolved: false, escalated: false }]
        : [],
      sauceUpdates: {},
      sources: [],
    });
  }

  const plan = await runAgent({
    store: opts.store,
    agent: 'fact-checker',
    purpose: 'plan',
    traceId: opts.traceId,
    runPath: opts.runPath,
    schema: PlanOut,
    brief: [
      '# Task: pick the real-world claims worth checking',
      `List at most ${MAX_CLAIMS} claims about the real world (history, science, places, people, products, numbers) that this work states or relies on. Skip claims that are plainly fiction. Prefer claims whose source is ai.`,
      earlier?.findings.length
        ? [
            '## Checked in an earlier round of this merge',
            'These verdicts stand: never list their claims again. The earlier round already chose what was worth checking in text that has not changed, so list a claim only when the facts and draft below make it and it is not settled here; an empty list is the right answer when nothing is new. In `outdated`, give the index of any verdict here whose claim the text below no longer makes, because it was corrected or removed.',
            earlier.findings.map((x, i) => `- [${i}] ${x.text}`).join('\n'),
          ].join('\n\n')
        : '',
      `## Real-world facts in sauce${earlier ? ' that are new or changed in this round' : ''}\n\n${facts.map((f, i) => `- [${i}] (${f.source}) ${f.text}`).join('\n') || '(none)'}`,
      renderFiles(earlier ? 'Draft files changed in this round' : 'Changed draft', opts.changedDraft),
    ]
      .filter(Boolean)
      .join('\n\n'),
  });
  if (earlier) outdated = new Set(plan.output.outdated);
  const claims = plan.output.claims.slice(0, MAX_CLAIMS);
  if (!claims.length) return withEarlier({ findings: [], sauceUpdates: {}, sources: [] });

  // The first search is a probe: if it fails, the service is down or out of quota, so
  // stop and don't pay a model to judge claims against nothing. The rest run in parallel.
  const queries = claims.flatMap((claim, i) => claim.queries.slice(0, QUERIES_PER_CLAIM).map((q) => ({ i, q })));
  const [first, ...rest] = queries;
  const search = (q: string) => trackActivity({ agent: 'web search', purpose: q.length > 48 ? `${q.slice(0, 47)}…` : q, model: '' }, () => searchWeb(opts.store, opts.traceId, q, RESULTS_PER_QUERY));
  if (!first) return withEarlier({ findings: [], sauceUpdates: {}, sources: [] });
  checkCancelled();
  const probe = await search(first.q);
  if (!probe.ok) {
    return withEarlier({
      findings: [
        {
          agent: 'fact-checker',
          severity: 'warning',
          text: `Web search failed, so ${claims.length} real-world claim(s) are unverified. ${probe.errorMessage.slice(0, 300)}`,
          resolved: false,
          escalated: false,
        },
      ],
      sauceUpdates: {},
      sources: [],
    });
  }
  const others = await mapLimit(rest, PARALLEL_SEARCHES, (x) => {
    checkCancelled();
    return search(x.q);
  });
  const results = [probe, ...others];
  const evidence = claims.map((claim, i) => {
    const lines = queries.flatMap((x, k) => {
      if (x.i !== i) return [];
      const res = results[k];
      if (!res) return [];
      return res.ok ? res.results.map((r) => `- ${r.title} (${r.url}): ${r.snippet}`) : [`- search failed: ${res.errorMessage}`];
    });
    return `### Claim [${i}]: ${claim.text}\n\n${lines.join('\n') || '(no results)'}`;
  });

  const verify = await runAgent({
    store: opts.store,
    agent: 'fact-checker',
    purpose: 'verify',
    traceId: opts.traceId,
    runPath: opts.runPath,
    schema: VerifyOut,
    brief: [
      '# Task: judge each claim against the search results',
      'Say "supported" only when a credible result states it; "contradicted" when one clearly says otherwise; otherwise "unverified". Use only the results given.',
      evidence.join('\n\n'),
    ].join('\n\n'),
  });

  const findings: Finding[] = [];
  const sauceUpdates: FileMap = {};
  const sources: WebSource[] = queries.flatMap((x, k) => {
    const res = results[k];
    return res?.ok ? consulted(x.q, res.results) : [];
  });
  for (const v of verify.output.verdicts) {
    const claim = claims[v.claimIndex];
    if (!claim) continue;
    const cite = v.url ? ` Source: ${v.url}` : '';
    if (v.url && v.verdict !== 'unverified') sources.push({ url: v.url, title: '', query: '', use: 'cited' });
    if (v.verdict === 'contradicted') {
      findings.push({ agent: 'fact-checker', severity: 'issue', text: `${VERDICT.contradicted}: "${claim.text}". ${v.note}${cite}`, resolved: false, escalated: true });
    } else if (v.verdict === 'unverified') {
      findings.push({ agent: 'fact-checker', severity: 'warning', text: `${VERDICT.unverified}: "${claim.text}". ${v.note}`, resolved: false, escalated: false });
    } else {
      findings.push({ agent: 'fact-checker', severity: 'info', text: `${VERDICT.supported}: "${claim.text}".${cite}`, resolved: false, escalated: false });
      const fact = facts[claim.sauceIndex];
      if (fact?.source === 'ai' && /^https?:\/\/\S+$/.test(v.url)) {
        sauceUpdates[fact.file] = retag(sauceUpdates[fact.file] ?? opts.sauce[fact.file] ?? '', fact.line, v.url);
      }
    }
  }
  return withEarlier({ findings, sauceUpdates, sources: dedupeSources(sources) });
}
