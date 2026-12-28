import { versionName } from '@skai/shared';
import { authorshipReport } from '../changesets/provenance';
import { sortPaths } from '../projects/content';
import { NOTHING_PUBLISHED, readPublished } from '../projects/publication';
import { VERSION_AUTHORSHIP, versionDir } from '../projects/folders';
import { versionPictures } from '../projects/pictures';
import type { ProjectStore } from '../projects/projectStore';
import { bookAudioFile } from '../producer/speech';
import { zip, type ZipEntry } from '../providers/zip';
import { joinPath } from '../storage/types';
import { coverFile, coverSummary } from './cover';
import { buildEbook, ebookInfo } from './ebook';
import { buildFile, latestBuilds } from './pdfBuild';

export class PublishError extends Error {}

const utf8 = (text: string) => new TextEncoder().encode(text);

/**
 * Everything made for the latest version, in one zip: the draft (with its pictures, where its
 * links point), each print-ready PDF, the current cover, the ebook, the whole-book audio and
 * the authorship report. Only what already exists goes in, except the ebook and the
 * authorship report, which are made here; neither asks a model, so the zip is free. Files the
 * author excluded stay out, and so do a PDF or an audiobook made before they were.
 */
export async function publishZip(store: ProjectStore): Promise<{ data: Uint8Array; name: string }> {
  const draft = await readPublished(store);
  const v = draft.version;
  if (!v) throw new PublishError('There is no accepted version to download yet.');
  if (!Object.keys(draft.files).length) throw new PublishError(NOTHING_PUBLISHED);
  const title = ((await store.readMeta()).fields.workingTitle ?? '').replace(/[^\w .-]+/g, '').trim() || 'Book';
  const folder = `${title} - ${versionName(v)}`;
  const entries: ZipEntry[] = [];
  const add = (name: string, data: Uint8Array) => entries.push({ name: `${folder}/${name}`, data });

  for (const path of sortPaths(Object.keys(draft.files))) add(`draft/${path}`, utf8(draft.files[path] ?? ''));
  for (const [id, picture] of await versionPictures(store, v, draft.files)) add(`draft/images/${id}`, picture.data);

  const builds = await latestBuilds(store);
  for (const [slug, b] of Object.entries(builds.builds)) {
    if (b.status !== 'ready' || !b.rounds.length || builds.outdated.includes(slug)) continue;
    const pdf = await buildFile(store, v, slug);
    add(pdf.name, pdf.data);
  }
  const { current } = await coverSummary(store);
  if (current) {
    const cover = await coverFile(store, current, 'pdf');
    add(cover.name, cover.data);
  }
  if ((await ebookInfo(store)).problem === null) {
    const book = await buildEbook(store);
    add(book.name, book.data);
  }
  const audio = await bookAudioFile(store, v);
  if (audio) add(`${title} - ${versionName(v)}.mp3`, await store.readBytes(audio));

  await authorshipReport(store, v);
  add(`${title} - authorship report.md`, await store.readBytes(joinPath(versionDir(v), VERSION_AUTHORSHIP)));

  return { data: zip(entries), name: `${folder}.zip` };
}
