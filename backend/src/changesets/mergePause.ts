import type { MergePause } from '@skai/shared';
import { BudgetExceededError } from '../agents/runner';
import { httpStatusOf, LlmConnectionError, ProviderNotConfiguredError } from '../providers/llm/types';

/** A stage stopped for a reason the author or a fix outside the app must settle (spec §10.4). */
export class MergePauseSignal extends Error {
  constructor(readonly pause: Omit<MergePause, 'at'>) {
    super(pause.text);
  }
}

/** The HTTP status a provider SDK put on its error, if any. */
/**
 * Why the merge stopped, by who has to act (spec §10.4): a service that needs a fix outside the
 * app (funds, a refused key, a provider that keeps failing), a connection that keeps dropping,
 * the spend cap, or something unexpected. Every one is a pause the merge resumes from.
 */
export function pauseFor(err: unknown, step = ''): Omit<MergePause, 'at'> {
  if (err instanceof MergePauseSignal) return err.pause;
  const message = err instanceof Error ? err.message : String(err);
  if (err instanceof BudgetExceededError) {
    return { code: 'budget', owner: 'author', text: "The project's spend cap is reached. Raise the cap in the project settings, then resume.", detail: message };
  }
  if (err instanceof ProviderNotConfiguredError) {
    return { code: 'service', owner: 'outside', text: 'A model service the merge needs has no key. Add it with the key icon (top right), then resume.', detail: message };
  }
  const status = httpStatusOf(err);
  // Anthropic answers an account over its own spend limit with a 400: "You have reached your
  // specified API usage limits" (Project N, 2026-12-13, shown as "Something unexpected").
  if (status === 402 || /credit|billing|quota|insufficient|funds|usage limit|spend(ing)? limit/i.test(message)) {
    return { code: 'service', owner: 'outside', text: "A model service says the account is out of funds or over its quota. Top it up with the provider, then resume.", detail: message };
  }
  if (status === 401 || status === 403) {
    return { code: 'service', owner: 'outside', text: 'A model service refused its key. Check the key with the key icon (top right), then resume.', detail: message };
  }
  if (status === 429 || (status !== null && status >= 500)) {
    return { code: 'service', owner: 'outside', text: 'A model service keeps failing or is overloaded. Resume in a few minutes.', detail: message };
  }
  if (err instanceof LlmConnectionError) {
    return { code: 'connection', owner: 'outside', text: 'The connection to a model service kept dropping, even after a retry. If the computer slept (a closed laptop lid sleeps it, even with SkAIWriter running) or lost its network, resume once it is awake and online; finished work is kept.', detail: message };
  }
  return { code: 'failed', owner: 'author', text: 'Something unexpected stopped the merge. Resume to try that stage again, or talk it over with the Producer.', detail: step ? `At “${step}”: ${message}` : message };
}

/**
 * The failure is one only a fix outside the app ends: no funds, a refused key, a service that is
 * down, a connection that keeps dropping. A stage that carries on past one agent's failure must
 * not carry on past these when the agent is one the merge needs: the work would be recorded as
 * failed and never tried again, though resuming after the fix would have done it. On review
 * (2026-12-06) a provider out of funds during the sauce edits left every edit as a finding, and
 * the resumed merge drafted against sauce that was never updated.
 */
export function needsOutsideFix(err: unknown): boolean {
  return pauseFor(err).owner === 'outside';
}
