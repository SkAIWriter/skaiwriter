import { wordCount, type ProjectOverview } from '@skai/shared';
import { joinPath } from '../storage/types';
import { latestBuilds } from '../build/pdfBuild';
import { coverSummary } from '../build/cover';
import { ebookInfo } from '../build/ebook';
import { bookAudioFile } from '../producer/speech';
import { VERSION_IMAGES, versionDir } from './folders';
import { readPublished } from './publication';
import type { ProjectStore } from './projectStore';

/** What the project's home page shows beside the merge record: the size of the published draft, and which outputs exist for the latest version. */
export async function projectOverview(store: ProjectStore): Promise<ProjectOverview> {
  const draft = await readPublished(store);
  const texts = Object.values(draft.files);
  const pictures = draft.version ? (await store.listFiles(joinPath(versionDir(draft.version), VERSION_IMAGES)).catch(() => [])).length : 0;

  const builds = await latestBuilds(store);
  const pdfs = Object.entries(builds.builds)
    .filter(([slug, b]) => b.status === 'ready' && b.rounds.length > 0 && !builds.outdated.includes(slug))
    .map(([profile, b]) => ({ profile, name: b.profileName, pages: b.rounds.at(-1)?.pages ?? 0 }));
  const covers = await coverSummary(store);
  const ebook = await ebookInfo(store);
  const audio = draft.version > 0 && (await bookAudioFile(store, draft.version)) !== null;

  return {
    version: draft.version,
    chapters: texts.length,
    words: texts.reduce((sum, t) => sum + wordCount(t), 0),
    pictures,
    lastWorkedAt: await store.lastAuthorInputAt(),
    outputs: { pdfs, pdfsOutdated: builds.outdated.length > 0, covers: covers.count, currentCover: covers.current, ebookProblem: ebook.problem, audio },
  };
}
