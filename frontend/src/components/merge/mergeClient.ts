import type { MergeActionRequest, MergeChangeText, MergeEstimate, MergeRecord, MergeReviewPatch } from '@skai/shared';
import { api } from '../../api/client';

/**
 * Everything the merge page asks of the backend. The page takes it as a prop, so its tests drive
 * it with sample records and a stub, with no server.
 */
export interface MergeClient {
  act: (req: MergeActionRequest) => Promise<MergeRecord>;
  estimate: (req: Pick<MergeActionRequest, 'action' | 'intentIds' | 'parameters'>) => Promise<MergeEstimate>;
  change: (path: string) => Promise<MergeChangeText>;
  /** Keep what the author decided in the review. */
  review: (patch: MergeReviewPatch) => Promise<MergeRecord>;
  setIntentDropped: (intentId: string, dropped: boolean) => Promise<unknown>;
  /** Keep what the author typed in a draft or sauce file, as an intent. */
  saveEdit: (path: string, text: string) => Promise<unknown>;
}

export function mergeClient(pid: string): MergeClient {
  return {
    act: (req) => api.mergeAction(pid, req),
    estimate: (req) => api.mergeEstimate(pid, req),
    change: (path) => api.mergeChange(pid, path),
    review: (patch) => api.mergeReview(pid, patch),
    setIntentDropped: (id, dropped) => api.dropIntent(pid, id, dropped),
    saveEdit: (path, text) => api.saveFile(pid, path, text),
  };
}
