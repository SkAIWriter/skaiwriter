import { ChangeSetError, isMerging } from '../changesets/service';
import { isListening } from '../producer/listen';
import { listJobs } from './jobs';
import type { ProjectStore } from './projectStore';
import type { Workspace } from './workspace';

/**
 * Rename a project. Its id is its path, so work that holds the old id (a merge, a background
 * job, a listen session) must finish first, or it would write to a project that has moved.
 *
 * The name is only the folder; the working title is a field the book uses (covers, ebook,
 * agents' briefs). With `workingTitle` the author asks for the title to follow the new name
 * (spec §3, Rename): a field change like one made in Settings, so it is recorded as their input.
 * A real rename left "Turtle in a Bowl" as the working title of a project renamed "Tortoise in a Bowl".
 */
export async function renameProject(workspace: Workspace, store: ProjectStore, name: string, workingTitle = false): Promise<string> {
  const id = store.projectId;
  if (isMerging(id) || listJobs(id).some((j) => j.status === 'running')) throw new ChangeSetError('Wait for the running tasks to finish (or stop them) before renaming the project');
  if (isListening(id)) throw new ChangeSetError('End the listen session before renaming the project');
  const path = await workspace.renameProject(id, name);
  const title = name.trim();
  if (workingTitle) {
    const moved = workspace.project(path);
    const meta = await moved.readMeta();
    if (meta.fields.workingTitle !== title) {
      meta.fields = { ...meta.fields, workingTitle: title };
      await moved.recordAuthorInput('fields', 'rename', `${JSON.stringify({ fields: meta.fields, budget: meta.budget }, null, 2)}\n`, 'json');
      await moved.writeMeta(meta);
    }
  }
  return path;
}
