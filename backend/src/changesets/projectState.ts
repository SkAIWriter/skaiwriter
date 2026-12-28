import { missingRequiredFields, type ProjectState } from '@skai/shared';
import { excludedFiles } from '../projects/publication';
import type { ProjectStore } from '../projects/projectStore';
import { costSummary } from '../trace/tracer';
import { mergeRecord } from './mergeRecord';
import { readPending } from './service';

/** Everything the project view shows about the project, with "Merge your changes" decided in one place (mergeRecord.ts). */
export async function projectState(store: ProjectStore): Promise<ProjectState> {
  const meta = await store.readMeta();
  const changeSet = await readPending(store);
  const latestVersion = await store.latestVersion();
  return {
    id: store.projectId,
    meta,
    missingFields: missingRequiredFields(meta),
    latestVersion,
    excludedFiles: await excludedFiles(store, meta, latestVersion),
    cost: await costSummary(store, meta),
    changeSet,
    merge: await mergeRecord(store, changeSet),
  };
}
