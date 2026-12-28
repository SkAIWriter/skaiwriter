import { afterEach, describe, expect, it } from 'vitest';
import type { PdfBuild } from '@skai/shared';
import { ebookInfo } from '../build/ebook';
import { latestBuilds } from '../build/pdfBuild';
import { publishZip } from '../build/publish';
import { bookAudioFile, bookText } from '../producer/speech';
import { readCanvasFile } from '../projects/canvas';
import { AUDIO_DIR, PDF_BUILDS_DIR } from '../projects/folders';
import { projectOverview } from '../projects/overview';
import { listProfiles } from '../build/profiles';
import { excludedFiles, NOTHING_PUBLISHED, setInPublication } from '../projects/publication';
import { ALL_FIELDS, tempWorkspace, unzip } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

const CHAPTER = '# One\n\nThe pond was still.\n';
const NOTES = '# Scratchpad\n\nMaybe a heron.\n';

async function project() {
  const t = tempWorkspace();
  cleanup = t.cleanup;
  const store = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'AGENT_TEST_publication' }));
  await store.writeVersion(1, { 'draft/chapter-01.md': CHAPTER, 'draft/scratchpad.md': NOTES });
  return store;
}
const notes = (v: number) => `output/v000${v}/draft/scratchpad.md`;

describe('what is included in publication', () => {
  it('includes every file until the author says otherwise, and keeps the choice in later versions', async () => {
    const store = await project();
    expect((await readCanvasFile(store, notes(1))).inPublication).toBe(true);
    await setInPublication(store, notes(1), false);
    expect((await readCanvasFile(store, notes(1))).inPublication).toBe(false);
    expect((await readCanvasFile(store, 'output/v0001/draft/chapter-01.md')).inPublication).toBe(true);

    await store.writeVersion(2, { 'draft/chapter-01.md': CHAPTER, 'draft/scratchpad.md': NOTES });
    expect((await readCanvasFile(store, notes(2))).inPublication).toBe(false);
    // Only the latest draft is published, so an older one has no answer and can't be set.
    expect((await readCanvasFile(store, notes(1))).inPublication).toBeNull();
    await expect(setInPublication(store, notes(1), true)).rejects.toThrow(/latest draft/);
    await expect(setInPublication(store, 'output/v0002/draft/nothing.md', false)).rejects.toThrow(/latest draft/);
    expect(await excludedFiles(store, await store.readMeta(), 2)).toEqual(['scratchpad.md']);

    await setInPublication(store, notes(2), true);
    expect(await excludedFiles(store, await store.readMeta(), 2)).toEqual([]);
  });

  it('leaves an excluded file out of everything made for readers', async () => {
    const store = await project();
    await setInPublication(store, notes(1), false);
    expect((await ebookInfo(store)).chapters.map((c) => c.file)).toEqual(['chapter-01.md']);
    expect((await bookText(store)).chapters).toEqual([CHAPTER.replace('# One', '# Chapter One.')]);
    const names = unzip((await publishZip(store)).data).map((f) => f.name);
    expect(names.some((n) => n.endsWith('draft/chapter-01.md'))).toBe(true);
    expect(names.some((n) => n.includes('scratchpad'))).toBe(false);

    await setInPublication(store, 'output/v0001/draft/chapter-01.md', false);
    expect((await ebookInfo(store)).problem).toBe(NOTHING_PUBLISHED);
    await expect(bookText(store)).rejects.toThrow(NOTHING_PUBLISHED);
    await expect(publishZip(store)).rejects.toThrow(NOTHING_PUBLISHED);
  });

  it('does not publish a PDF or an audiobook made before the choice changed', async () => {
    const store = await project();
    const profile = (await listProfiles(store))[0];
    if (!profile) throw new Error('no default profile');
    // A build from before exclusions existed: its rounds don't say what was excluded.
    const round = { n: 1, reason: '', file: 'output/v0001/builds/x/r1.pdf', pages: 3, reviewed: [], matches: true, problems: [], notes: '' };
    await store.addToVersion(1, 'builds/x/r1.pdf', new Uint8Array([1]));
    const build = { version: 1, profile: profile.slug, profileName: profile.name, status: 'ready', rounds: [round], authorNotes: [], updatedAt: '' } as unknown as PdfBuild;
    await store.writeAssistant(`${PDF_BUILDS_DIR}/v0001-${profile.slug}.json`, JSON.stringify(build));
    const whole = `${AUDIO_DIR}/${(await bookText(store)).name}-marin-abc.mp3`;
    await store.writeAssistantBytes(whole, new Uint8Array([1]));
    const kinds = async () => unzip((await publishZip(store)).data).map((f) => f.name.split('.').at(-1)).filter((x) => x === 'pdf' || x === 'mp3');
    expect(await kinds()).toEqual(['pdf', 'mp3']);

    expect(await projectOverview(store)).toMatchObject({ chapters: 2, words: 9 });
    await setInPublication(store, notes(1), false);
    expect(await projectOverview(store)).toMatchObject({ chapters: 1, words: 5 });
    expect((await latestBuilds(store)).outdated).toEqual([profile.slug]);
    expect(await kinds()).toEqual([]);
    expect((await projectOverview(store)).outputs).toMatchObject({ pdfs: [], pdfsOutdated: true, audio: false });

    // A reading of the book without the notes is the current one, and stops being so when they return.
    const without = `${AUDIO_DIR}/${(await bookText(store)).name}-marin-def.mp3`;
    await store.writeAssistantBytes(without, new Uint8Array([2]));
    expect(await bookAudioFile(store, 1)).toBe(without);
    await setInPublication(store, notes(1), true);
    expect(await bookAudioFile(store, 1)).toBe(whole);
    expect(await kinds()).toEqual(['pdf', 'mp3']);
  });
});
