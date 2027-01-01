import { projectOverview } from '../projects/overview';
import type { FastifyInstance } from 'fastify';
import { projectLoader } from './projectLoader';
import { z } from 'zod';
import { MERGE_ACTIONS, MergeActionRequestSchema, MergeReviewPatchSchema, MergeParametersSchema, missingRequiredFields, NarrationSettingsSchema, ProjectFieldsSchema, RenameDraftRequestSchema, type MergeChangeText, type MergeEstimate, type MergeRecord, type ProjectOverview, type ProjectState } from '@skai/shared';
import type { Workspace } from '../projects/workspace';
import { readCanvasFile, saveCanvasFile, uploadText } from '../projects/canvas';
import { searchProject } from '../projects/search';
import { setInPublication } from '../projects/publication';
import { readChat, sendChat } from '../producer/chat';
import { estimateAction, performMergeAction, saveReview } from '../changesets/mergeControl';
import { currentMergeRecord, mergeChangeText } from '../changesets/mergeRecord';
import { renameDraftFiles } from '../changesets/renameDraft';
import { readPending, setIntentDropped } from '../changesets/service';
import { projectState } from '../changesets/projectState';
import { researchFormatInBackground } from '../producer/formatResearch';
import { cancelJob, listJobs } from '../projects/jobs';
import { NotFoundError } from './errors';

const PathQuery = z.object({ path: z.string().min(1) });
const SearchBody = z.object({ words: z.string().trim().min(1).max(200), older: z.boolean().default(false), unsaved: z.record(z.string(), z.string()).default({}) });
const SaveBody = z.object({ path: z.string().min(1), content: z.string() });
const ChatBody = z.object({ text: z.string().trim().min(1) });
const UploadBody = z.object({ filename: z.string().min(1), content: z.string(), note: z.string().default('') });
const FieldsBody = z.object({
  fields: ProjectFieldsSchema,
  budget: z.object({ alertUsd: z.number().nonnegative(), capUsd: z.number().nonnegative() }).optional(),
  narration: NarrationSettingsSchema.optional(),
});
const PublicationBody = z.object({ path: z.string().min(1), included: z.boolean() });
const DropBody = z.object({ dropped: z.boolean() });
const EstimateBody = z.object({ action: z.enum(MERGE_ACTIONS), intentIds: z.array(z.string()).optional(), parameters: MergeParametersSchema.optional() });

export function registerProjectRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);
  type P = { Params: { pid: string } };

  app.get<P>('/api/projects/:pid', async (req): Promise<ProjectState> => projectState(await store(req.params.pid)));
  app.get<P>('/api/projects/:pid/overview', async (req): Promise<ProjectOverview> => projectOverview(await store(req.params.pid)));

  /* Background work: merges, the whole book read aloud, format research. */
  app.get<P>('/api/projects/:pid/jobs', async (req) => listJobs((await store(req.params.pid)).projectId));
  app.post<{ Params: { pid: string; id: string } }>('/api/projects/:pid/jobs/:id/cancel', async (req) => {
    const job = cancelJob((await store(req.params.pid)).projectId, req.params.id);
    if (!job) throw new NotFoundError('No running job by that id can be cancelled');
    return job;
  });

  app.put<P>('/api/projects/:pid/fields', async (req) => {
    const s = await store(req.params.pid);
    const body = FieldsBody.parse(req.body);
    const meta = await s.readMeta();
    const fields = Object.fromEntries(Object.entries(body.fields).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v));
    const authorRef = await s.recordAuthorInput('fields', 'project-fields', `${JSON.stringify({ fields, budget: body.budget, narration: body.narration }, null, 2)}\n`, 'json');
    const newFormat = fields.targetFormat && fields.targetFormat !== meta.fields.targetFormat ? fields.targetFormat : null;
    meta.fields = fields;
    if (body.budget) meta.budget = body.budget;
    if (body.narration) meta.narration = { style: body.narration.style.trim(), chapterWord: body.narration.chapterWord.trim() };
    await s.writeMeta(meta);
    if (newFormat) researchFormatInBackground(s, newFormat, authorRef);
    return { meta, missingFields: missingRequiredFields(meta), researchingFormat: Boolean(newFormat) };
  });

  app.get<P>('/api/projects/:pid/tree', async (req) => (await store(req.params.pid)).tree());

  // A POST because it carries the page's unsaved text; it changes nothing.
  app.post<P>('/api/projects/:pid/search', async (req) => {
    const { words, older, unsaved } = SearchBody.parse(req.body);
    return searchProject(await store(req.params.pid), words, older, unsaved);
  });

  app.get<P>('/api/projects/:pid/file', async (req) => readCanvasFile(await store(req.params.pid), PathQuery.parse(req.query).path));

  app.put<P>('/api/projects/:pid/file', async (req) => {
    const body = SaveBody.parse(req.body);
    return saveCanvasFile(await store(req.params.pid), body.path, body.content);
  });

  app.put<P>('/api/projects/:pid/publication', async (req) => {
    const body = PublicationBody.parse(req.body);
    await setInPublication(await store(req.params.pid), body.path, body.included);
    return { ok: true };
  });

  app.post<P>('/api/projects/:pid/draft/rename', async (req) => ({ version: await renameDraftFiles(await store(req.params.pid), RenameDraftRequestSchema.parse(req.body)) }));

  app.post<P>('/api/projects/:pid/upload', async (req) => {
    const body = UploadBody.parse(req.body);
    return { intentId: await uploadText(await store(req.params.pid), body.filename, body.content, body.note) };
  });

  app.get<P>('/api/projects/:pid/chat', async (req) => readChat(await store(req.params.pid)));

  app.post<P>('/api/projects/:pid/chat', async (req) => sendChat(await store(req.params.pid), ChatBody.parse(req.body).text));

  app.get<P>('/api/projects/:pid/changeset', async (req) => readPending(await store(req.params.pid)));

  /* "Merge your changes" (spec §10.4): the record, its actions, their likely cost, and a change to read. */
  app.get<P>('/api/projects/:pid/merge', async (req): Promise<MergeRecord> => currentMergeRecord(await store(req.params.pid)));
  app.post<P>('/api/projects/:pid/merge/action', async (req): Promise<MergeRecord> => performMergeAction(await store(req.params.pid), MergeActionRequestSchema.parse(req.body)));
  app.put<P>('/api/projects/:pid/merge/review', async (req): Promise<MergeRecord> => saveReview(await store(req.params.pid), MergeReviewPatchSchema.parse(req.body)));
  app.post<P>('/api/projects/:pid/merge/estimate', async (req): Promise<MergeEstimate> => estimateAction(await store(req.params.pid), EstimateBody.parse(req.body)));
  app.get<P>('/api/projects/:pid/merge/change', async (req): Promise<MergeChangeText> => mergeChangeText(await store(req.params.pid), PathQuery.parse(req.query).path));

  app.post<{ Params: { pid: string; iid: string } }>('/api/projects/:pid/changeset/intents/:iid', async (req) =>
    setIntentDropped(await store(req.params.pid), req.params.iid, DropBody.parse(req.body).dropped),
  );
}
