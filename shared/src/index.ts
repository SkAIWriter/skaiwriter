import type { GitHubSaveState } from './api.js';
import { z } from 'zod';
import { PlannedImageSchema, ProposalImageSchema } from './images.js';
import { FileRenameSchema } from './draftNames.js';
import { MergeRunSchema } from './merge.js';

/* ------------------------------------------------------------------ */
/* Projects                                                            */
/* ------------------------------------------------------------------ */

/**
 * The common required fields (spec §3, §14.1 #1). The Producer may add
 * format-specific ones to `extraRequiredFields`.
 */
export const REQUIRED_FIELD_KEYS = [
  'workingTitle',
  'targetFormat',
  'audienceEducation',
  'audienceMaturity',
  'targetLength',
  'genreAndSubject',
  'sophistication',
] as const;
export type RequiredFieldKey = (typeof REQUIRED_FIELD_KEYS)[number];

export const REQUIRED_FIELD_LABELS: Record<RequiredFieldKey, string> = {
  workingTitle: 'Working title',
  targetFormat: 'Target format',
  audienceEducation: 'Audience education level',
  audienceMaturity: 'Audience maturity level',
  targetLength: 'Target length',
  genreAndSubject: 'Genre and subject matter',
  sophistication: 'Level of sophistication',
};

export const ProjectFieldsSchema = z.record(z.string(), z.string());
export type ProjectFields = z.infer<typeof ProjectFieldsSchema>;

export const DEFAULT_ALERT_USD = 100;
export const DEFAULT_CAP_USD = 250;

/** How read-aloud reads this project; the author's own words (spec §10.11). */
export const NarrationSettingsSchema = z.object({
  /** Follows the voice's fixed orders to read exactly what is written. Empty gives no style. */
  style: z.string().max(4000).default('Natural, warm and unhurried. Pause at paragraph breaks.'),
  /** Said before the heading of a file named after it: "Chapter" makes "# One" in chapter-01.md "Chapter One". Empty says headings as written. */
  chapterWord: z.string().max(40).default('Chapter'),
});
export type NarrationSettings = z.infer<typeof NarrationSettingsSchema>;

export const ProjectMetaSchema = z.object({
  createdAt: z.string(),
  fields: ProjectFieldsSchema,
  /** Format-specific required fields, named by the Producer: key → label. */
  extraRequiredFields: z.record(z.string(), z.string()).default({}),
  budget: z
    .object({
      alertUsd: z.number().nonnegative(),
      capUsd: z.number().nonnegative(),
    })
    .default({ alertUsd: DEFAULT_ALERT_USD, capUsd: DEFAULT_CAP_USD }),
  /** Draft files the author excluded from publication, by name within the draft folder, so the choice outlives a version. */
  notPublished: z.array(z.string()).default([]),
  narration: NarrationSettingsSchema.default(NarrationSettingsSchema.parse({})),
  /** The project this one was cloned from, if any. */
  clonedFrom: z.string().optional(),
  /** For a sequel: the previous book's title, and whether its setup is still to finish (spec §10.13). */
  sequel: z.object({ of: z.string(), settingUp: z.boolean() }).optional(),
});
export type ProjectMeta = z.infer<typeof ProjectMetaSchema>;

function fieldKeyNorm(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, '');
}

/**
 * Whether a format-specific field the Producer proposes is really new. It must
 * not repeat a common field under another spelling (target_length vs targetLength).
 */
export function isNewFieldKey(key: string, existing: Record<string, string>): boolean {
  const n = fieldKeyNorm(key);
  if (!n) return false;
  if (REQUIRED_FIELD_KEYS.some((k) => fieldKeyNorm(k) === n)) return false;
  return !Object.keys(existing).some((k) => fieldKeyNorm(k) === n);
}

export interface MissingField {
  key: string;
  label: string;
}

export function missingRequiredFields(meta: ProjectMeta): MissingField[] {
  const missing: MissingField[] = [];
  for (const key of REQUIRED_FIELD_KEYS) {
    if (!meta.fields[key]?.trim()) missing.push({ key, label: REQUIRED_FIELD_LABELS[key] });
  }
  for (const [key, label] of Object.entries(meta.extraRequiredFields)) {
    if (!meta.fields[key]?.trim()) missing.push({ key, label });
  }
  return missing;
}

export interface WorkspaceNode {
  kind: 'folder' | 'project';
  name: string;
  /** Path relative to the projects root; for a project this is its id. */
  path: string;
  children: WorkspaceNode[];
  /** For a project: what the chooser shows about it. */
  summary?: {
    latestVersion: number;
    workingTitle: string;
    format: string;
    /** Changes waiting for a merge. */
    pending: number;
    /** When the author last added anything, or null. */
    lastWorkedAt: string | null;
    github: { state: GitHubSaveState; message: string };
  };
}

export interface ProjectFileNode {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  children: ProjectFileNode[];
}

/* ------------------------------------------------------------------ */
/* Change-sets                                                         */
/* ------------------------------------------------------------------ */

/** voice: a note the author spoke during a listen-and-edit session. image: the author chose a different picture. */
export const IntentSourceSchema = z.enum(['chat', 'canvas', 'upload', 'voice', 'image']);
export type IntentSource = z.infer<typeof IntentSourceSchema>;

/**
 * A web page an agent saw. "consulted": a search returned it as evidence;
 * "cited": an agent named it as the source of a fact.
 */
export const WebSourceSchema = z.object({
  url: z.string(),
  title: z.string(),
  query: z.string(),
  use: z.enum(['consulted', 'cited']),
});
export type WebSource = z.infer<typeof WebSourceSchema>;

/** Where in the draft a spoken note was given: the file, its version, the read-aloud passage (from 1) and how that passage begins. */
export const IntentAnchorSchema = z.object({
  path: z.string(),
  version: z.number().int(),
  passage: z.number().int(),
  excerpt: z.string(),
});
export type IntentAnchor = z.infer<typeof IntentAnchorSchema>;

export const IntentSchema = z.object({
  id: z.string(),
  source: IntentSourceSchema,
  summary: z.string(),
  detail: z.string(),
  /** Text the author typed that they want used word for word. */
  verbatim: z.array(z.string()).default([]),
  /** For a canvas edit or upload: the project file the author changed. For a spoken note: the file it is about. */
  path: z.string().optional(),
  /** Where the author's original input is kept in author/. */
  authorRef: z.string(),
  createdAt: z.string(),
  dropped: z.boolean().default(false),
  /** The model that read the author's input into this intent ("provider/model"). Absent on older intents and on canvas edits and uploads, which no model reads at capture. */
  model: z.string().optional(),
  /** Web pages consulted while capturing this intent (format research, or a search the Producer ran in chat). */
  webSources: z.array(WebSourceSchema).default([]),
  /** For a spoken note: the passage the author was listening to when they gave it. */
  anchor: IntentAnchorSchema.optional(),
  /** The intent only places, moves, removes or changes pictures. A merge of nothing else calls no model. */
  imagesOnly: z.boolean().default(false),
  /**
   * Author texts the intent works from, sent whole to every merge brief: long texts pasted in chat,
   * saved in author/uploads/ (`PastedTextSchema`). A chat intent carries nothing else from an earlier message.
   */
  material: z.array(z.string()).default([]),
});
export type Intent = z.infer<typeof IntentSchema>;

export const FileChangeSchema = z.object({
  path: z.string(),
  kind: z.enum(['sauce', 'draft']),
  before: z.string().nullable(),
  after: z.string(),
  intentIds: z.array(z.string()),
  /** Verbatim author text that this change rewrites (information, not a block). */
  rewritesVerbatim: z.array(z.string()).default([]),
  /** Every agent that wrote this file in the run, as "agent · provider/model", in order. */
  writtenBy: z.array(z.string()).default([]),
});
export type FileChange = z.infer<typeof FileChangeSchema>;

/** How the Producer's write-up can deal with an open finding: ask about it, recommend its fix, or have decided it. */
export const SETTLED_BY = ['question', 'fix', 'decision'] as const;

export const FindingSchema = z.object({
  agent: z.string(),
  severity: z.enum(['info', 'warning', 'issue']),
  text: z.string(),
  resolved: z.boolean(),
  /** Set when the Drafter disputed the finding and the Producer ruled on it (spec §8.4). */
  ruling: z.string().optional(),
  /** Escalated to the author instead of revised (e.g. Voice drift, spec §9). */
  escalated: z.boolean().default(false),
  /** Where the Producer's write-up dealt with an open finding. Absent: it is still open, and the author decides. */
  settledBy: z.enum(SETTLED_BY).optional(),
  /** What the Producer suggests doing about a finding still open. */
  suggestion: z.string().optional(),
});
export type Finding = z.infer<typeof FindingSchema>;

export const QuestionSchema = z.object({
  text: z.string(),
  intentIds: z.array(z.string()),
  /** What the Producer would do, when it has a view. */
  suggestion: z.string().optional(),
});
export type Question = z.infer<typeof QuestionSchema>;

/** How one new or rewritten chapter was written by several candidates and a Composer. */
export const EnsembleReportSchema = z.object({
  /** Logical draft path, e.g. draft/chapter-03.md. */
  path: z.string(),
  composer: z.string(),
  candidates: z.array(
    z.object({
      agent: z.string(),
      model: z.string(),
      /** Where the candidate's text is saved for the author to read. */
      file: z.string(),
      findings: z.number().int(),
      /** The Composer's account of what it took from this candidate, if anything. */
      used: z.string(),
    }),
  ),
  /** Candidates that could not run, and why. */
  skipped: z.array(z.string()).default([]),
  /** Of those, the candidates that were asked and failed (a timeout, an error), as agent: why. */
  failed: z.array(z.string()).default([]),
  notes: z.string(),
});
export type EnsembleReport = z.infer<typeof EnsembleReportSchema>;

/**
 * The Producer asked its creative partner (the Maverick) before deciding: what it asked, what
 * the partner offered, and who answered. The Producer decides; this is shown, not followed.
 */
export const ConsultationSchema = z.object({
  agent: z.string(),
  model: z.string(),
  question: z.string(),
  /** The partner's options and pick, as Markdown. */
  ideas: z.string(),
});
export type Consultation = z.infer<typeof ConsultationSchema>;

/** How much the Producer's recommended fixes matter, least first. */
export const FIX_LEVELS = ['none', 'minor', 'moderate', 'major'] as const;
export type FixLevel = (typeof FIX_LEVELS)[number];

export const ProposalSchema = z.object({
  createdAt: z.string(),
  summary: z.string(),
  fileChanges: z.array(FileChangeSchema),
  findings: z.array(FindingSchema),
  questions: z.array(QuestionSchema),
  /** Choices the run made itself, under the author's stated wishes or standing authorizations. Each is reversible at review. */
  decisions: z.array(z.string()).default([]),
  /** Fixes the Producer recommends that the proposed files do not yet contain; the author can have them applied before accepting. */
  proposedFixes: z.array(z.string()).default([]),
  /** How much the proposed fixes matter, as the Producer judged them. Absent on older proposals. */
  fixesLevel: z.enum(FIX_LEVELS).optional(),
  /** How many of the proposed fixes the round was already asked to make, as the Producer judged them. */
  repeatedFixes: z.number().int().default(0),
  ensembles: z.array(EnsembleReportSchema).default([]),
  /** Sauce files the run updated to match what the final draft introduced. */
  sauceFromDraft: z.array(z.string()).default([]),
  /** Folder in assistant/runs/ holding every agent exchange of this merge run. */
  runPath: z.string(),
  /** Earlier runs this proposal was reworked from, oldest first; their work carries into it. */
  earlierRuns: z.array(z.string()).default([]),
  /** How much of each changed draft file is still the author's own wording (spec §9). */
  authorShare: z.array(z.object({ path: z.string(), percent: z.number() })).default([]),
  /**
   * The intents this run covered. Intents added later (in chat while it ran, or after)
   * wait for the next merge and don't make the proposal stale. Absent on older proposals,
   * which covered every intent they knew.
   */
  intentIds: z.array(z.string()).optional(),
  /**
   * Intents a squash merge handed back, because they change the story or sauce rather than
   * the wording: committing carries them into the next change-set, for a full merge.
   */
  deferredIntentIds: z.array(z.string()).default([]),
  /** Groups this run's spans in trace/spans.jsonl. */
  traceId: z.string().optional(),
  /** Web pages the run's fact-check consulted or cited. */
  webSources: z.array(WebSourceSchema).default([]),
  /** Author files the run's checkers compared the prose against (Voice's benchmark). Compared, never copied. */
  benchmarkRefs: z.array(z.string()).default([]),
  /** Every picture the new version's draft shows, and which attempt; commit copies these into the version. */
  images: z.array(ProposalImageSchema).default([]),
  /** Pictures the run planned and placed, made when the author commits (spec §10.2). */
  plannedImages: z.array(PlannedImageSchema).default([]),
  /** What making the planned pictures should cost, with the model that will make them. */
  plannedImagesUsd: z.number().default(0),
  plannedImagesModel: z.string().default(''),
  /** Times the Producer asked its creative partner while writing this proposal up. */
  consultations: z.array(ConsultationSchema).default([]),
});
export type Proposal = z.infer<typeof ProposalSchema>;

/**
 * A request on the proposal under review. `typed` is the author's own words; `fixes` and
 * `rejection` are written for them when they tick "apply the fixes" or reject areas.
 */
export const ReviewCommentSchema = z.object({
  at: z.string(),
  text: z.string(),
  authorRef: z.string().optional(),
  from: z.enum(['typed', 'fixes', 'rejection']).optional(),
});
export type ReviewComment = z.infer<typeof ReviewCommentSchema>;

/** A proposed file change the author rejected at review, taken out of the proposal and kept for the next run. */
export const RejectedChangeSchema = z.object({
  at: z.string(),
  change: FileChangeSchema,
  /** Why, in the author's words; empty when they gave no reason. */
  reason: z.string(),
  /** Where the rejection is kept in author/. */
  authorRef: z.string(),
  /** Not rejected by the author: sauce the run added from a draft they rejected part of, held back with it. */
  heldBack: z.boolean().default(false),
});
export type RejectedChange = z.infer<typeof RejectedChangeSchema>;

export const ChangeSetSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  baseVersion: z.number().int().nonnegative(),
  intents: z.array(IntentSchema),
  comments: z.array(ReviewCommentSchema).default([]),
  proposal: ProposalSchema.optional(),
  /** Changes the author rejected or excluded, oldest first. Every later run of this change-set sees them. */
  rejected: z.array(RejectedChangeSchema).default([]),
  /** The one merge, while it exists (spec §10.4). */
  merge: MergeRunSchema.optional(),
  /** A note about how the last merge ended, shown until the next one starts (e.g. that it was cancelled). */
  notice: z.string().default(''),
  committedVersion: z.number().int().optional(),
  /** The author renamed draft files, with no merge (spec §10.9): the whole of what this version changed, and their input. */
  renames: z.object({ authorRef: z.string(), files: z.array(FileRenameSchema) }).optional(),
});
export type ChangeSet = z.infer<typeof ChangeSetSchema>;

/* ------------------------------------------------------------------ */
/* Provenance: who and what made each version                          */
/* ------------------------------------------------------------------ */

export const HUMAN_INPUT_KINDS = ['chat', 'edit', 'upload', 'fields', 'comment', 'voice', 'image'] as const;

/** One thing the author provided. The original is kept unchanged at ref in author/; sha256 is of that file. */
export const HumanInputSchema = z.object({
  kind: z.enum(HUMAN_INPUT_KINDS),
  ref: z.string(),
  sha256: z.string(),
  at: z.string(),
  /** What the input asked for, as the change-set recorded it. */
  summary: z.string(),
  intentIds: z.array(z.string()),
  /** For an edit: the file the author changed. */
  path: z.string().optional(),
  /** Words of the author's own text that they asked to be used as written (typed edits, quoted text). */
  verbatimWords: z.number().int(),
  /** The model that read it into intents, if one did. */
  readBy: z.string().optional(),
});
export type HumanInput = z.infer<typeof HumanInputSchema>;

export const ModelUseSchema = z.object({
  agent: z.string(),
  purpose: z.string(),
  /** "provider/model". */
  model: z.string(),
  calls: z.number().int(),
});
export type ModelUse = z.infer<typeof ModelUseSchema>;

export const VersionFileSchema = z.object({
  /** Logical path: draft/... or sauce/... */
  path: z.string(),
  sha256: z.string(),
  words: z.number().int(),
  /** Changed by this version's change-set. */
  changed: z.boolean(),
  intentIds: z.array(z.string()),
  writtenBy: z.array(z.string()),
  /** Draft files changed here: percent of words in runs of the author's own wording (an estimate). */
  authorSharePercent: z.number().nullable(),
});
export type VersionFile = z.infer<typeof VersionFileSchema>;

/**
 * The provenance record of one version, written once at commit as output/vNNNN/provenance.json.
 * Each record names the previous one by hash, so the history can be checked end to end.
 * It records what went in, not token-level attribution.
 */
export const VersionProvenanceSchema = z.object({
  format: z.literal(1),
  version: z.number().int(),
  committedAt: z.string(),
  changeSetId: z.string(),
  baseVersion: z.number().int(),
  previous: z.object({ version: z.number().int(), sha256: z.string() }).nullable(),
  /** Built after the fact from an older change-set; some details were not recorded then. */
  reconstructed: z.boolean(),
  human: z.object({
    inputs: z.array(HumanInputSchema),
    /** Intents the author dropped before accepting. */
    dropped: z.array(z.object({ intentId: z.string(), summary: z.string() })),
    /** Text the author asked to keep word for word, in force at commit. */
    keptExact: z.array(z.object({ id: z.string(), ref: z.string(), words: z.number().int() })),
    /** Choices the author delegated to the Producer, in force at commit (assistant/authorizations.md). */
    delegations: z.string(),
    /** Choices the run made under those delegations, which the author accepted. */
    decisionsAccepted: z.array(z.string()),
    /** The author's acceptance of the proposal is the commit itself. */
    acceptedAt: z.string(),
  }),
  ai: z.object({
    calls: z.array(ModelUseSchema),
    ensembles: z.array(z.object({ path: z.string(), composer: z.string(), candidates: z.array(z.object({ agent: z.string(), model: z.string(), used: z.string() })) })),
  }),
  sources: z.object({
    web: z.array(WebSourceSchema),
    /** Uploaded author documents: integrated into the work, or only compared against for voice. */
    uploads: z.array(z.object({ ref: z.string(), sha256: z.string(), use: z.enum(['integrated', 'voice-benchmark']) })),
  }),
  files: z.array(VersionFileSchema),
  /** Draft files the author renamed in this version, so a file's history can be followed back past it. */
  renames: z.array(FileRenameSchema).default([]),
  runPath: z.string(),
  traceId: z.string().optional(),
});
export type VersionProvenance = z.infer<typeof VersionProvenanceSchema>;

/* ------------------------------------------------------------------ */
/* Chat                                                                */
/* ------------------------------------------------------------------ */


/** A long text the author pasted in chat, saved in author/uploads/ as if uploaded. */
export const PastedTextSchema = z.object({
  ref: z.string(),
  /** Its first line, to name it by. */
  title: z.string(),
  words: z.number().int(),
});
export type PastedText = z.infer<typeof PastedTextSchema>;

export const ChatMessageSchema = z.object({
  role: z.enum(['author', 'producer']),
  text: z.string(),
  at: z.string(),
  intentIds: z.array(z.string()).default([]),
  /** When the Producer consulted its creative partner for this reply. */
  consulted: ConsultationSchema.optional(),
  /** When the Producer searched the web for this reply: its queries and every page they returned. */
  searched: z.object({ queries: z.array(z.string()), sources: z.array(WebSourceSchema) }).optional(),
  /** An author message long enough to be a document, saved as an uploaded text that intents can carry. */
  pasted: PastedTextSchema.optional(),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;


/* ------------------------------------------------------------------ */
/* Cost                                                                */
/* ------------------------------------------------------------------ */

export interface ModelCost {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  usd: number;
  /** True when the price table has no entry for this model. */
  unpriced: boolean;
}

export interface CostSummary {
  totalUsd: number;
  byModel: Record<string, ModelCost>;
  alertUsd: number;
  capUsd: number;
  overAlert: boolean;
  overCap: boolean;
}

export interface SpeechVoices {
  provider: string;
  defaultVoice: string;
  voices: { id: string; name: string }[];
}

/** A place where what the voice seems to have said still differs from the text, after it was read again. */
export interface SpeechDoubt {
  /** Where the piece holding it starts in the audio, in seconds. */
  at: number;
  /** A few words of the text either side, so the author can find it. */
  before: string;
  wrote: string;
  after: string;
  /** What was heard in its place; empty when the words seem to be missing. */
  heard: string;
}

/** What comparing made audio with its text found. */
export interface SpeechCheck {
  pieces: number;
  /** Pieces that could be compared; fewer than `pieces` when transcription failed or has no key. */
  checked: number;
  doubts: SpeechDoubt[];
}

export interface SpeechEstimate {
  /** Which voice service will read it, e.g. "OpenAI". */
  provider: string;
  characters: number;
  /** Characters in the pieces not made yet: what `usd` pays for. */
  remaining: number;
  /** Null when the price table has no entry for the speech model. */
  usd: number | null;
  /** The author's pronunciation notes this voice service will follow. */
  pronunciationUsed: number;
  /** Notes it can't follow: general rules, for a service that only takes term-by-term cases. */
  pronunciationIgnored: number;
  cached: boolean;
  /** Whether each piece is compared with its text as it is made. */
  checks: boolean;
  /** For audio already made: what the comparison found. */
  check: SpeechCheck | null;
  exceedsCap: boolean;
}

export interface CostEstimate {
  /** The most it should cost; spend-cap checks use this. */
  usd: number;
  /** What it will probably cost, where the work varies (a merge); absent when usd is the whole story. */
  likelyUsd?: number;
  inputTokens: number;
  outputTokens: number;
  calls: number;
  /** Cost already spent plus this estimate would pass the cap. */
  exceedsCap: boolean;
}

/* ------------------------------------------------------------------ */
/* Config                                                              */
/* ------------------------------------------------------------------ */

export const PROVIDER_IDS = ['anthropic', 'openai', 'gemini', 'xai'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI or compatible',
  gemini: 'Google Gemini',
  xai: 'xAI Grok',
};

export interface ProviderStatus {
  id: ProviderId;
  label: string;
  configured: boolean;
  defaultModel: string;
  baseUrl?: string;
}

export interface ConfigStatus {
  /** SkAIWriter's version, for About. */
  version: string;
  projectsDir: string;
  providers: ProviderStatus[];
  webSearchConfigured: boolean;
  /** The search service fact-checking will use, or null when none has a key. */
  webSearchProvider: string | null;
  ttsConfigured: boolean;
  /** The voice service read-aloud will use, or null when none has a key. */
  ttsProvider: string | null;
}

/** Config keys the Config screen may write to .env. */
export const CONFIG_KEYS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_DEFAULT_MODEL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_DEFAULT_MODEL',
  'GEMINI_API_KEY',
  'GEMINI_DEFAULT_MODEL',
  'XAI_API_KEY',
  'XAI_BASE_URL',
  'XAI_DEFAULT_MODEL',
  'BRAVE_SEARCH_API_KEY',
  'ELEVENLABS_API_KEY',
  'ELEVENLABS_VOICE_ID',
  'ELEVENLABS_MODEL',
  'OPENAI_TTS_VOICE',
  'OPENAI_TTS_MODEL',
] as const;
export type ConfigKey = (typeof CONFIG_KEYS)[number];

export const ConfigUpdateSchema = z.object(
  Object.fromEntries(CONFIG_KEYS.map((k) => [k, z.string().optional()])) as Record<
    ConfigKey,
    z.ZodOptional<z.ZodString>
  >,
);
export type ConfigUpdate = z.infer<typeof ConfigUpdateSchema>;

/* ------------------------------------------------------------------ */
/* Diffs                                                               */
/* ------------------------------------------------------------------ */

export interface DiffPart {
  value: string;
  added?: boolean;
  removed?: boolean;
}
export * from './api.js';
export * from './images.js';
export * from './cover.js';
export * from './sequel.js';
export * from './merge.js';
export * from './draftNames.js';
export * from './words.js';
export * from './passages.js';
