/**
 * The four provenance tags every fact in sauce carries (spec §5.3), written
 * at the end of a bullet as {domain · source · status · modality}.
 */
export interface Provenance {
  domain: string;
  source: string;
  status: string;
  modality: string;
}

export interface FactLine {
  file: string;
  line: number;
  text: string;
  provenance: Provenance | null;
  problem: string | null;
}

/** Above this many per file, findings are reported as one summary line instead of one each. */
const LIST_LIMIT = 3;

const TAGS = /\{([^{}]*)\}\s*$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const SOURCES = /^(author|ai|web:\S+)$/;
const DOMAINS = /^(real|story|belief:.+)$/;
const STATUSES = new Set(['committed', 'planned', 'previous', 'background']);
const MODALITIES = new Set(['fact', 'forecast', 'opinion']);

export function parseProvenance(tagText: string): Provenance | string {
  const parts = tagText.split(/\s*[·|,]\s*/).map((p) => p.trim()).filter(Boolean);
  if (parts.length !== 4) return `expected 4 tags, found ${parts.length}`;
  const [domain = '', source = '', status = '', modality = ''] = parts;
  if (!DOMAINS.test(domain)) return `unknown domain "${domain}"`;
  if (!SOURCES.test(source)) return `unknown source "${source}"`;
  if (!STATUSES.has(status)) return `unknown status "${status}"`;
  if (!MODALITIES.has(modality)) return `unknown modality "${modality}"`;
  return { domain, source, status, modality };
}

/** A fact's words, without its tags. */
export function withoutTags(fact: string): string {
  return fact.replace(TAGS, '').trim();
}

/** Every bullet in a sauce file is a fact and must carry valid tags. */
export function scanFacts(file: string, content: string): FactLine[] {
  const facts: FactLine[] = [];
  content.split('\n').forEach((raw, i) => {
    const bullet = BULLET.exec(raw);
    if (!bullet?.[1]) return;
    const tags = TAGS.exec(bullet[1]);
    if (!tags) {
      facts.push({ file, line: i + 1, text: bullet[1], provenance: null, problem: 'has no provenance tags' });
      return;
    }
    const parsed = parseProvenance(tags[1] ?? '');
    facts.push(
      typeof parsed === 'string'
        ? { file, line: i + 1, text: bullet[1], provenance: null, problem: parsed }
        : { file, line: i + 1, text: bullet[1], provenance: parsed, problem: null },
    );
  });
  return facts;
}

/** Messages for facts whose provenance is missing or malformed. */
export function lintSauce(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [file, content] of Object.entries(files)) {
    const bad = scanFacts(file, content).filter((f) => f.problem);
    if (bad.length > LIST_LIMIT) {
      out.push(`sauce/${file}: ${bad.length} facts (lines ${bad.map((f) => f.line).join(', ')}) lack valid provenance tags`);
      continue;
    }
    for (const f of bad) out.push(`sauce/${file} line ${f.line}: "${f.text.slice(0, 80)}" ${f.problem}`);
  }
  return out;
}

/** Formats where every real-world claim needs a citation or the author's sign-off (spec §5.3). */
const CITED_FORMATS = /press|release|news|statement|announcement|report|white ?paper|brief/i;

/**
 * Real-world facts that rest only on the AI's word. In formats that publish
 * claims about the real world these are issues; elsewhere, warnings.
 */
export function uncitedRealFacts(files: Record<string, string>, targetFormat: string): { severity: 'issue' | 'warning'; text: string }[] {
  const severity = CITED_FORMATS.test(targetFormat) ? 'issue' : 'warning';
  const byFile = Object.entries(files)
    .map(([file, content]) => ({ file, uncited: scanFacts(file, content).filter((f) => f.provenance?.domain === 'real' && f.provenance.source === 'ai') }))
    .filter((x) => x.uncited.length);
  const total = byFile.reduce((n, x) => n + x.uncited.length, 0);
  if (total > LIST_LIMIT) {
    // A flood of these is one problem, not many: one finding keeps the review readable.
    const where = byFile.map((x) => `sauce/${x.file} (lines ${x.uncited.map((f) => f.line).join(', ')})`).join('; ');
    return [{ severity, text: `${total} real-world claims rest only on the AI: ${where}. Cite sources or confirm them yourself.` }];
  }
  return byFile.flatMap(({ file, uncited }) =>
    uncited.map((f) => ({
      severity,
      text: `sauce/${file} line ${f.line}: real-world claim "${f.text.slice(0, 80)}" rests only on the AI. Cite a source or confirm it yourself.`,
    })),
  );
}
