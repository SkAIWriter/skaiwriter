import { createHash } from 'node:crypto';
import {
  ChangeSetSchema,
  VersionProvenanceSchema,
  type AuthorshipReport,
  type ChangeSet,
  type HumanInput,
  type Intent,
  type ModelUse,
  type VersionFile,
  type VersionProvenance,
  type WebSource,
} from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import { AUTHOR_DIR, VERSION_AUTHORSHIP, VERSION_CHANGESET, VERSION_DRAFT, VERSION_PROVENANCE, VERSION_SAUCE, versionDir } from '../projects/folders';
import { authorizationRules, readFolder, sortPaths, type FileMap } from '../projects/content';
import { listKept } from '../projects/keepExact';
import { loadAuthorCorpus } from '../sauce/authorVoice';
import { overlapPercent, words } from '../sauce/overlap';
import { citedIn, dedupeSources } from '../sauce/sources';
import { readModelCalls, type ModelCallRecord } from '../trace/tracer';
import { joinPath, StorageExistsError } from '../storage/types';

/*
 * Provenance records what went into each version, not who wrote which word:
 * the author's inputs (kept unchanged in author/ and hashed here), the models
 * that wrote and checked, the web pages and uploads used, and a hash of every
 * file. Each record names the previous one by hash, so the chain can be checked.
 */

/** Logical path prefixes, as in a proposal's file changes. Not imported from service.ts, which imports this module. */
const DRAFT_PREFIX = `${VERSION_DRAFT}/`;
const SAUCE_PREFIX = `${VERSION_SAUCE}/`;

export class ProvenanceError extends Error {}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

const MISSING = 'missing';
/** Agent run files are named <ms>-<seq>-<agent>-<purpose>.md and begin "# agent · purpose\n\nModel: provider/model". */
const RUN_FILE = /^\d+-\d{3}-/;
const RUN_HEADER = /^# (.+?) · (.+)\n\nModel: (\S+)/;
/** A chat call ends a moment before the intents it produced are stored. */
const CHAT_MATCH_MS = 5_000;
/** How much of each author input the report quotes. */
const EXCERPT_CHARS = 160;

function countWords(texts: string[]): number {
  return texts.reduce((n, t) => n + words(t).length, 0);
}

async function hashRef(store: ProjectStore, ref: string): Promise<string> {
  return ref && (await store.exists(ref)) ? sha256(await store.readBytes(ref)) : MISSING;
}

function inputKind(i: Intent): HumanInput['kind'] {
  if (i.source === 'canvas') return 'edit';
  if (i.source === 'upload') return 'upload';
  if (i.source === 'voice') return 'voice';
  if (i.source === 'image') return 'image';
  return i.authorRef.startsWith(`${AUTHOR_DIR}/fields/`) ? 'fields' : 'chat';
}

/**
 * Older intents don't name the model that read them; the trace does. The Producer's
 * call that ended just before the intent was stored is the one that produced it.
 */
function chatModelFromTrace(calls: ModelCallRecord[], i: Intent): string | undefined {
  const at = Date.parse(i.createdAt);
  let best: ModelCallRecord | undefined;
  for (const c of calls) {
    if (c.agent !== 'producer' || (c.purpose !== 'chat' && c.purpose !== 'format-research')) continue;
    if (c.endMs > at + CHAT_MATCH_MS || at - c.endMs > 10 * 60_000) continue;
    if (!best || c.endMs > best.endMs) best = c;
  }
  return best?.model;
}

/** Everything the author provided that this change-set acted on, one entry per author/ file. */
async function humanInputs(store: ProjectStore, cs: ChangeSet, traceCalls: ModelCallRecord[] | null): Promise<HumanInput[]> {
  const byRef = new Map<string, HumanInput>();
  for (const i of cs.intents.filter((x) => !x.dropped)) {
    const prior = byRef.get(i.authorRef);
    const verbatim = countWords(i.verbatim);
    if (prior) {
      prior.intentIds.push(i.id);
      prior.summary = `${prior.summary}; ${i.summary}`;
      prior.verbatimWords += verbatim;
      continue;
    }
    const readBy = i.model ?? (i.source === 'chat' && traceCalls ? chatModelFromTrace(traceCalls, i) : undefined);
    byRef.set(i.authorRef, {
      kind: inputKind(i),
      ref: i.authorRef,
      sha256: await hashRef(store, i.authorRef),
      at: i.createdAt,
      summary: i.summary,
      intentIds: [i.id],
      verbatimWords: verbatim,
      ...(i.path ? { path: i.path } : {}),
      ...(readBy ? { readBy } : {}),
    });
  }
  const inputs = [...byRef.values()];
  for (const c of cs.comments) {
    inputs.push({ kind: 'comment', ref: c.authorRef ?? '', sha256: c.authorRef ? await hashRef(store, c.authorRef) : MISSING, at: c.at, summary: c.text, intentIds: [], verbatimWords: 0 });
  }
  if (cs.renames) {
    const n = cs.renames.files.length;
    inputs.push({ kind: 'fields', ref: cs.renames.authorRef, sha256: await hashRef(store, cs.renames.authorRef), at: cs.createdAt, summary: `Renamed ${n} draft file${n === 1 ? '' : 's'}`, intentIds: [], verbatimWords: 0 });
  }
  return inputs.sort((a, b) => a.at.localeCompare(b.at));
}

/** Agent purposes whose replies are whole files, and the logical folder those files belong to. */
const WRITING_PURPOSES: [RegExp, string][] = [
  [/^(draft|revise-\d+)$/, DRAFT_PREFIX],
  [/^(sauce-update|sauce-catchup)$/, SAUCE_PREFIX],
];

/** The file paths an agent's saved reply wrote, read back from the reply's JSON. */
function repliedPaths(text: string): string[] {
  const reply = /## Reply\n\n```json\n([\s\S]*)\n```\s*$/.exec(text)?.[1];
  if (!reply) return [];
  try {
    const parsed: unknown = JSON.parse(reply);
    const files = typeof parsed === 'object' && parsed !== null && 'files' in parsed && Array.isArray(parsed.files) ? (parsed.files as unknown[]) : [];
    return files.flatMap((f) => (typeof f === 'object' && f !== null && 'path' in f && typeof f.path === 'string' ? [f.path] : []));
  } catch {
    return [];
  }
}

interface RunRecord {
  calls: ModelUse[];
  /** Who wrote each file, in run order, by logical path; recovers what older proposals didn't record. */
  writers: Map<string, string[]>;
}

/** Each agent call of the merge run, from the run folder (counted by agent, purpose and model), and who wrote which file. */
async function readRun(store: ProjectStore, runPath: string): Promise<RunRecord> {
  const run: RunRecord = { calls: [], writers: new Map() };
  if (!runPath || !(await store.exists(runPath))) return run;
  const uses = new Map<string, ModelUse>();
  const files = (await store.listFiles(runPath)).filter((f) => RUN_FILE.test(f.split('/').pop() ?? '')).sort();
  for (const file of files) {
    const text = await store.read(file);
    const m = RUN_HEADER.exec(text.slice(0, 400));
    if (!m?.[1] || !m[2] || !m[3]) continue;
    const [agent, purpose, model] = [m[1], m[2], m[3]];
    const key = `${agent}\0${purpose}\0${model}`;
    const use = uses.get(key) ?? { agent, purpose, model, calls: 0 };
    use.calls += 1;
    uses.set(key, use);
    const prefix = WRITING_PURPOSES.find(([re]) => re.test(purpose))?.[1];
    if (!prefix) continue;
    for (const p of repliedPaths(text)) {
      const path = `${prefix}${p.replace(/^\/+/, '')}`;
      const list = run.writers.get(path) ?? [];
      const writer = `${agent} · ${model}`;
      if (list[list.length - 1] !== writer) list.push(writer);
      run.writers.set(path, list);
    }
  }
  run.calls = [...uses.values()];
  return run;
}

function mergeUses(uses: ModelUse[]): ModelUse[] {
  const byKey = new Map<string, ModelUse>();
  for (const u of uses) {
    const key = `${u.agent}\0${u.purpose}\0${u.model}`;
    const prior = byKey.get(key);
    if (prior) prior.calls += u.calls;
    else byKey.set(key, { ...u });
  }
  return [...byKey.values()];
}

/** The draft and sauce of a version, keyed by logical path (draft/..., sauce/...). */
async function versionContent(store: ProjectStore, v: number): Promise<FileMap> {
  const out: FileMap = {};
  for (const [root, prefix] of [[VERSION_DRAFT, DRAFT_PREFIX], [VERSION_SAUCE, SAUCE_PREFIX]] as const) {
    const dir = joinPath(versionDir(v), root);
    if (!(await store.exists(dir))) continue;
    for (const [rel, content] of Object.entries(await readFolder(store, dir))) out[`${prefix}${rel}`] = content;
  }
  return out;
}

export interface BuildOptions {
  cs: ChangeSet;
  version: number;
  committedAt: string;
  /** The version's files by logical path: draft/... and sauce/... */
  content: FileMap;
  delegations: string;
  reconstructed: boolean;
}

/** Build one version's record. The previous version's record must already exist. */
export async function buildProvenance(store: ProjectStore, o: BuildOptions): Promise<VersionProvenance> {
  const { cs, version } = o;
  const proposal = cs.proposal;
  const traceCalls = o.reconstructed ? await readModelCalls(store) : null;
  const inputs = await humanInputs(store, cs, traceCalls);

  // A reworked proposal carries work from its earlier runs; their calls and writers count too.
  const runs = await Promise.all([...(proposal?.earlierRuns ?? []), proposal?.runPath ?? ''].map((p) => readRun(store, p)));
  const run: RunRecord = { calls: mergeUses(runs.flatMap((r) => r.calls)), writers: new Map() };
  for (const r of runs) {
    for (const [path, list] of r.writers) {
      const all = run.writers.get(path) ?? [];
      for (const w of list) if (all[all.length - 1] !== w) all.push(w);
      run.writers.set(path, all);
    }
  }
  const composed = new Map((proposal?.ensembles ?? []).map((e) => [e.path, `composer · ${e.composer}`]));
  const readers = new Map<string, ModelUse>();
  for (const input of inputs) {
    if (!input.readBy) continue;
    const purpose = input.kind === 'fields' ? 'format-research' : input.kind === 'voice' ? 'listen' : 'chat';
    const key = `${purpose}\0${input.readBy}`;
    const use = readers.get(key) ?? { agent: 'producer', purpose, model: input.readBy, calls: 0 };
    use.calls += 1;
    readers.set(key, use);
  }

  const changes = new Map((proposal?.fileChanges ?? []).map((c) => [c.path, c]));
  const share = new Map((proposal?.authorShare ?? []).map((a) => [a.path, a.percent]));
  const files: VersionFile[] = sortPaths(Object.keys(o.content)).map((path) => {
    const text = o.content[path] ?? '';
    const change = changes.get(path);
    return {
      path,
      sha256: sha256(text),
      words: words(text).length,
      changed: !!change,
      intentIds: change?.intentIds ?? [],
      // Older proposals didn't record writers; the run files and ensemble reports still say.
      writtenBy: change?.writtenBy.length ? change.writtenBy : change ? [...new Set([...(composed.has(path) ? [composed.get(path) ?? ''] : []), ...(run.writers.get(path) ?? [])])] : [],
      authorSharePercent: share.get(path) ?? null,
    };
  });

  // Web pages: those the run's fact-check saw, those format research saw, and every web citation in changed sauce.
  const changedSauce = [...changes.values()].filter((c) => c.kind === 'sauce' && c.after).map((c) => c.after);
  const legacyCited: WebSource[] = o.reconstructed
    ? (proposal?.findings ?? []).flatMap((f) => [...f.text.matchAll(/Source: (https?:\/\/\S+)/g)].map((m) => ({ url: m[1] ?? '', title: '', query: '', use: 'cited' as const })))
    : [];
  const web = dedupeSources([...(proposal?.webSources ?? []), ...cs.intents.filter((i) => !i.dropped).flatMap((i) => i.webSources), ...citedIn(...changedSauce), ...legacyCited]);

  // Uploads, and texts pasted in chat that an intent carried (saved in author/uploads/ the same way).
  const active = cs.intents.filter((i) => !i.dropped);
  const integrated = [...new Set([...active.filter((i) => i.source === 'upload').map((i) => i.authorRef), ...active.flatMap((i) => i.material)])];
  const benchmark = (proposal?.benchmarkRefs ?? []).filter((r) => r.startsWith(`${AUTHOR_DIR}/uploads/`) && !integrated.includes(r));
  const uploads = [
    ...(await Promise.all(integrated.map(async (ref) => ({ ref, sha256: await hashRef(store, ref), use: 'integrated' as const })))),
    ...(await Promise.all(benchmark.map(async (ref) => ({ ref, sha256: await hashRef(store, ref), use: 'voice-benchmark' as const })))),
  ];

  const kept = (await listKept(store)).filter((k) => !o.reconstructed || k.added <= o.committedAt);
  const previous = version > 1 ? await provenanceBytes(store, version - 1) : null;

  return VersionProvenanceSchema.parse({
    format: 1,
    version,
    committedAt: o.committedAt,
    changeSetId: cs.id,
    baseVersion: cs.baseVersion,
    previous: previous ? { version: version - 1, sha256: sha256(previous) } : null,
    reconstructed: o.reconstructed,
    human: {
      inputs,
      dropped: cs.intents.filter((i) => i.dropped).map((i) => ({ intentId: i.id, summary: i.summary })),
      keptExact: kept.map((k) => ({ id: k.id, ref: k.authorRef, words: words(k.text).length })),
      delegations: o.delegations,
      decisionsAccepted: proposal?.decisions ?? [],
      acceptedAt: o.committedAt,
    },
    ai: {
      calls: [...readers.values(), ...run.calls],
      ensembles: (proposal?.ensembles ?? []).map((e) => ({ path: e.path, composer: e.composer, candidates: e.candidates.map((c) => ({ agent: c.agent, model: c.model, used: c.used })) })),
    },
    sources: { web, uploads },
    files,
    renames: cs.renames?.files ?? [],
    runPath: proposal?.runPath ?? '',
    ...(proposal?.traceId ? { traceId: proposal.traceId } : {}),
  });
}

export function renderProvenance(p: VersionProvenance): string {
  return `${JSON.stringify(p, null, 2)}\n`;
}

function provenancePath(v: number): string {
  return joinPath(versionDir(v), VERSION_PROVENANCE);
}

async function provenanceBytes(store: ProjectStore, v: number): Promise<Uint8Array | null> {
  return (await store.exists(provenancePath(v))) ? store.readBytes(provenancePath(v)) : null;
}

export async function readProvenance(store: ProjectStore, v: number): Promise<VersionProvenance | null> {
  const bytes = await provenanceBytes(store, v);
  return bytes ? VersionProvenanceSchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8'))) : null;
}

/** Write a record into a version folder, once. A record already there is never replaced. */
async function addOnce(store: ProjectStore, v: number, rel: string, text: string): Promise<void> {
  try {
    await store.addToVersion(v, rel, new Uint8Array(Buffer.from(text, 'utf8')));
  } catch (err) {
    if (!(err instanceof StorageExistsError)) throw err;
  }
}

/**
 * Versions committed before provenance was recorded get a record rebuilt from their
 * change-set, the run files and the trace, marked reconstructed. Built in order, so each
 * can name the one before it.
 */
export async function ensureProvenance(store: ProjectStore, upTo: number): Promise<number[]> {
  const rebuilt: number[] = [];
  for (let v = 1; v <= upTo; v++) {
    if (await provenanceBytes(store, v)) continue;
    const raw = await store.readOptional(joinPath(versionDir(v), VERSION_CHANGESET));
    const cs: ChangeSet = raw
      ? ChangeSetSchema.parse(JSON.parse(raw))
      : { id: '', createdAt: '', updatedAt: '', baseVersion: v - 1, intents: [], comments: [], rejected: [], notice: '' };
    const record = await buildProvenance(store, {
      cs,
      version: v,
      committedAt: cs.updatedAt,
      content: await versionContent(store, v),
      delegations: '',
      reconstructed: true,
    });
    await addOnce(store, v, VERSION_PROVENANCE, renderProvenance(record));
    rebuilt.push(v);
  }
  return rebuilt;
}

/** Re-hash everything the records name: the chain, the author's inputs and each version's files. */
export async function verifyProvenance(store: ProjectStore, records: VersionProvenance[]): Promise<string[]> {
  const problems: string[] = [];
  const authorHashes = new Map<string, string>();
  for (const r of records) {
    if (r.previous) {
      const prior = await provenanceBytes(store, r.previous.version);
      if (!prior || sha256(prior) !== r.previous.sha256) problems.push(`v${r.version}: the record of v${r.previous.version} has changed since v${r.version} was committed.`);
    } else if (r.version > 1) {
      problems.push(`v${r.version}: the record does not name the previous version.`);
    }
    const content = await versionContent(store, r.version);
    for (const f of r.files) {
      const now = content[f.path];
      if (now === undefined) problems.push(`v${r.version}: ${f.path} is missing.`);
      else if (sha256(now) !== f.sha256) problems.push(`v${r.version}: ${f.path} has changed since it was committed.`);
    }
    for (const i of [...r.human.inputs, ...r.sources.uploads]) {
      if (!i.ref || i.sha256 === MISSING) continue;
      const now = authorHashes.get(i.ref) ?? (await hashRef(store, i.ref));
      authorHashes.set(i.ref, now);
      if (now !== i.sha256) problems.push(`v${r.version}: the author's input ${i.ref} ${now === MISSING ? 'is missing' : 'has changed'}.`);
    }
  }
  return problems;
}

/* ---------- The readable report ---------- */

const KIND_LABEL: Record<HumanInput['kind'], string> = {
  chat: 'chat message',
  edit: 'direct edit',
  upload: 'uploaded document',
  fields: 'project settings entry',
  comment: 'review comment',
  voice: 'spoken note (listen and edit)',
  image: 'picture choice',
};

function day(iso: string): string {
  return iso ? iso.slice(0, 10) : 'unknown date';
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

async function excerpt(store: ProjectStore, ref: string, fallback: string): Promise<string> {
  const text = (ref && (await store.readOptional(ref))) || fallback;
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat;
}

function shortHash(h: string): string {
  return h === MISSING ? 'missing' : h.slice(0, 12);
}

/** Models by what they did, across all versions: "provider/model": roles. */
function modelRoles(records: VersionProvenance[]): Map<string, Set<string>> {
  const roles = new Map<string, Set<string>>();
  for (const r of records) {
    for (const c of r.ai.calls) {
      const set = roles.get(c.model) ?? new Set<string>();
      set.add(c.agent);
      roles.set(c.model, set);
    }
  }
  return roles;
}

/** The version that last changed a file's text, and the file there, followed back through the author's renames. */
function lastChanged(records: VersionProvenance[], path: string): { version: number; file: VersionFile } | null {
  let name = path;
  for (const r of [...records].reverse()) {
    const file = r.files.find((f) => f.path === name && f.changed);
    if (file) return { version: r.version, file };
    const was = r.renames.find((x) => `${DRAFT_PREFIX}${x.to}` === name);
    if (was) name = `${DRAFT_PREFIX}${was.from}`;
  }
  return null;
}

export async function renderAuthorship(store: ProjectStore, records: VersionProvenance[], problems: string[]): Promise<string> {
  const latest = records[records.length - 1];
  if (!latest) return '';
  const meta = await store.readMeta();
  const title = meta.fields.workingTitle ?? 'Untitled work';
  const inputs = records.flatMap((r) => r.human.inputs);
  const count = (k: HumanInput['kind']) => inputs.filter((i) => i.kind === k).length;
  const verbatim = inputs.reduce((n, i) => n + i.verbatimWords, 0);
  const web = dedupeSources(records.flatMap((r) => r.sources.web));
  const uploads = new Map(records.flatMap((r) => r.sources.uploads).map((u) => [u.ref, u.use]));
  const roles = modelRoles(records);

  // The author's share of the current draft, against everything the author wrote: chat messages,
  // spoken notes, uploads, kept text and the words typed in edits (an edit's whole file is mostly the draft it edited).
  const corpus = await loadAuthorCorpus(store, [], Number.MAX_SAFE_INTEGER);
  const said = [...(await store.listFiles(`${AUTHOR_DIR}/chat`)), ...(await store.listFiles(`${AUTHOR_DIR}/voice`))];
  const chats = await Promise.all(said.map((f) => store.read(f)));
  const authorTexts = [...corpus.texts, ...chats];
  const draftFiles = latest.files.filter((f) => f.path.startsWith(DRAFT_PREFIX));
  const content = await versionContent(store, latest.version);
  const shares = draftFiles.map((f) => ({ f, percent: overlapPercent(content[f.path] ?? '', authorTexts) }));
  const totalWords = draftFiles.reduce((n, f) => n + f.words, 0);
  const overall = totalWords ? Math.round(shares.reduce((n, s) => n + s.percent * s.f.words, 0) / totalWords) : 0;

  const lines: string[] = [
    `# Authorship report: ${title}, version ${latest.version}`,
    `Generated ${day(new Date().toISOString())} by SkAIWriter from the project's own records. It lists what the author provided, which AI models wrote and checked the text, and which outside sources were used, version by version. It does not attribute individual words.`,
    '## Summary',
    [
      `- **Versions:** ${records.length}, from ${day(records[0]?.committedAt ?? '')} to ${day(latest.committedAt)}. The author reviewed and accepted every one.`,
      `- **Author inputs:** ${(['chat', 'edit', 'upload', 'fields', 'comment'] as const).map((k) => plural(count(k), KIND_LABEL[k])).join(', ')}.`,
      `- **The author's own text, to be used as written:** about ${verbatim} words, plus ${plural(latest.human.keptExact.length, 'passage')} kept word for word (${latest.human.keptExact.reduce((n, k) => n + k.words, 0)} words).`,
      `- **This version's draft:** ${totalWords} words in ${plural(draftFiles.length, 'file')}. About ${overall}% of its words sit in runs of five or more words found in the author's own writing (an estimate, not attribution).`,
      `- **AI models:** ${[...roles.entries()].map(([m, a]) => `${m} (${[...a].sort().join(', ')})`).join('; ') || 'none recorded'}.`,
      `- **Web sources:** ${web.filter((w) => w.use === 'cited').length} cited, ${web.filter((w) => w.use === 'consulted').length} more consulted.`,
      `- **Uploaded documents:** ${[...uploads.values()].filter((u) => u === 'integrated').length} integrated into the work, ${[...uploads.values()].filter((u) => u === 'voice-benchmark').length} used only to compare the prose against the author's voice.`,
    ].join('\n'),
    '## A plain statement of how this work was made',
    `> ${title} was developed with SkAIWriter. The author directed it through ${plural(count('chat'), 'chat message')} (instructions and passages of their own writing), ${plural(count('edit'), 'direct edit')} and ${plural(count('upload'), 'uploaded document')}, and reviewed and accepted each of its ${plural(records.length, 'version')}. AI models (${[...roles.keys()].join(', ') || 'none recorded'}) drafted and revised the prose from the author's instructions and checked it. About ${overall}% of the final draft's words are in the author's own wording. The author's inputs, the models used and the sources consulted are listed below.`,
    'Whether and how much of a work like this is protected by copyright depends on the law where it is registered or published; this statement only reports the record.',
    '## This version\'s draft',
    // A list, not a table, so the report reads the same in any Markdown viewer.
    shares
      .map(({ f, percent }) => {
        const last = lastChanged(records, f.path);
        const by = last?.file.writtenBy ?? [];
        return `- **${f.path.slice(DRAFT_PREFIX.length)}**: ${f.words} words · about ${percent}% the author's wording · last changed in ${last ? `v${last.version}` : 'an earlier version'} · written by ${by.join(', then ') || 'not recorded'}`;
      })
      .join('\n'),
    '## Version history',
  ];

  for (const r of records) {
    lines.push(`### v${r.version} · ${day(r.committedAt)}${r.reconstructed ? ' · reconstructed' : ''}`);
    if (r.reconstructed) lines.push('_Rebuilt after the fact from the change-set, run files and trace. Web pages consulted but not cited, and the delegations in force, were not recorded then._');
    const block: string[] = [];
    if (r.human.inputs.length) {
      block.push('**From the author**');
      for (const i of r.human.inputs) {
        block.push(`- ${day(i.at)} · ${KIND_LABEL[i.kind]}${i.path ? ` to ${i.path}` : ''}: "${await excerpt(store, i.ref, i.summary)}"${i.verbatimWords ? ` (${i.verbatimWords} words to use as written)` : ''}${i.readBy ? ` · read by ${i.readBy}` : ''}  \n  \`${i.ref || 'not recorded'}\` · sha256 ${shortHash(i.sha256)}`);
      }
    }
    if (r.human.dropped.length) block.push(`**Dropped by the author before accepting:** ${r.human.dropped.map((d) => d.summary).join('; ')}`);
    if (r.human.decisionsAccepted.length) block.push(`**Choices the run made under the author's delegations, accepted by the author**\n${r.human.decisionsAccepted.map((d) => `- ${d}`).join('\n')}`);
    if (r.ai.calls.length) {
      block.push(`**AI calls**\n${r.ai.calls.map((c) => `- ${c.agent} · ${c.purpose} · ${c.model}${c.calls > 1 ? ` × ${c.calls}` : ''}`).join('\n')}`);
    }
    for (const e of r.ai.ensembles) {
      block.push(`**${e.path}** was written by ${plural(e.candidates.length, 'candidate')} (${e.candidates.map((c) => `${c.agent}, ${c.model}`).join('; ')}) and composed by ${e.composer}.`);
    }
    const changed = r.files.filter((f) => f.changed);
    if (changed.length) block.push(`**Files changed**\n${changed.map((f) => `- ${f.path}${f.writtenBy.length ? ` — ${f.writtenBy.join(', then ')}` : ''}${f.authorSharePercent !== null ? ` · ~${f.authorSharePercent}% author wording` : ''}`).join('\n')}`);
    if (r.renames.length) block.push(`**Files renamed by the author, with their text unchanged**\n${r.renames.map((f) => `- ${f.from} → ${f.to}`).join('\n')}`);
    if (r.sources.web.length) block.push(`**Web sources** (cited first)\n${[...r.sources.web].sort((a, b) => (a.use === b.use ? 0 : a.use === 'cited' ? -1 : 1)).map((w) => `- ${w.use}: ${w.title ? `${w.title} — ` : ''}${w.url}${w.query ? ` (search: "${w.query}")` : ''}`).join('\n')}`);
    if (r.sources.uploads.length) block.push(`**Uploaded documents**\n${r.sources.uploads.map((u) => `- ${u.use === 'integrated' ? 'integrated' : 'voice comparison only'}: \`${u.ref}\` · sha256 ${shortHash(u.sha256)}`).join('\n')}`);
    const rules = authorizationRules(r.human.delegations);
    if (rules.length) block.push(`**Choices the author delegated to the Producer**\n${rules.map((x) => `- ${x}`).join('\n')}`);
    lines.push(block.join('\n\n') || '_Nothing recorded._');
  }

  lines.push(
    '## Integrity',
    problems.length
      ? `These records no longer match the files:\n${problems.map((p) => `- ${p}`).join('\n')}`
      : `Checked ${plural(records.length, 'version record')}: each links to the one before it by SHA-256, and every recorded author input and version file still matches its hash.`,
    '## Where the evidence is',
    [
      '- `author/`: every chat message, edit, upload and settings entry, exactly as the author gave it. Files are only ever added.',
      '- `output/vNNNN/provenance.json`: the machine-readable record of each version, written once when it was accepted.',
      '- `assistant/runs/`: each agent\'s full brief and reply for every merge run, with the model that answered.',
      '- `trace/spans.jsonl`: one entry per model call, web search and speech request, with times, models and token counts. Only ever appended to.',
    ].join('\n'),
  );
  return `${lines.join('\n\n')}\n`;
}

/** Write a version's report into its folder, once. */
export async function writeAuthorship(store: ProjectStore, v: number): Promise<string[]> {
  const records: VersionProvenance[] = [];
  for (let n = 1; n <= v; n++) {
    const r = await readProvenance(store, n);
    if (r) records.push(r);
  }
  const problems = await verifyProvenance(store, records);
  await addOnce(store, v, VERSION_AUTHORSHIP, await renderAuthorship(store, records, problems));
  return problems;
}

/**
 * The authorship report of a version (the latest by default). Older versions get their
 * records rebuilt first; the integrity check runs fresh every time.
 */
export async function authorshipReport(store: ProjectStore, version?: number): Promise<AuthorshipReport> {
  const latest = await store.latestVersion();
  const v = version ?? latest;
  if (v < 1 || v > latest) throw new ProvenanceError(latest ? `There is no version ${v}.` : 'There is no accepted version yet.');
  await ensureProvenance(store, v);
  const integrityProblems = await writeAuthorship(store, v);
  const reconstructed: number[] = [];
  for (let n = 1; n <= v; n++) if ((await readProvenance(store, n))?.reconstructed) reconstructed.push(n);
  return { version: v, path: joinPath(versionDir(v), VERSION_AUTHORSHIP), integrityProblems, reconstructed };
}
