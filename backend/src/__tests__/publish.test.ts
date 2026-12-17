import { afterEach, describe, expect, it } from 'vitest';
import { publishZip } from '../build/publish';
import { AUDIO_DIR } from '../projects/folders';
import { ALL_FIELDS, tempWorkspace, unzip } from './helpers';

let cleanup = () => {};
afterEach(() => cleanup());

describe('downloading everything published', () => {
  it('zips the latest draft, the ebook, the audiobook and the authorship report, with no model call', async () => {
    const t = tempWorkspace();
    cleanup = t.cleanup;
    const store = t.workspace.project(await t.workspace.createProject('', { ...ALL_FIELDS, workingTitle: 'AGENT_TEST_publish' }));
    await expect(publishZip(store)).rejects.toThrow(/no accepted version/);

    await store.writeVersion(1, { 'draft/chapter-01.md': '# One\n\nThe pond was still.\n' });
    await store.writeVersion(2, { 'draft/chapter-01.md': '# One\n\nThe pond was still.\n', 'draft/chapter-02.md': '# Two\n\nThen a fish jumped.\n' });
    await store.writeAssistantBytes(`${AUDIO_DIR}/AGENT_TEST_publish-v0001-abc.mp3`, new Uint8Array([1]));
    await store.writeAssistantBytes(`${AUDIO_DIR}/AGENT_TEST_publish-v0002-def.mp3`, new Uint8Array([2]));

    const pack = await publishZip(store);
    expect(pack.name).toBe('AGENT_TEST_publish - v0002.zip');
    const files = unzip(pack.data);
    const dir = 'AGENT_TEST_publish - v0002/';
    expect(files.map((f) => f.name)).toEqual([
      `${dir}draft/chapter-01.md`,
      `${dir}draft/chapter-02.md`,
      `${dir}AGENT_TEST_publish - v2.epub`,
      `${dir}AGENT_TEST_publish - v0002.mp3`,
      `${dir}AGENT_TEST_publish - authorship report.md`,
    ]);
    expect(files[1]?.data.toString()).toContain('a fish jumped');
    // The latest version's reading, not an older one.
    expect([...(files[3]?.data ?? [])]).toEqual([2]);
    expect(files[4]?.data.toString().length).toBeGreaterThan(0);
  });
});
