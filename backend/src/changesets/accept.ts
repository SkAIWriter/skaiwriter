import type { PlannedImage } from '@skai/shared';
import { checkSpendCap } from '../agents/runner';
import { createLogger } from '../logger';
import { currentJob } from '../projects/jobs';
import { proposalImages, readImageOptional } from '../projects/pictures';
import type { ProjectStore } from '../projects/projectStore';
import { generateImage, perImageUsd } from '../producer/images';
import { imageModel, imageModels } from '../providers/image';
import { ProviderNotConfiguredError } from '../providers/llm/types';
import { loadAuthorCorpus } from '../sauce/authorVoice';
import { overlapPercent } from '../sauce/overlap';
import { decisionIntents, excludeChanges, redoFor } from './review';
import { acceptable, commitProposal, proposedDraft } from './service';

const log = createLogger('Accept');

/** Planned pictures made at once; each takes 10–60 s. */
const PICTURES_AT_ONCE = 3;

/** What planned pictures not yet made should cost, with the model that will make them. */
export async function picturesToMake(store: ProjectStore, planned: PlannedImage[], modelId: string): Promise<{ todo: PlannedImage[]; usd: number; model: string }> {
  const model = imageModel(modelId) ?? imageModels()[0];
  if (!planned.length) return { todo: [], usd: 0, model: '' };
  if (!model) throw new ProviderNotConfiguredError('Making pictures needs a Gemini or OpenAI key, set with the key icon (top right).');
  const todo: PlannedImage[] = [];
  for (const p of planned) if (!(await readImageOptional(store, p.id))?.attempts.length) todo.push(p);
  return { todo, usd: (perImageUsd(model) ?? 0) * todo.length, model: `${model.provider}/${model.model}` };
}

/**
 * The last stage of a merge (spec §10.4, §7.4): make the accepted proposal's planned pictures
 * (§10.2), then save the version. A picture already made by an earlier try is not made again,
 * so a merge paused here pays only for what is left when it resumes. `between` runs after each
 * batch of pictures, where a pause can stop it.
 */
export async function acceptStage(store: ProjectStore, between: () => Promise<void>): Promise<number> {
  const cs = await accepted(store);
  const job = currentJob();
  const { todo, usd, model } = await picturesToMake(store, cs.proposal.plannedImages, cs.proposal.plannedImagesModel);
  if (todo.length) {
    await checkSpendCap(store, usd, `Making ${todo.length} pictures`);
    await makePlanned(store, todo, model, between);
  }
  const now = await accepted(store);
  if (cs.proposal.plannedImages.length || cs.merge?.excluded.length) {
    // The pictures exist now: the proposal shows them like any other, and commits them. Rejected
    // text can also take a picture out of the draft, or keep one in that the merge had removed.
    now.proposal.images = (await proposalImages(store, await proposedDraft(store, now), now.baseVersion)).images;
    now.proposal.plannedImages = [];
  }
  job?.step('Saving the new version');
  const version = await commitProposal(store, now);
  log.info({ projectId: store.projectId, version, pictures: todo.length }, 'Merge accepted and saved');
  return version;
}

/**
 * The proposal as the author accepted it: without the changes they rejected, which go back into
 * the intents with a note, and with what they decided as intents for the next merge (spec §10.4). Worked out from the saved merge each time and saved only
 * with the version, so an accept that is abandoned leaves the proposal and intents as they were.
 */
async function accepted(store: ProjectStore): Promise<Awaited<ReturnType<typeof acceptable>>> {
  const cs = await acceptable(store);
  const merge = cs.merge;
  if (!merge) return cs;
  const asked = decisionIntents(cs.proposal, merge.review, merge.excludedRef);
  excludeChanges(cs, merge.excluded, merge.excludedRef, redoFor(merge.parameters.kind));
  cs.intents.push(...asked);
  // A chapter kept in part is not the text its share of the author's wording was measured on.
  const inPart = new Set(merge.excluded.filter((e) => e.passages.length).map((e) => e.path));
  if (inPart.size) {
    const corpus = await loadAuthorCorpus(store, cs.intents);
    const text = new Map(cs.proposal.fileChanges.map((c) => [c.path, c.after]));
    cs.proposal.authorShare = cs.proposal.authorShare.map((a) => (inPart.has(a.path) ? { ...a, percent: overlapPercent(text.get(a.path) ?? '', corpus.texts) } : a));
  }
  return cs;
}

/** Make the planned pictures, a few at a time; a picture waits for the planned pictures it references. */
async function makePlanned(store: ProjectStore, todo: PlannedImage[], model: string, between: () => Promise<void>): Promise<void> {
  const job = currentJob();
  const waiting = new Set(todo.map((p) => p.id));
  let done = 0;
  job?.progress(0, todo.length);
  const make = async (p: PlannedImage) => {
    job?.step(`Making “${p.caption}”`);
    // References are earlier pictures: made before, or planned and made ahead of this one.
    const references: string[] = [];
    for (const id of p.references) if (id !== p.id && (await readImageOptional(store, id))?.attempts.length) references.push(id);
    await generateImage(store, { caption: p.caption, prompt: p.prompt, model, shape: p.shape, references, confirmed: true }, p.id);
    waiting.delete(p.id);
    job?.progress(++done, todo.length);
  };
  let queue = [...todo];
  while (queue.length) {
    const ready = queue.filter((p) => !p.references.some((r) => waiting.has(r) && r !== p.id));
    // References that loop back are dropped rather than waited on forever.
    const wave = (ready.length ? ready : queue).slice(0, PICTURES_AT_ONCE);
    await Promise.all(wave.map(make));
    queue = queue.filter((p) => !wave.includes(p));
    if (queue.length) await between();
  }
}
