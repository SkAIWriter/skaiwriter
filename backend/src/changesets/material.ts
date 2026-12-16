import { renderFiles, type FileMap } from '../projects/content';

/**
 * The project material every agent in a merge step works from: the change-set header
 * (fields, authorizations, kept text, intents, review comments), sauce, and the draft.
 * It goes in front of each agent's role as `context`, byte for byte the same for every
 * call in the step, so the provider's prompt cache serves it after the first call. What
 * varies per call (the task, a candidate chapter, the files changed so far) goes in the
 * brief. Keep this deterministic: same inputs, same bytes.
 */
export function mergeMaterial(header: string, sauce: FileMap, draft: FileMap, draftLabel: string): string {
  return [header, renderFiles('Sauce', sauce), renderFiles(draftLabel, draft)].filter(Boolean).join('\n\n');
}
