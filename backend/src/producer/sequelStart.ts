import { encodeProjectId, versionName, type SequelPlan, type StartSequel } from '@skai/shared';
import { agentPath, coachingPath, listAgents } from '../agents/definitions';
import { listProfiles, saveProfile } from '../build/profiles';
import { loadAuthorCorpus } from '../sauce/authorVoice';
import { previousBooks, type Books } from '../changesets/previousBook';
import { isMerging, readPending } from '../changesets/service';
import { waitingEdits } from '../projects/canvas';
import { AUTHORIZATIONS_TEMPLATE, authorizationRules, draftPath, readAuthorizations, readDraft, readFolder, saucePath, sortPaths, type FileMap } from '../projects/content';
import { AUTHORIZATIONS_FILE, BOOKS_FILE, IMAGE_STYLE_FILE, PREVIOUS_DIR, PREVIOUS_VOICE, PRONUNCIATION_FILE, REGRESSION_DIR, SAUCE_DIR } from '../projects/folders';
import type { ProjectStore } from '../projects/projectStore';
import type { Workspace } from '../projects/workspace';
import { joinPath } from '../storage/types';
import { newSetup, SequelError } from './sequelState';

/*
 * Starting a sequel (spec §10.13): the single cut from one project to a new one that stands alone.
 * It asks no model. The old sauce goes in to be judged, never as the new project's sauce.
 */

/** This project's text as the author has it now: saved files with their waiting edits, and typing they chose to include. */
async function asItStands(store: ProjectStore, files: FileMap, pathOf: (rel: string) => string, unsaved: StartSequel['unsaved']): Promise<{ files: FileMap; edited: string[] }> {
  const waiting = await waitingEdits(store);
  const typed = new Map(unsaved.map((u) => [u.path, u.content]));
  const out: FileMap = {};
  const edited: string[] = [];
  for (const rel of sortPaths(Object.keys(files))) {
    const path = pathOf(rel);
    const ref = waiting.get(path);
    if (ref) edited.push(rel);
    out[rel] = typed.get(path) ?? (ref ? await store.read(ref) : (files[rel] ?? ''));
  }
  return { files: out, edited };
}

async function bookOf(store: ProjectStore, unsaved: StartSequel['unsaved'] = []) {
  if ((await store.readMeta()).sequel?.settingUp) throw new SequelError('Finish setting up this sequel before starting another from it.');
  const draft = await readDraft(store);
  if (!draft.version) throw new SequelError('A sequel follows a finished draft, and this project has no version yet.');
  const { files, edited } = await asItStands(store, draft.files, (rel) => draftPath(draft.version, rel), unsaved);
  const excluded = new Set((await store.readMeta()).notPublished);
  const names = Object.keys(files);
  const book = names.filter((n) => !excluded.has(n));
  if (!book.length) throw new SequelError('Every draft file is excluded from publication, so there is no book to follow. Include its chapters first.');
  return { version: draft.version, files, book, notes: names.filter((n) => excluded.has(n)), edited };
}

export async function planSequel(store: ProjectStore): Promise<SequelPlan> {
  const b = await bookOf(store);
  const cs = await readPending(store);
  return {
    suggestedName: `${store.projectId.split('/').pop() ?? 'Project'} sequel`,
    version: b.version,
    book: b.book,
    notes: b.notes,
    edited: b.edited,
    requests: (cs?.intents ?? []).filter((i) => !i.dropped && i.source !== 'canvas').map((i) => i.summary),
    mergeOpen: isMerging(store.projectId) || !!cs?.proposal,
    permissions: authorizationRules(await readAuthorizations(store)),
  };
}

export async function startSequel(workspace: Workspace, store: ProjectStore, req: StartSequel): Promise<{ path: string; pid: string }> {
  const b = await bookOf(store, req.unsaved);
  const meta = await store.readMeta();
  const title = meta.fields.workingTitle?.trim() || (store.projectId.split('/').pop() ?? 'The previous book');
  const parent = store.projectId.split('/').slice(0, -1).join('/');
  const path = await workspace.createProject(parent, { ...meta.fields, workingTitle: req.name });
  const next = workspace.project(path);
  // Marked before anything is copied, so a copy that fails half way is never taken for a project ready to write in.
  await next.writeMeta({ ...(await next.readMeta()), extraRequiredFields: meta.extraRequiredFields, budget: meta.budget, narration: meta.narration, sequel: { of: title, settingUp: true } });

  // Every earlier book, then this one. The books are read-only from here on (changesets/previousBook.ts).
  const earlier = await previousBooks(store);
  const books: Books = { books: [], notes: [] };
  for (const e of earlier.books) {
    for (const [rel, text] of Object.entries(await readFolder(store, joinPath(PREVIOUS_DIR, e.folder)))) await next.writeAssistant(joinPath(PREVIOUS_DIR, e.folder, rel), text);
    books.books.push(e);
  }
  const folder = `book-${books.books.length + 1}`;
  for (const rel of b.book) await next.writeAssistant(joinPath(PREVIOUS_DIR, folder, rel), b.files[rel] ?? '');
  books.books.push({ folder, title });
  for (const rel of b.notes) {
    const text = b.files[rel] ?? '';
    if (text.trim()) books.notes.push({ name: rel, ref: await next.recordAuthorInput('uploads', `notes ${rel.replace(/\.\w+$/, '')}`, text) });
  }
  await next.writeAssistant(BOOKS_FILE, `${JSON.stringify(books, null, 2)}\n`);

  for (const agent of await listAgents(store)) {
    for (const file of [agentPath(agent.name), coachingPath(agent.name)]) {
      const text = await store.readOptional(file);
      if (text !== null) await next.writeAssistant(file, text);
    }
  }
  if (await store.exists(REGRESSION_DIR)) for (const [rel, text] of Object.entries(await readFolder(store, REGRESSION_DIR))) await next.writeAssistant(joinPath(REGRESSION_DIR, rel), text);
  for (const file of [PRONUNCIATION_FILE, IMAGE_STYLE_FILE]) {
    const text = await store.readOptional(file);
    if (text !== null) await next.writeAssistant(file, text);
  }
  // A profile's description, not its layout, which was fitted to the old book's pages.
  const have = new Set((await listProfiles(next)).map((p) => p.slug));
  for (const p of await listProfiles(store)) await saveProfile(next, have.has(p.slug) ? p.slug : null, p.name, p.description);
  const cs = await readPending(store);
  const voice = (await loadAuthorCorpus(store, cs?.intents.filter((i) => !i.dropped) ?? [])).texts;
  await next.writeAssistant(PREVIOUS_VOICE, JSON.stringify(voice, null, 2));
  const permitted = authorizationRules(await readAuthorizations(store)).filter((r) => req.permissions.includes(r));
  if (permitted.length) await next.writeAssistant(AUTHORIZATIONS_FILE, `${AUTHORIZATIONS_TEMPLATE.trimEnd()}\n\n${permitted.map((r) => `- ${r}`).join('\n')}\n`);

  const sauce = await asItStands(store, await readFolder(store, SAUCE_DIR), saucePath, req.unsaved);
  await newSetup(next, `${title} (${versionName(b.version)})`, sauce.files);
  return { path, pid: encodeProjectId(path) };
}
