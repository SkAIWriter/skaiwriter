import type { FastifyInstance } from 'fastify';
import { projectLoader } from './projectLoader';
import { z } from 'zod';
import type { Workspace } from '../projects/workspace';
import { ChangeSetError, isMerging } from '../changesets/service';
import { buildFile, pdfBuilds, startPdfBuild } from '../build/pdfBuild';
import { deleteProfile, saveProfile } from '../build/profiles';
import { authorshipReport } from '../changesets/provenance';
import { bookAudioJob, bookText, estimateSpeech, listVoices, readAudio, speak, startBookAudio } from '../producer/speech';
import { estimateDerivative, makeDerivative } from '../producer/derivative';
import { actOnSequel, sequelFacts, sequelView } from '../producer/sequel';
import { planSequel, startSequel } from '../producer/sequelStart';
import { encodeProjectId, FACT_GROUPS, SequelActionSchema, StartSequelSchema } from '@skai/shared';
import { renameProject } from '../projects/rename';

const SnapshotBody = z.object({ label: z.string().default('') });
const FactsQuery = z.object({ group: z.enum(FACT_GROUPS), q: z.string().max(200).default('') });
const RestoreBody = z.object({ name: z.string().min(1) });
const CloneBody = z.object({ name: z.string().default('') });
const RenameBody = z.object({ name: z.string().min(1), workingTitle: z.boolean().default(false) });
const ProfileBody = z.object({ name: z.string().trim().min(1).max(80), description: z.string().max(20000) });
const RunBuildBody = z.object({ confirmed: z.literal(true), note: z.string().max(4000).default(''), remember: z.boolean().default(false) });
const PdfPathQuery = z.object({ path: z.string().regex(/^output\/v\d{4,}\/[^]*\.pdf$/, 'Only PDFs in a version folder') });
const BuildFileQuery = z.object({ round: z.coerce.number().int().positive().optional(), download: z.coerce.boolean().default(false) });
const VersionParam = z.coerce.number().int().positive();
const AuthorshipBody = z.object({ version: VersionParam.optional() });
const SpeechBody = z.object({ text: z.string().min(1), voice: z.string().min(1).max(100).optional(), name: z.string().max(200).optional() });
const SpeakBody = SpeechBody.extend({ confirmed: z.literal(true) });
const AudioQuery = z.object({ path: z.string().min(1) });
const VoiceBody = z.object({ voice: z.string().min(1).max(100).optional() });
const DeriveBody = z.object({ kind: z.string().trim().min(1), instructions: z.string().default(''), confirmed: z.literal(true) });

/** Snapshots, restore, clone and builds (spec §3 steps 5, 7 and 8). */
export function registerLifecycleRoutes(app: FastifyInstance, workspace: Workspace): void {
  const store = projectLoader(workspace);
  type P = { Params: { pid: string } };

  app.get<P>('/api/projects/:pid/snapshots', async (req) => (await store(req.params.pid)).listSnapshots());

  app.post<P>('/api/projects/:pid/snapshots', async (req) => {
    const s = await store(req.params.pid);
    return { name: await s.saveSnapshot(SnapshotBody.parse(req.body ?? {}).label) };
  });

  app.post<P>('/api/projects/:pid/snapshots/restore', async (req) => {
    const s = await store(req.params.pid);
    if (isMerging(s.projectId)) throw new ChangeSetError('Wait for the merge run to finish before restoring');
    return { savedCurrentAs: await s.restoreSnapshot(RestoreBody.parse(req.body).name) };
  });

  app.post<P>('/api/projects/:pid/clone', async (req) => {
    const source = await store(req.params.pid);
    const path = await workspace.cloneProject(source.projectId, CloneBody.parse(req.body ?? {}).name);
    return { path, pid: encodeProjectId(path) };
  });

  /* A sequel (spec §10.13): what it would take, starting it, and the new project's setup page. */
  app.get<P>('/api/projects/:pid/sequel/plan', async (req) => planSequel(await store(req.params.pid)));
  app.post<P>('/api/projects/:pid/sequel/start', async (req) => startSequel(workspace, await store(req.params.pid), StartSequelSchema.parse(req.body)));
  app.get<P>('/api/projects/:pid/sequel', async (req) => sequelView(await store(req.params.pid)));
  app.get<P>('/api/projects/:pid/sequel/facts', async (req) => {
    const { group, q } = FactsQuery.parse(req.query);
    return sequelFacts(await store(req.params.pid), group, q);
  });
  app.post<P>('/api/projects/:pid/sequel', async (req) => ({ view: await actOnSequel(await store(req.params.pid), SequelActionSchema.parse(req.body)) }));

  app.post<P>('/api/projects/:pid/rename', async (req) => {
    const body = RenameBody.parse(req.body);
    const path = await renameProject(workspace, await store(req.params.pid), body.name, body.workingTitle);
    return { path, pid: encodeProjectId(path) };
  });

  /* PDF builds (spec §10.3): profiles in the author's words, laid out and reviewed by the designer. */
  type PS = { Params: { pid: string; slug: string } };
  app.get<P>('/api/projects/:pid/pdf-builds', async (req) => pdfBuilds(await store(req.params.pid)));
  app.post<P>('/api/projects/:pid/pdf-profiles', async (req) => {
    const body = ProfileBody.parse(req.body);
    return saveProfile(await store(req.params.pid), null, body.name, body.description);
  });
  app.put<PS>('/api/projects/:pid/pdf-profiles/:slug', async (req) => {
    const body = ProfileBody.parse(req.body);
    return saveProfile(await store(req.params.pid), req.params.slug, body.name, body.description);
  });
  app.delete<PS>('/api/projects/:pid/pdf-profiles/:slug', async (req) => {
    await deleteProfile(await store(req.params.pid), req.params.slug);
    return { ok: true };
  });
  app.post<PS>('/api/projects/:pid/pdf-builds/:slug', async (req) => {
    const body = RunBuildBody.parse(req.body);
    return startPdfBuild(await store(req.params.pid), req.params.slug, { note: body.note, remember: body.remember });
  });
  app.get<{ Params: { pid: string; version: string; slug: string } }>('/api/projects/:pid/pdf-builds/:version/:slug/pdf', async (req, reply) => {
    const q = BuildFileQuery.parse(req.query ?? {});
    const file = await buildFile(await store(req.params.pid), VersionParam.parse(req.params.version), req.params.slug, q.round);
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `${q.download ? 'attachment' : 'inline'}; filename="${file.name}"`)
      .send(Buffer.from(file.data));
  });

  /* Any PDF in a version folder: earlier builds and every round of a profile's build. Read-only. */
  app.get<P>('/api/projects/:pid/pdf', async (req, reply) => {
    const { path } = PdfPathQuery.parse(req.query ?? {});
    const s = await store(req.params.pid);
    return reply
      .header('Content-Type', 'application/pdf')
      .header('Content-Disposition', `inline; filename="${path.split('/').pop() ?? 'build.pdf'}"`)
      .send(Buffer.from(await s.readBytes(path)));
  });

  /* The authorship report: what the author provided, which models and sources were used. Costs nothing. */
  app.post<P>('/api/projects/:pid/authorship', async (req) => authorshipReport(await store(req.params.pid), AuthorshipBody.parse(req.body ?? {}).version));

  /* Read-aloud: only on the author's click, after they see the size and cost (spec §10, §11). */
  app.get('/api/speech/voices', async () => listVoices());

  /* The whole book as one audio file, read in the background. */
  app.post<P>('/api/projects/:pid/speech/book/estimate', async (req) => {
    const s = await store(req.params.pid);
    return estimateSpeech(s, (await bookText(s)).chapters, VoiceBody.parse(req.body ?? {}));
  });
  app.post<P>('/api/projects/:pid/speech/book', async (req) =>
    startBookAudio(await store(req.params.pid), VoiceBody.extend({ confirmed: z.literal(true) }).parse(req.body).voice),
  );
  app.get<P>('/api/projects/:pid/speech/book', async (req) => bookAudioJob(await store(req.params.pid)));

  app.get<P>('/api/projects/:pid/audio', async (req, reply) => {
    const path = AudioQuery.parse(req.query).path;
    const audio = await readAudio(await store(req.params.pid), path);
    return reply
      .header('Content-Type', 'audio/mpeg')
      .header('Content-Disposition', `inline; filename="${path.split('/').pop() ?? 'audio.mp3'}"`)
      .send(Buffer.from(audio));
  });

  app.post<P>('/api/projects/:pid/speech/estimate', async (req) => {
    const body = SpeechBody.parse(req.body);
    return estimateSpeech(await store(req.params.pid), body.text, body);
  });

  app.post<P>('/api/projects/:pid/speech', async (req, reply) => {
    const body = SpeakBody.parse(req.body);
    const { audio } = await speak(await store(req.params.pid), body.text, { voice: body.voice, name: body.name });
    return reply.header('Content-Type', 'audio/mpeg').send(Buffer.from(audio));
  });

  app.post<P>('/api/projects/:pid/derive/estimate', async (req) => estimateDerivative(await store(req.params.pid)));

  app.post<P>('/api/projects/:pid/derive', async (req) => {
    const body = DeriveBody.parse(req.body);
    return makeDerivative(await store(req.params.pid), body.kind, body.instructions);
  });
}
