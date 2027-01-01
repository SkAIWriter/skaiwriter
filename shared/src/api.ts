/**
 * The HTTP contract between the backend and the UI. Every response shape the UI
 * reads is defined here once; the backend returns these types and the UI imports them.
 */
import type { ChangeSet, ChatMessage, CostEstimate, CostSummary, Intent, MissingField, ProjectMeta, ProviderId, SpeechEstimate } from './index.js';
import type { ImageRecord, ImageShape } from './images.js';
import type { MergeRecord } from './merge.js';
import type { CoverArtChoice, CoverSettings, CoverVersion } from './cover.js';

export interface ProjectState {
  id: string;
  meta: ProjectMeta;
  missingFields: MissingField[];
  latestVersion: number;
  cost: CostSummary;
  /** Files of the latest draft the author excluded from publication, in book order. */
  excludedFiles: string[];
  changeSet: ChangeSet | null;
  /** "Merge your changes" (spec §10.4): the one merge and what the author can do, decided on the backend. */
  merge: MergeRecord;
}

export const AGENT_ROLES = ['producer', 'drafter', 'candidate', 'keeper', 'critic', 'simulator', 'designer', 'partner'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export interface RegressionStatus {
  cases: number;
  lastRun: { at: string; passed: number; failed: number } | null;
  /** The agent's prompt, model, parameters or coaching changed since the last run. */
  stale: boolean;
}

/** How hard a model thinks. Each provider maps these onto its own control. */
export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

/** The model parameters an agent can set; the rest of its file is its prompt and role. */
export interface AgentModelSettings {
  provider: ProviderId;
  /** Empty means the provider's default model from config. */
  model: string;
  /** Null means the provider's own default. */
  effort: Effort | null;
  maxTokens: number;
  /** Null means the provider's own default. */
  temperature: number | null;
}
export const AGENT_SETTING_KEYS = ['provider', 'model', 'effort', 'maxTokens', 'temperature'] as const;
export type AgentSettingKey = (typeof AGENT_SETTING_KEYS)[number];

/** What a provider does with each parameter, so the UI and the Producer can say so. */
export interface ProviderCapabilities {
  /** How effort is applied, e.g. "thinking level (low, medium, high, xhigh)". Empty when it is ignored. */
  effort: string;
  temperature: boolean;
  note: string;
}

export interface AgentSummary {
  name: string;
  objective: string;
  role: AgentRole;
  active: boolean;
  onIssue: 'revise' | 'escalate';
  /** What this project's agent file sets. */
  settings: AgentModelSettings;
  /** The SkAIWriter defaults for a standard agent; null for an agent made in this project. */
  defaults: AgentModelSettings | null;
  /** Settings that differ from the defaults in this project only. */
  overridden: AgentSettingKey[];
  /** The provider and model a call would use now, after defaults and fallbacks; null when none is configured. */
  resolved: { provider: ProviderId; model: string; substitutedFrom?: string } | null;
  capabilities: ProviderCapabilities;
  path: string;
  importedFrom?: string;
  coaching: string;
  regression: RegressionStatus;
  /** The author can switch it off: merges run without it. */
  canSwitchOff: boolean;
  /** The author added it, so it can be removed; standard agents are switched off instead. */
  canRemove: boolean;
}

export interface RegressionResult {
  caseId: string;
  pass: boolean;
  reason: string;
}

export interface RegressionRun {
  at: string;
  /** Hash of the agent file and its coaching when the run happened. */
  fingerprint: string;
  results: RegressionResult[];
}

export interface ViewpointWithheld {
  events: number;
  otherCharacterFiles: number;
  otherBeliefs: number;
  workFiles: number;
}

export interface ViewpointAnswer {
  answer: string;
  gaps: string[];
  path: string;
  withheld: ViewpointWithheld;
  known: { events: number; personal: number; world: number; realWorld: number };
}

export type CanvasEditMode = 'intent' | 'direct' | 'read-only';

export interface CanvasFile {
  path: string;
  content: string;
  editMode: CanvasEditMode;
  /** The author's unmerged canvas edit of this file, if any. */
  pendingEdit: string | null;
  /** Whether this file is published; null when that isn't a question (only the latest draft is published). */
  inPublication: boolean | null;
}

/** A new draft candidate, as the author describes it. Empty provider or model means the defaults. */
export interface NewCandidate {
  name: string;
  /** How it writes, in the author's words: what it reaches for that the others don't. */
  stance: string;
  provider: ProviderId;
  model: string;
}

export interface ChatTurn {
  author: ChatMessage;
  producer: ChatMessage;
  intents: Intent[];
  requestMerge: boolean;
  coached: string[];
  createdAgents: string[];
  authorized: string[];
  /** Agent setting changes made in this turn, and any that could not be made, with why. */
  settingsApplied: string[];
  settingsRejected: string[];
}

/** Work that runs in the background: a merge, the whole book read aloud, format research. */
export const JOB_KINDS = ['merge', 'book-audio', 'format-research', 'pdf-build', 'cover', 'sequel'] as const;
export type JobKind = (typeof JOB_KINDS)[number];
export type JobStatus = 'running' | 'done' | 'failed' | 'cancelled';

/** A model call in flight right now. */
export interface ActiveCall {
  agent: string;
  purpose: string;
  /** provider/model */
  model: string;
  since: string;
}

export interface BackgroundJob {
  id: string;
  kind: JobKind;
  /** e.g. "Merge" or "The whole book, read aloud" */
  label: string;
  /** e.g. "v0003 in sage" */
  detail: string;
  status: JobStatus;
  /** What it is doing now, in plain words. */
  step: string;
  startedAt: string;
  endedAt: string | null;
  /** Progress, when the work has countable parts. */
  done: number | null;
  total: number | null;
  /** Model calls finished so far, and those in flight. */
  calls: number;
  active: ActiveCall[];
  cancellable: boolean;
  /** Cancel was asked for; calls in flight are being stopped. */
  cancelling: boolean;
  /** A file the work produced, e.g. the book's audio under assistant/audio/. */
  path: string | null;
  error: string | null;
}

export interface AgentSettingChange {
  setting: AgentSettingKey;
  /** The new value as text; empty resets it to the default. */
  value: string;
}

export interface AgentSettingsResult {
  applied: string[];
  rejected: string[];
}

/* Project ids are workspace paths with slashes, so URLs carry them base64url-encoded.
   Written without Buffer or btoa so the backend and the browser share one implementation. */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function utf8(s: string): number[] {
  const out: number[] = [];
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function fromUtf8(bytes: number[]): string {
  let s = '';
  for (let i = 0; i < bytes.length; ) {
    const b = bytes[i] ?? 0;
    const n = b < 0x80 ? 1 : b < 0xe0 ? 2 : b < 0xf0 ? 3 : 4;
    let c = n === 1 ? b : b & (0xff >> (n + 1));
    for (let k = 1; k < n; k++) c = (c << 6) | ((bytes[i + k] ?? 0) & 63);
    s += String.fromCodePoint(c);
    i += n;
  }
  return s;
}

export function encodeProjectId(id: string): string {
  const bytes = utf8(id);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const [a = 0, b = 0, c = 0] = bytes.slice(i, i + 3);
    const n = (a << 16) | (b << 8) | c;
    const chars = [B64[n >> 18], B64[(n >> 12) & 63], B64[(n >> 6) & 63], B64[n & 63]];
    out += chars.slice(0, Math.min(4, bytes.length - i + 1)).join('');
  }
  return out;
}

export function decodeProjectId(pid: string): string {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const ch of pid) {
    const v = B64.indexOf(ch);
    if (v < 0) continue;
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return fromUtf8(bytes);
}

/**
 * A PDF build profile: the author's description of how the PDF should look, under a name
 * ("Children's book", "Printable draft"). Every project starts with the default set.
 */
export interface PdfProfile {
  /** File name in assistant/pdf-profiles/, without .md. */
  slug: string;
  name: string;
  description: string;
}

/** One review of a laid-out PDF against its profile and the author's notes. */
export interface PdfRound {
  n: number;
  /** Why this round ran: the first layout, the reviewer's fixes, or the author's note. */
  reason: string;
  /** The PDF in the version folder. */
  file: string;
  pages: number;
  /** Page numbers the reviewer looked at. */
  reviewed: number[];
  matches: boolean;
  /** What the designer will fix in the next layout. */
  problems: string[];
  /**
   * What only the author can settle: a choice the profile leaves open or makes impossible, or
   * something in the book itself (a picture, the words). Never sent back for another round;
   * the author takes it to the Producer.
   */
  forAuthor: string[];
  /** Boxes whose type the printer made smaller so their text fits (`--fit-min`), in plain words. */
  fitted: string[];
  /** Text the printer shared out over pages (`--split`) and blank pages it added (`--page-side`), in plain words. */
  arranged: string[];
  notes: string;
  /** What the designer understood the author to want, in plain words, for the author to confirm. */
  understood: string;
  /** Draft files left out of this PDF, because the author asked. */
  leftOut: string[];
  /** Draft files the author had excluded from publication when it was printed. */
  excluded: string[];
  /** Sheets the book pages were put on, two pages a side; 0 when each page is its own PDF page. */
  sheets: number;
  /** How to print, cut or fold the sheets, in plain words; empty when there are no sheets. */
  howToPrint: string;
}

/** A profile built for one version: every round so far, and the author's notes. */
export interface PdfBuild {
  version: number;
  profile: string;
  profileName: string;
  status: 'running' | 'ready' | 'failed';
  error?: string;
  rounds: PdfRound[];
  authorNotes: { at: string; text: string }[];
  updatedAt: string;
}

export interface PdfBuildsState {
  version: number;
  profiles: PdfProfile[];
  /** Builds of the latest version, by profile slug. */
  builds: Record<string, PdfBuild>;
  /** Profiles whose PDF was printed before the author changed which files are published. */
  outdated: string[];
  /** What one run costs at most, per profile slug. */
  estimates: Record<string, CostEstimate>;
  /** Why nothing can be built yet (no version, missing fields), or null. */
  blocked: string | null;
}

/** The authorship report of one version, and whether the recorded history still checks out. */
export interface AuthorshipReport {
  version: number;
  /** The report file in the version folder. */
  path: string;
  /** Problems found re-hashing the recorded files and the provenance chain; empty when all match. */
  integrityProblems: string[];
  /** Versions whose provenance was rebuilt after the fact from older change-sets. */
  reconstructed: number[];
}

/* ---------- Search (spec §10.12) ---------- */

/** Where a found file belongs, in the order the results are shown. */
export const SEARCH_GROUPS = ['draft', 'sauce', 'notes', 'other', 'older'] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

/** One place the words were found, with a little of the text either side. */
export interface SearchHit {
  /** Where the found words start in the file's text, so the editor can go there. */
  from: number;
  before: string;
  /** The words exactly as the file has them. */
  text: string;
  after: string;
}

export interface SearchFile {
  path: string;
  group: SearchGroup;
  /** The file's name without its folder, or, for something the author said, its first words. */
  name: string;
  /** When the author gave it, for notes; null for other files. */
  at: string | null;
  /** The version, for a draft file. */
  version: number | null;
  /** Every place in the file; `hits` holds the first of them. Zero when only the name matches. */
  total: number;
  hits: SearchHit[];
}

/** Text typed in the browser and not yet saved, by file. The server sees it only when the page sends it. */
export type UnsavedTexts = Record<string, string>;

export interface SearchResults {
  files: SearchFile[];
  /** Every place found, in all files. */
  total: number;
}

/* ---------- Listen and edit (spec §10.1) ---------- */

/** What a listen-and-edit session of one draft file will cost before it starts. */
export interface ListenEstimate {
  path: string;
  version: number;
  passages: number;
  /** Reading the passages aloud, as read-aloud prices it (free where already made). */
  narration: SpeechEstimate;
  /** The realtime model's rough price per minute of conversation, or null when unpriced. */
  conversationUsdPerMinute: number | null;
  /** "provider/model" of the realtime model. */
  model: string;
  defaultLimitUsd: number;
}

export interface ListenStartRequest {
  path: string;
  /** The browser's WebRTC offer. */
  sdp: string;
  limitUsd: number;
}

export interface ListenStarted {
  sessionId: string;
  /** The answer to the browser's offer. */
  sdp: string;
  /** The passages as narration reads them, in order. */
  passages: string[];
  state: ListenState;
}

export interface ListenNote {
  intentId: string;
  /** From 1. */
  passage: number;
  summary: string;
  /** What the author said, as transcribed. */
  heard: string;
}

export interface ListenAnswer {
  passage: number;
  question: string;
  answer: string;
}

/** The author's buttons in a session; the voice model makes the same moves. */
export const LISTEN_ACTIONS = ['continue', 'repeat', 'back', 'pause', 'end'] as const;
export type ListenAction = (typeof LISTEN_ACTIONS)[number];

/** What the browser reports about narration. */
export const NARRATION_EVENTS = ['started', 'finished', 'paused'] as const;
export type NarrationEvent = (typeof NARRATION_EVENTS)[number];

export const LISTEN_END_REASONS = ['author', 'limit', 'cap', 'idle', 'version', 'error', 'disconnected'] as const;
export type ListenEndReason = (typeof LISTEN_END_REASONS)[number];

/** What narration should do; `seq` grows with each command, so the page acts on each once. */
export interface ListenCommand {
  seq: number;
  action: 'play' | 'resume' | 'pause';
  /** From 1. */
  passage: number;
}

export interface ListenState {
  sessionId: string;
  path: string;
  version: number;
  status: 'live' | 'ended';
  endedReason?: ListenEndReason;
  endedMessage?: string;
  /** The passage narration is on, from 1. */
  passage: number;
  passages: number;
  notes: ListenNote[];
  answers: ListenAnswer[];
  /** A question being looked up right now. */
  checking: string | null;
  /** What the voice last said, as text. */
  lastSaid: string;
  costUsd: number;
  limitUsd: number;
  unpriced: boolean;
  command: ListenCommand | null;
}

/* ------------------------------------------------------------------ */
/* Pictures (spec §10.2)                                               */
/* ------------------------------------------------------------------ */

/** An image model the author can pick, with what one picture is expected to cost. */
export interface ImageModelOption {
  /** "provider/model". */
  id: string;
  label: string;
  /** What it is good at, in a few words. */
  note: string;
  /** About what one picture costs, from the price table; null when unpriced. */
  estimateUsd: number | null;
  /** How many earlier pictures it can take as references. */
  maxReferences: number;
}

/** One picture of the project, as listed in the picture dialog. */
export interface ImageSummary {
  id: string;
  caption: string;
  chosen: number | null;
  attempts: number;
}

/** Everything the picture dialog needs: the art style, the models that have keys, and the project's pictures. */
export interface ImageStudio {
  style: string;
  models: ImageModelOption[];
  /** The model picked by default: Gemini's when it has a key. */
  defaultModel: string | null;
  images: ImageSummary[];
  /** Spent so far and the cap, so the dialog can warn before a picture passes it. */
  spentUsd: number;
  capUsd: number;
}

/* ---------- Covers (spec §10.5) ---------- */

export interface CoverStudio {
  /** The author's last size, words and design, to start the dialog from. */
  settings: CoverSettings;
  /** Cover versions, newest first. */
  versions: CoverVersion[];
  /** The version the author uses: the newest unless they picked another. */
  current: number | null;
  /** A run in progress or the last one that failed; null when the last run made a version. `hasArt`: the run painted its art before it stopped, and keeping it costs nothing. */
  run: { status: 'running' | 'failed'; error?: string; startedAt: string; hasArt: boolean } | null;
  models: ImageModelOption[];
  defaultModel: string | null;
  /** The book's pictures, to send as references. */
  pictures: ImageSummary[];
  /** The book's art style is set. */
  hasStyle: boolean;
  /** Page counts of the latest version's PDF builds, to size the spine. */
  pageCounts: { label: string; pages: number }[];
  /** What a run costs at most: keeping the art, or new art from each model. */
  estimates: { keep: CostEstimate; new: Record<string, CostEstimate> };
  /** The covers' words start from the working title. */
  workingTitle: string;
}

export interface CoverRunRequest extends CoverSettings {
  /** Paint new art, or keep the art of `from` (with no `from`, the art a failed run painted, so it is never paid for twice). */
  art: CoverArtChoice;
  /** The cover version to start from: its art (when kept) and its type. */
  from: number | null;
  /** What to change, in the author's words. */
  note: string;
  confirmed: true;
}

export interface ImageGenerateRequest {
  /** Absent for a new picture, which then needs a caption. */
  id?: string;
  caption?: string;
  prompt: string;
  model: string;
  shape: ImageShape;
  references: string[];
  /** The author saw the cost and clicked. */
  confirmed: true;
}

export interface ImageChoice {
  record: ImageRecord;
  /** Set when the choice was added to the change-set (the picture is already in the draft or a proposal). */
  intentId: string | null;
}

/** The ebook of the latest version (spec §10.6): a reflowable EPUB 3, made on request for nothing. */
export interface EbookInfo {
  version: number;
  title: string;
  /** From the cover's words; empty when there is no author name yet. */
  author: string;
  language: string;
  /** Each draft file in reading order, with the title it has in the table of contents. */
  chapters: { file: string; title: string }[];
  pictures: number;
  /** The cover version whose front is the ebook cover, or null. */
  cover: number | null;
  fileName: string;
  /** Why there is nothing to make yet, or null. */
  problem: string | null;
}


/* ------------------------------------------------------------------ */
/* Saving to GitHub (spec §13)                                         */
/* ------------------------------------------------------------------ */

/**
 * Where a project stands against GitHub. Saving is a click; this only reports.
 * - `local-only`: never saved to GitHub, so this computer has the only copy.
 * - `behind`: GitHub is behind this computer.
 * - `saved`: GitHub has everything this computer has.
 * - `newer`: GitHub has a save this computer lacks (from another computer).
 * - `unreachable`: GitHub could not be asked, and this computer has changes it may lack.
 * - `signed-out`: saved to GitHub before, but nobody is signed in to check or save.
 * - `unavailable`: projects are not in a folder on this computer, so there is nothing to save.
 */
/** The `code` of an error that means no model provider has a key: the page asks for one and retries. */
export const MODEL_KEY_NEEDED = 'model-key-needed';

export const GITHUB_SAVE_STATES = ['local-only', 'behind', 'saved', 'newer', 'unreachable', 'signed-out', 'unavailable'] as const;
export type GitHubSaveState = (typeof GITHUB_SAVE_STATES)[number];

export interface GitHubProjectStatus {
  state: GitHubSaveState;
  /** What the flag says, decided on the backend. */
  message: string;
  /** The repository's page on GitHub, once the project has one. */
  repoUrl: string | null;
  /** Files added, changed or removed since the last save. */
  changedFiles: number;
  /** When GitHub last received a save from this computer. */
  savedAt: string | null;
  /** A repository name for the first save, made from the project's name. */
  suggestedRepoName: string;
  /** Whether a save can be made now, and why not. */
  canSave: boolean;
  cannotSaveReason: string | null;
  /** This computer has work GitHub lacks: changed files, or saves not sent. Getting the latest would then set it aside (in a snapshot). */
  localWork: boolean;
  /** Whether the latest can be got from GitHub now, and why not. */
  canGetLatest: boolean;
  cannotGetLatestReason: string | null;
}

/** The project's home page: where the work stands, what has been made, what it cost (the cost itself is on ProjectState). */
export interface ProjectOverview {
  version: number;
  /** Files of the latest draft that are included in publication. */
  chapters: number;
  /** Words in those files, counted with wordCount. */
  words: number;
  /** Pictures in the latest version. */
  pictures: number;
  /** When the author last added anything, or null. */
  lastWorkedAt: string | null;
  outputs: {
    /** Finished PDF builds of the latest version. */
    pdfs: { profile: string; name: string; pages: number }[];
    /** Cover versions made, and the one in use. */
    covers: number;
    /** A PDF was made before the author changed which files are published, so it isn't listed. */
    pdfsOutdated: boolean;
    currentCover: number | null;
    /** The ebook is made on request; why it can't be yet, or null when it can. */
    ebookProblem: string | null;
    /** The whole book has been read aloud for the latest version. */
    audio: boolean;
  };
}

export interface GitHubGetLatestResult {
  status: GitHubProjectStatus;
  /** The snapshot this computer's own work was kept in, when it had any. */
  snapshot: string | null;
}

export interface GitHubSignIn {
  /** The code the user types at `verificationUri`. */
  userCode: string;
  verificationUri: string;
  expiresAt: string;
}

export interface GitHubAccountState {
  signedIn: boolean;
  login: string | null;
  /** A sign-in waiting for the user to enter the code on GitHub. */
  pending: GitHubSignIn | null;
  /** Why the last sign-in did not finish, if it didn't. */
  error: string | null;
}

export interface GitHubOwnerOption {
  login: string;
  kind: 'user' | 'org';
}

export interface GitHubSaveResult {
  status: GitHubProjectStatus;
  /** False when nothing had changed since the last save. */
  committed: boolean;
  /** Files left out because they are too large for GitHub. */
  skipped: string[];
}

/** Licences a public project can carry, offered on its first save to GitHub (written once, as LICENSE). */
export const SHARE_LICENCES = [
  {
    id: 'cc-by-nc-nd-4.0',
    label: 'CC BY-NC-ND 4.0',
    summary: 'Others may share it with credit, but not sell it or change it',
    name: 'Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International',
    url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/',
  },
  {
    id: 'cc-by-4.0',
    label: 'CC BY 4.0',
    summary: 'Others may share and adapt it, even commercially, with credit',
    name: 'Creative Commons Attribution 4.0 International',
    url: 'https://creativecommons.org/licenses/by/4.0/',
  },
] as const;
export type ShareLicenceId = (typeof SHARE_LICENCES)[number]['id'];

/** The first save of a project to GitHub: where it goes, and for a public one, its licence. */
export interface GitHubFirstSave {
  owner: string;
  repoName: string;
  isPrivate: boolean;
  /** Null: no licence, all rights reserved. */
  licence: ShareLicenceId | null;
}

/** A project anyone can open from GitHub to try SkAIWriter. */
export interface GitHubExample {
  name: string;
  description: string;
  url: string;
  /** The project already opened from it in this workspace, if any. */
  openedAs: string | null;
}

export interface GitHubRepoOption {
  fullName: string;
  url: string;
  isPrivate: boolean;
  updatedAt: string;
}
