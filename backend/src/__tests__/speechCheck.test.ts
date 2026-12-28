import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { estimateSpeech, speak } from '../producer/speech';
import { misreadings } from '../producer/speechCheck';
import { PAUSES, piecesOf, respell, withSpokenHeading } from '../producer/speechText';
import { ALL_FIELDS, tempWorkspace } from './helpers';

const fake = vi.hoisted(() => ({ said: [] as string[], hear: (said: string, _read: number) => said, down: false, transcribed: 0 }));
vi.mock('../providers/tts', () => ({
  ttsProvider: () => ({
    id: 'openai',
    label: 'OpenAI',
    model: 'gpt-realtime-2.1-mini',
    voice: 'marin',
    maxChars: 800,
    pronunciation: 'notes',
    listVoices: async () => [],
    synthesize: async (text: string) => {
      fake.said.push(text);
      return { audio: new Uint8Array([0xff, 0xf3, 0xc4, 0xc4, 0, 0, 0, fake.said.length]), tokens: { textIn: 700, audioIn: 0, cachedTextIn: 0, cachedAudioIn: 0, textOut: 200, audioOut: 1000 } };
    },
  }),
}));
vi.mock('../providers/transcribe', () => ({
  transcriber: () => ({
    id: 'openai',
    model: 'gpt-transcribe',
    transcribe: async (audio: Uint8Array) => {
      if (fake.down) throw new Error('transcription is down');
      fake.transcribed += 1;
      // The fake voice puts the number of the reading in its last byte.
      const read = audio.at(-1) ?? 0;
      return { text: fake.hear(fake.said[read - 1] ?? '', read), usage: { seconds: 60, inputTokens: 0, outputTokens: 0 } };
    },
  }),
}));

let t: ReturnType<typeof tempWorkspace>;
beforeEach(() => {
  t = tempWorkspace();
  Object.assign(fake, { said: [], hear: (said: string) => said, down: false, transcribed: 0 });
});
afterEach(() => t.cleanup());
const project = async () => t.workspace.project(await t.workspace.createProject('', ALL_FIELDS));

describe('comparing what was heard with the text', () => {
  const found = (wrote: string, heard: string) => misreadings(wrote, wrote, heard).map((m) => [m.wrote, m.heard]);

  it('finds missing, added and changed words, with the words around them', () => {
    expect(misreadings('He said nothing at all, and then the door.', 'He said nothing at all, and then the door.', 'He said nothing at all, and then.')).toEqual([
      { before: 'nothing at all and then', wrote: 'the door', after: '', heard: '' },
    ]);
    expect(found('She did not go home.', 'She did go home.')).toEqual([['not', '']]);
    expect(found('The fox stopped.', 'Sure, here it is: the fox stopped.')).toEqual([['', 'Sure here it is']]);
    expect(found('He opened the letter.', 'He burned the letter.')).toEqual([['opened', 'burned']]);
  });

  it('passes what only sounds alike: transcribing makes small mistakes of its own', () => {
    expect(found('It leaps high.', 'It weeps high.')).toEqual([]);
    expect(found('A cyber attack on the weights.', 'A cyberattack on the waits.')).toEqual([]);
    expect(found('He paid twenty-six hundred dollars.', 'He paid $2,600.')).toEqual([]);
    expect(found('Hawthorne’s chair.', "Hawthorne's chair.")).toEqual([]);
  });

  it('accepts a name heard either as it is written or as it is said', () => {
    const [wrote, said] = ['MeshAI fell on Zorbday.', 'Mesh eye ah fell on Thursday.'];
    expect(misreadings(wrote, said, 'Mesh AI fell on Thursday.')).toEqual([]);
    expect(misreadings(wrote, said, 'Meshaya fell on Thursday.')).toEqual([]);
    expect(misreadings(wrote, said, 'Mesh AI fell.')).toHaveLength(1);
  });
});

describe('what is sent to the voice', () => {
  it('breaks at scenes and chapters, pauses there, and never splits a sentence it can keep whole', () => {
    const long = Array.from({ length: 12 }, (_, i) => `This is sentence number ${i} of one paragraph.`).join(' ');
    const pieces = piecesOf([`# One\n\nA fox.\n\n⁂\n\nA door.\n\n* * *\n\n${long}`, '# Two\n\nThe end.'], 200);
    expect(pieces.slice(0, 3)).toEqual([
      { text: 'One\n\nA fox.', pause: 0 },
      { text: 'A door.', pause: PAUSES.scene },
      expect.objectContaining({ pause: PAUSES.scene }),
    ]);
    expect(pieces.at(-1)).toEqual({ text: 'Two\n\nThe end.', pause: PAUSES.section });
    const middle = pieces.slice(2, -1);
    expect(middle.every((p) => p.text.endsWith('.') && p.text.length <= 200)).toBe(true);
    expect(middle.map((p) => p.text).join(' ')).toBe(long);
  });

  it('says the chapter word only where the file is named for it', () => {
    expect(withSpokenHeading('# One\n\nA fox.', 'chapter-01.md', 'Chapter')).toBe('# Chapter One.\n\nA fox.');
    expect(withSpokenHeading('# Chapter 1\n\nA fox.', 'chapter-01.md', 'Chapter')).toBe('# Chapter 1\n\nA fox.');
    expect(withSpokenHeading('# Prologue\n\nA fox.', 'prologue.md', 'Chapter')).toBe('# Prologue\n\nA fox.');
    expect(withSpokenHeading('# Uno\n\nUn zorro.', 'capitulo-1.md', 'Capítulo')).toBe('# Capítulo Uno.\n\nUn zorro.');
    expect(withSpokenHeading('# One\n\nA fox.', 'chapter-01.md', '')).toBe('# One\n\nA fox.');
  });

  it('respells whole words only, the longest name first', () => {
    const cases = [
      { note: '', term: 'Ann', sayAs: 'Anne' },
      { note: '', term: 'Ann Lee', sayAs: 'Anne Lay' },
    ];
    expect(respell("Ann Lee’s boat, Ann, and Annapolis cost $1.", cases)).toBe("Anne Lay’s boat, Anne, and Annapolis cost $1.");
  });
});

describe('reading and checking', () => {
  it('reads a piece again when words are missing, and keeps the good reading', async () => {
    const store = await project();
    fake.hear = (said, read) => (read === 1 ? said.replace('the door', '') : said);
    await speak(store, 'And then the door.');
    expect(fake.said).toHaveLength(2);
    const e = await estimateSpeech(store, 'And then the door.');
    expect(e).toMatchObject({ cached: true, remaining: 0, checks: true, check: { pieces: 1, checked: 1, doubts: [] } });
    // Both readings and both checks are paid for, and traced.
    const spans = await store.read('trace/spans.jsonl');
    expect(spans.match(/"realtime gpt-realtime-2.1-mini"/g)).toHaveLength(2);
    expect(spans.match(/"transcribe gpt-transcribe"/g)).toHaveLength(2);
  });

  it('stops after three readings and says where the words still differ', async () => {
    const store = await project();
    fake.hear = (said) => said.replace('the door', '');
    const text = 'A fox.\n\n⁂\n\nAnd then the door.';
    await speak(store, text);
    expect(fake.said).toHaveLength(4);
    const { check } = await estimateSpeech(store, text);
    expect(check?.doubts).toEqual([{ at: PAUSES.scene, before: 'And then', wrote: 'the door', after: '', heard: '' }]);
  });

  it('keeps a reading it could not check, and says so', async () => {
    const store = await project();
    fake.down = true;
    await speak(store, 'A fox.');
    expect(fake.said).toHaveLength(1);
    expect((await estimateSpeech(store, 'A fox.')).check).toEqual({ pieces: 1, checked: 0, doubts: [] });
  });

  it('after an edit, prices and reads only the changed scene', async () => {
    const store = await project();
    await speak(store, 'A fox.\n\n⁂\n\nA door.');
    fake.said = [];
    const edited = 'A fox.\n\n⁂\n\nA window.';
    const e = await estimateSpeech(store, edited);
    expect([e.characters, e.remaining, e.cached]).toEqual([15, 9, false]);
    await speak(store, edited);
    expect(fake.said).toEqual(['A window.']);
  });
});
