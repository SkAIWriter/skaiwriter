import { ChangeSetError, isMerging } from '../changesets/service';
import { isListening } from '../producer/listen';
import { listJobs } from './jobs';
import type { ProjectStore } from './projectStore';
import type { Workspace } from './workspace';

/**
 * Rename a project. Its id is its path, so work that holds the old id (a merge, a background
 * job, a listen session) must finish first, or it would write to a project that has moved.
 */
export async function renameProject(workspace: Workspace, store: ProjectStore, name: string): Promise<string> {
  const id = store.projectId;
  if (isMerging(id) || listJobs(id).some((j) => j.status === 'running')) throw new ChangeSetError('Wait for the running tasks to finish (or stop them) before renaming the project');
  if (isListening(id)) throw new ChangeSetError('End the listen session before renaming the project');
  return workspace.renameProject(id, name);
}
