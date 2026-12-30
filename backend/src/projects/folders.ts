/** The four project folders (spec §4). */
export const AUTHOR_DIR = 'author';
export const ASSISTANT_DIR = 'assistant';
export const OUTPUT_DIR = 'output';
export const TRACE_DIR = 'trace';
export const PROJECT_FOLDERS = [AUTHOR_DIR, ASSISTANT_DIR, OUTPUT_DIR, TRACE_DIR] as const;

export const PROJECT_META_FILE = 'project.json';

/**
 * Snapshots live in a fifth folder that the storage service manages and that
 * is itself left out of every snapshot (spec §4, §14.1 #4).
 */
export const SNAPSHOTS_DIR = 'snapshots';

/**
 * Saving to GitHub (spec §13): git's own folder, and the two files each save rewrites at the
 * project's root. They are the app's, not the author's: hidden from the file tree, and git's
 * folder is left out of snapshots.
 */
export const GIT_DIR = '.git';
export const SHARE_README = 'README.md';
export const SHARE_IGNORE = '.gitignore';
/** Written once, on a public project's first save, when the author chooses a licence. */
export const SHARE_LICENSE = 'LICENSE';
export const SHARE_FILES = [SHARE_README, SHARE_IGNORE, SHARE_LICENSE] as const;
export type ShareFile = (typeof SHARE_FILES)[number];
/** Not part of the author's project as the app shows it: git's folder, the share files, and system clutter. */
export function isAppRootEntry(name: string): boolean {
  return name.startsWith('.') || (SHARE_FILES as readonly string[]).includes(name);
}

/** What a snapshot captures and a restore replaces. author/ and trace/ are append-only histories, so a restore keeps them. */
export const SNAPSHOT_CONTENTS = [PROJECT_META_FILE, ASSISTANT_DIR, OUTPUT_DIR] as const;
export const SNAPSHOT_HISTORY = [AUTHOR_DIR, TRACE_DIR] as const;

export const SAUCE_DIR = `${ASSISTANT_DIR}/sauce`;
export const AGENTS_DIR = `${ASSISTANT_DIR}/agents`;
export const COACHING_DIR = `${ASSISTANT_DIR}/coaching`;
/** Held-out regression cases. Never loaded into any agent's context (spec §8.5). */
export const REGRESSION_DIR = `${ASSISTANT_DIR}/regression`;
export const VIEWPOINTS_DIR = `${ASSISTANT_DIR}/viewpoints`;
/** A summary of each listen-and-edit session: its notes and answers (spec §10.1). */
export const LISTEN_DIR = `${ASSISTANT_DIR}/listen`;
export const AUDIO_DIR = `${ASSISTANT_DIR}/audio`;
/** Pictures: one folder per picture with its record (image.json) and every attempt (spec §10.2). */
export const IMAGES_DIR = `${ASSISTANT_DIR}/images`;
export const IMAGE_RECORD = 'image.json';
/** The project art style added to every picture prompt; the author edits it directly. */
export const IMAGE_STYLE_FILE = `${IMAGES_DIR}/style.md`;
export const RUNS_DIR = `${ASSISTANT_DIR}/runs`;
/** Chapter summaries, one per chapter text, named by the text's SHA-256 (changesets/summaries.ts). */
export const SUMMARIES_DIR = `${ASSISTANT_DIR}/summaries`;
export const CHANGESETS_DIR = `${ASSISTANT_DIR}/changesets`;
export const PENDING_CHANGESET = `${CHANGESETS_DIR}/pending.json`;
export const CHANGESET_ARCHIVE_DIR = `${CHANGESETS_DIR}/archive`;
/** The merge's saved stage results, so a paused merge resumes without paying again for finished work (spec §10.4). */
export const MERGE_WORK = `${CHANGESETS_DIR}/merge-work.json`;
/** The parameters of the last merge started, offered for the next. */
export const MERGE_PARAMETERS = `${CHANGESETS_DIR}/merge-parameters.json`;
export const PRODUCER_CHAT = `${ASSISTANT_DIR}/chat/producer.jsonl`;
/** The running summary of the chat's earlier turns, and how many messages it covers (`producer/chatHistory.ts`). */
export const CHAT_SUMMARY = `${ASSISTANT_DIR}/chat/summary.json`;
export const AUTHORIZATIONS_FILE = `${ASSISTANT_DIR}/authorizations.md`;
/** Text the author asked to keep exactly as written, one file per item. */
export const KEEP_EXACT_DIR = `${ASSISTANT_DIR}/keep-exact`;
/** How read-aloud should say names and words, as the author told the Producer. */
export const PRONUNCIATION_FILE = `${ASSISTANT_DIR}/pronunciation.yaml`;
/** PDF build profiles (spec §10.3): `<slug>.md` is the author's description, `<slug>.css` the last layout that passed review. */
export const PDF_PROFILES_DIR = `${ASSISTANT_DIR}/pdf-profiles`;
/** The state of each PDF build: `v<NNNN>-<slug>.json`. */
export const PDF_BUILDS_DIR = `${ASSISTANT_DIR}/pdf-builds`;

/** Covers (spec §10.5): the dialog's last settings, the current cover, the run in progress and every piece of art painted. */
export const COVERS_DIR = `${ASSISTANT_DIR}/covers`;
export const COVER_SETTINGS = `${COVERS_DIR}/settings.json`;
export const COVER_STATE = `${COVERS_DIR}/state.json`;
/** Art painted for covers, `<id>.<ext>` beside `<id>.json`; kept even when its run fails, so it is never paid for twice. */
export const COVER_ART_DIR = `${COVERS_DIR}/art`;

/** The book a sequel follows (spec §10.13): `book-<n>/` holds its chapters, never rewritten; beside them, what the setup worked out. */
export const PREVIOUS_DIR = `${ASSISTANT_DIR}/previous`;
export const BOOKS_FILE = `${PREVIOUS_DIR}/books.json`;
export const PREVIOUS_ENDING = `${PREVIOUS_DIR}/ending.md`;
export const PREVIOUS_RULES = `${PREVIOUS_DIR}/instructions.md`;
export const PREVIOUS_IDEAS = `${PREVIOUS_DIR}/ideas.md`;
export const PREVIOUS_LEFT_OUT = `${PREVIOUS_DIR}/left-out.md`;
/** Every fact taken from the previous book, with the passage that shows it. */
export const PREVIOUS_EVIDENCE = `${PREVIOUS_DIR}/evidence.md`;
/** The author's own writing from the previous project, for the Voice benchmark: a JSON list of texts. */
export const PREVIOUS_VOICE = `${PREVIOUS_DIR}/voice.json`;
/** A sequel's setup while it lasts: the old sauce still to judge, the judgements, and finished model calls. Removed when the author finishes it. */
export const SEQUEL_DIR = `${ASSISTANT_DIR}/sequel`;

export const SPANS_FILE = `${TRACE_DIR}/spans.jsonl`;

/** One-off secondary outputs, stamped with their source version and never updated (spec §3, §14.1 #3). */
export const DERIVED_DIR = `${OUTPUT_DIR}/derived`;

/** Cover versions, `c0001` …, each written once, apart from the book's versions. */
export const COVER_VERSIONS_DIR = `${OUTPUT_DIR}/covers`;
export const COVER_RECORD = 'cover.json';

export function coverDir(n: number): string {
  return `${COVER_VERSIONS_DIR}/c${String(n).padStart(4, '0')}`;
}

/** A version folder holds the draft and the sauce that matched it at commit. */
export const VERSION_DRAFT = 'draft';
export const VERSION_SAUCE = 'sauce';
/** The chosen picture for each image the version's draft shows, as <id>.<ext>. Kept out of draft/, which agents read as text. */
export const VERSION_IMAGES = 'images';
export const VERSION_CHANGESET = 'changeset.json';
/** Who and what made the version (changesets/provenance.ts), written once at commit. */
export const VERSION_PROVENANCE = 'provenance.json';
/** PDF builds of a version: `builds/<slug>/r<N>.pdf` and `.css`, one pair per round, each written once. */
export const VERSION_PDF_BUILDS = 'builds';
/** The readable authorship report built from the provenance records up to the version. */
export const VERSION_AUTHORSHIP = 'authorship.md';

export function versionDir(n: number): string {
  return `${OUTPUT_DIR}/v${String(n).padStart(4, '0')}`;
}

export function parseVersionDir(name: string): number | null {
  const m = /^v(\d{4,})$/.exec(name);
  return m?.[1] ? Number(m[1]) : null;
}
