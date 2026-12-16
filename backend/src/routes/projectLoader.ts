import { decodeProjectId } from '@skai/shared';
import type { ProjectStore } from '../projects/projectStore';
import type { Workspace } from '../projects/workspace';
import { NotFoundError } from './errors';

/** Turns the base64url project id in a URL into its store, or a 404. */
export function projectLoader(workspace: Workspace): (pid: string) => Promise<ProjectStore> {
  return async (pid) => {
    const id = decodeProjectId(pid);
    if (!(await workspace.isProject(id))) throw new NotFoundError(`No project "${id}"`);
    return workspace.project(id);
  };
}
