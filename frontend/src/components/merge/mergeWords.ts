import { versionName, type MergeActionId, type MergeRecord, type MergeState, type PauseOwner } from '@skai/shared';

/**
 * The page's own words for "Merge your changes" (spec §10.4), keyed to the record's codes. The
 * engine writes a plain sentence beside every open-list item, so anything this table doesn't
 * know is shown in the engine's words instead: a new pause reason or action needs no page change.
 * Guidance first; facts (errors, models, tokens) one click away.
 */

/** What heads each state: what is happening, and what the author can do next. */
export const STATE_WORDS: Record<MergeState, (r: MergeRecord) => { title: string; headline: string }> = {
  not_merging: (r) => ({
    title: 'Nothing to merge',
    headline: r.latestVersion
      ? `You're up to date with ${versionName(r.latestVersion)}. Tell the Producer what you'd like next, edit a chapter, or upload something; it waits here as an intent.`
      : "Nothing is waiting yet. Tell the Producer what you'd like, or upload something; it waits here as an intent.",
  }),
  configuring: (r) => ({
    title: 'Ready to merge',
    headline: `${r.waitingIntentIds.length} intent${r.waitingIntentIds.length === 1 ? '' : 's'} can become ${versionName(r.latestVersion + 1)}. Choose which to include, set how the merge runs, and start it. Nothing in your project changes until you accept the result.`,
  }),
  running: () => ({
    title: 'Merging',
    headline: "The agents are working. You can leave this page and keep talking to the Producer; anything new waits for the next merge. Nothing in your project changes until you accept.",
  }),
  paused: (r) => ({
    title: r.reason ? (REASON_TITLES[r.reason.code] ?? 'The merge is paused') : 'The merge is paused',
    headline: r.reason?.owner === 'outside' ? 'This needs a fix outside SkAIWriter. Nothing is lost: the merge goes on from where it stopped when you resume it.' : 'It waits for you. Nothing is lost: the merge goes on from where it stopped when you resume it.',
  }),
  approving: (r) => ({
    title: 'Ready for your approval',
    headline: `The merge has finished. Read what happened, then accept it as ${versionName(r.latestVersion + 1)}, merge again with more to say, or abandon it. Nothing has changed in your project yet.`,
  }),
};

/** A title for each pause reason the page knows; any other code uses the generic title and the engine's sentence. */
export const REASON_TITLES: Partial<Record<string, string>> = {
  author_paused: 'You paused the merge',
  service: 'A model service needs attention',
  connection: 'The connection keeps dropping',
  budget: 'The merge reached its budget',
  missing_fields: 'The project needs a few fields first',
  producer_decision: 'The Producer needs your decision',
  failed: 'Something unexpected stopped the merge',
};

export const OWNER_WORDS: Record<PauseOwner, string> = {
  author: 'Waiting on you',
  outside: 'Waiting on a fix outside the app',
};

/** Each action's label and what it does; an action the table doesn't know is offered under its id. */
export const ACTION_WORDS: Record<MergeActionId, { label: string; detail: string }> = {
  start: { label: 'Start the merge', detail: 'The agents work through the chosen intents round by round, then wait for you.' },
  pause: { label: 'Pause', detail: 'Stops at the end of the stage in progress. Resuming goes on from there and pays nothing again.' },
  resume: { label: 'Resume', detail: 'Goes on from the last stage it finished.' },
  abandon: { label: 'Abandon the merge', detail: "Puts the agents' work away (a copy is archived). Your intents stay, ready for another merge." },
  accept: { label: 'Accept…', detail: 'Review the changes, untick any you don\'t want, and save the new version.' },
  merge_again: { label: 'Merge again…', detail: 'More rounds on the same intents, with your comments, answers or the Producer\'s recommendations.' },
};

export function actionWords(id: string): { label: string; detail: string } {
  return id in ACTION_WORDS ? ACTION_WORDS[id as MergeActionId] : { label: id.replace(/_/g, ' '), detail: '' };
}

export function duration(seconds: number): string {
  if (seconds < 60) return `${Math.round(seconds)} s`;
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
