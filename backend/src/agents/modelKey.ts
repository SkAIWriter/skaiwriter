import { resolveModel } from '../providers/llm/registry';

/**
 * Throw `NoModelKeyError` when no provider has a key. A step that needs a model calls this first,
 * before it records the author's input or starts a job, so the page can ask for a key and retry
 * the step without recording anything twice. It asks the registry what any agent would get.
 */
export function requireModelKey(): void {
  resolveModel('anthropic', '');
}
