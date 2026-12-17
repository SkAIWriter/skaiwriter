import { versionName, wordCount, type ProjectOverview } from '@skai/shared';
import { joinPath } from '../storage/types';
import { latestBuilds } from '../build/pdfBuild';
import { coverSummary } from '../build/cover';
import { ebookInfo } from '../build/ebook';
import { readDraft } from './content';
import { AUDIO_DIR, AUTHOR_DIR, VERSION_IMAGES, versionDir } from './folders';
import type { ProjectStore } from './projectStore';

/** What the project's home page shows: the draft's size, what waits, and which outputs exist for the latest version. */
export async function projectOverview(store: ProjectStore): Promise<ProjectOverview> {
  const draft = await readDraft(store);
  const texts = Object.values(draft.files);
  const pictures = draft.version ? (await store.listFiles(joinPath(versionDir(draft.version), VERSION_IMAGES)).catch(() => [])).length : 0;

  const builds = await latestBuilds(store);
  const pdfs = Object.entries(builds.builds)
    .filter(([, b]) => b.status === 'ready' && b.rounds.length > 0)
    .map(([profile, b]) => ({ profile, name: b.profileName, pages: b.rounds.at(-1)?.pages ?? 0 }));
  const covers = await coverSummary(store);
  const ebook = await ebookInfo(store);
  // A whole-book reading is saved under a name that carries the version (bookText in producer/speech).
  const version = draft.version ? versionName(draft.version) : null;
  const audio = version !== null && (await store.listFiles(AUDIO_DIR).catch(() => [])).some((f) => (f.split('/').pop() ?? '').includes(`-${version}-`));

  const pendingIntents = await store.pendingIntentCount();
  const chatted = (await store.listFiles(joinPath(AUTHOR_DIR, 'chat')).catch(() => [])).length > 0;
  const nextStep = pendingIntents > 0 ? 'merge' : draft.version ? 'edit-or-output' : chatted ? 'keep-talking' : 'start';

  return {
    version: draft.version,
    chapters: texts.length,
    words: texts.reduce((sum, t) => sum + wordCount(t), 0),
    pictures,
    pendingIntents,
    nextStep,
    lastWorkedAt: await store.lastAuthorInputAt(),
    outputs: { pdfs, covers: covers.count, currentCover: covers.current, ebookProblem: ebook.problem, audio },
  };
}
