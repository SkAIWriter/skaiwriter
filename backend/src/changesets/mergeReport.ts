import { type ChangeSet, type Finding, type MergeRun, type Proposal, type ReportSection } from '@skai/shared';
import { isOpen } from './review';
import type { ProjectStore } from '../projects/projectStore';
import { tracedCalls } from '../trace/tracer';

/**
 * The notes under a finished merge's summary (spec §10.4): what the agents settled, made and
 * consulted, organized in sections, each with a one-line gist, so the author can decide whether
 * to dig. Nothing here needs the author: whatever does is a decision in the review (`decisionsOf`). Sections with nothing in them are left out. `kind` is an open list: the page renders
 * any section as a title, its gist and its items, so a new kind needs no page change.
 */
export async function mergeReport(store: ProjectStore, cs: ChangeSet, proposal: Proposal, merge: MergeRun): Promise<ReportSection[]> {
  const sections: ReportSection[] = [];
  const add = (s: ReportSection) => {
    if (s.items.length) sections.push(s);
  };
  const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

  add({
    kind: 'decisions',
    title: 'Choices the Producer made for you',
    gist: `${plural(proposal.decisions.length, 'choice')} made under what you said or delegated. Each is in the files. To reverse one, tell the Producer in the chat: it goes into the next merge.`,
    needsAuthor: false,
    items: proposal.decisions.map((d, i) => ({ title: `Choice ${i + 1}`, text: d })),
  });

  const findingItem = (f: Finding) => ({ title: `${f.agent}${f.severity === 'issue' && !f.resolved ? ' · serious' : ''}`, text: `${f.text}${f.ruling ? `\n\nRuling: ${f.ruling}` : ''}` });
  const answered = { question: 'asked you about it', fix: 'recommends its fix', decision: 'decided it' } as const;
  const dealtWith = proposal.findings.filter((f) => isOpen(f) && f.settledBy);
  const settled = proposal.findings.filter((f) => !isOpen(f));
  add({
    kind: 'findings_dealt_with',
    title: 'Problems the Producer dealt with',
    gist: `${plural(dealtWith.length, 'problem')} a checker raised that the Producer decided itself, or put to you as a decision in the review.`,
    needsAuthor: false,
    items: dealtWith.map((f) => ({ ...findingItem(f), text: `${findingItem(f).text}\n\nThe Producer ${answered[f.settledBy ?? 'decision']}.` })),
  });
  add({
    kind: 'findings_settled',
    title: 'Settled findings and notes',
    gist: `${plural(settled.length, 'note')}: problems fixed during the merge, and information. Nothing to do.`,
    needsAuthor: false,
    items: settled.map(findingItem),
  });

  add({
    kind: 'pictures',
    title: 'Pictures',
    gist: proposal.plannedImages.length
      ? `${plural(proposal.plannedImages.length, 'picture')} planned, made when you accept (about $${proposal.plannedImagesUsd.toFixed(2)}).`
      : `${plural(proposal.images.filter((i) => i.changed).length, 'picture')} new or changed.`,
    needsAuthor: false,
    items: [
      ...proposal.plannedImages.map((p) => ({ title: `${p.caption} · ${p.path} · ${p.shape}`, text: p.prompt })),
      ...proposal.images.filter((i) => i.changed).map((i) => ({ title: i.caption, text: `Picture ${i.attempt}.`, link: `images/${i.id}` })),
    ],
  });

  add({
    kind: 'candidates',
    title: 'How each chapter was composed',
    gist: `${plural(proposal.ensembles.length, 'chapter')} written several ways and composed into one: what each candidate model contributed.`,
    needsAuthor: false,
    items: proposal.ensembles.map((e) => ({
      title: `${e.path.slice(e.path.indexOf('/') + 1)} · composed by ${e.composer}`,
      text: [
        ...e.candidates.map((c) => `- ${c.agent} (${c.model}): ${c.findings} finding${c.findings === 1 ? '' : 's'}; used: ${c.used || 'not said'}`),
        ...(e.skipped.length ? [`Skipped: ${e.skipped.join('; ')}`] : []),
        ...(e.notes ? ['', `The Composer's notes: ${e.notes}`] : []),
      ].join('\n'),
    })),
  });

  add({
    kind: 'consulted',
    title: 'What was consulted',
    gist: `${plural(proposal.consultations.length, 'consultation')} with the Producer's creative partner, ${plural(proposal.webSources.length, 'web page')} from fact-checking.`,
    needsAuthor: false,
    items: [
      ...proposal.consultations.map((c) => ({ title: `The Producer asked ${c.agent} (${c.model})`, text: `${c.question}\n\n${c.ideas}` })),
      ...proposal.webSources.map((w) => ({ title: `${w.use === 'cited' ? 'Cited' : 'Consulted'}: ${w.title || w.url}`, text: w.query ? `Searched for: ${w.query}` : '', link: w.url })),
    ],
  });

  const calls = await tracedCalls(store, new Set([...merge.traceIds, ...(proposal.traceId ? [proposal.traceId] : [])]));
  const total = calls.reduce((n, c) => n + (c.usd ?? 0), 0);
  const unpriced = calls.filter((c) => c.usd === null).length;
  add({
    kind: 'cost',
    title: 'What it cost, call by call',
    gist: `${plural(calls.length, 'call')}, $${total.toFixed(2)} in all${unpriced ? ` (${unpriced} unpriced)` : ''}, over ${plural(merge.round, 'round')}.`,
    needsAuthor: false,
    items: calls.map((c) => ({
      title: `${c.who}${c.purpose ? ` · ${c.purpose}` : ''}`,
      text: `${c.model}: ${c.inputTokens.toLocaleString('en-US')} in, ${c.outputTokens.toLocaleString('en-US')} out, ${c.usd === null ? 'unpriced' : `$${c.usd.toFixed(4)}`}`,
    })),
  });

  add({
    kind: 'exchanges',
    title: "The agents' exchanges",
    gist: `Every brief and reply of ${plural(proposal.earlierRuns.length + 1, 'round')}, saved as files.`,
    needsAuthor: false,
    items: [...proposal.earlierRuns, proposal.runPath].map((p, i) => ({ title: `Round ${i + 1}`, text: p, link: p })),
  });

  if (cs.comments.length) {
    add({
      kind: 'requests',
      title: 'What later rounds were asked to do',
      gist: `${plural(cs.comments.length, 'request')} that steered later rounds.`,
      needsAuthor: false,
      items: cs.comments.map((c) => ({ title: c.from === 'fixes' ? "The Producer's recommendations" : 'Your words', text: c.text })),
    });
  }
  return sections;
}
