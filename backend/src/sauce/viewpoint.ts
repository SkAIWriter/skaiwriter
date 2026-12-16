import type { ViewpointAnswer, ViewpointWithheld } from '@skai/shared';
import { z } from 'zod';
import type { ProjectStore } from '../projects/projectStore';
import { readSauce, type FileMap } from '../projects/content';
import { VIEWPOINTS_DIR } from '../projects/folders';
import { runAgent } from '../agents/runner';
import { newTraceId } from '../trace/tracer';
import { scanFacts } from './provenance';
import { parseEvents, sameName, timeKey, type TimelineEvent } from './timeline';

/** Sauce files that describe the world everyone in it can perceive. */
const WORLD_FILE = /(^|\/)(map|physics|world|places?|geography|setting)[^/]*\.md$/i;
const CHARACTER_FILE = /^characters\/([^/]+)\.md$/;
/** Files about the work itself (its plan, form and style), not the world a character lives in. */
const WORK_FILE = /(^|\/)(plot|outline|arc|plan|genre|format|style|audience)[^/]*\.md$/i;

export interface ViewpointRequest {
  character: string;
  /** In the work's own calendar, e.g. "2047-05-03 14:00". */
  time: string;
  place: string;
}

export interface ViewpointSlice {
  realWorld: string[];
  world: string[];
  knownEvents: TimelineEvent[];
  personal: string[];
  /** Counts of what was withheld, so the author can see the filter worked. */
  withheld: ViewpointWithheld;
}

export function listCharacters(sauce: FileMap): string[] {
  const names = new Set<string>();
  for (const path of Object.keys(sauce)) {
    const m = CHARACTER_FILE.exec(path);
    if (m?.[1]) names.add(m[1].replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()));
  }
  for (const e of parseEvents(sauce)) for (const p of e.participants) names.add(p);
  return [...names].sort();
}

function isOwnFile(path: string, character: string): boolean {
  const m = CHARACTER_FILE.exec(path);
  return Boolean(m?.[1] && sameName(m[1].replace(/[-_]+/g, ' '), character));
}

/**
 * A viewpoint snapshot (spec §6.3): a query on sauce that returns only what
 * one character can know at one time and place. Everything else is withheld,
 * because an agent that could see everything would leak it.
 */
export function sliceViewpoint(sauce: FileMap, req: ViewpointRequest): ViewpointSlice {
  const at = timeKey(req.time)?.when ?? '9999-99-99 99:99';
  const slice: ViewpointSlice = {
    realWorld: [],
    world: [],
    knownEvents: [],
    personal: [],
    withheld: { events: 0, otherCharacterFiles: 0, otherBeliefs: 0, workFiles: 0 },
  };

  const events = parseEvents(sauce);
  for (const e of events) {
    if (e.when <= at && e.participants.some((p) => sameName(p, req.character))) slice.knownEvents.push(e);
    else slice.withheld.events += 1;
  }
  // Event lines are handled above, wherever they sit; never let one leak in as a plain fact.
  const eventLines = new Set(events.map((e) => `${e.file}:${e.line}`));

  for (const [path, content] of Object.entries(sauce)) {
    const own = isOwnFile(path, req.character);
    if (CHARACTER_FILE.test(path) && !own) {
      slice.withheld.otherCharacterFiles += 1;
      continue;
    }
    if (!own && !WORLD_FILE.test(path) && WORK_FILE.test(path)) {
      slice.withheld.workFiles += 1;
      continue;
    }
    for (const fact of scanFacts(path, content)) {
      if (eventLines.has(`${path}:${fact.line}`)) continue;
      const domain = fact.provenance?.domain ?? '';
      if (domain.startsWith('belief:')) {
        if (sameName(domain.slice('belief:'.length), req.character)) slice.personal.push(fact.text);
        else slice.withheld.otherBeliefs += 1;
      } else if (domain === 'real') {
        slice.realWorld.push(fact.text);
      } else if (own) {
        slice.personal.push(fact.text);
      } else if (WORLD_FILE.test(path)) {
        slice.world.push(fact.text);
      }
    }
  }
  return slice;
}

export function renderSlice(req: ViewpointRequest, slice: ViewpointSlice, today: string): string {
  const list = (items: string[]) => (items.length ? items.map((i) => `- ${i}`).join('\n') : '(nothing recorded)');
  return [
    `# Viewpoint snapshot: ${req.character}, ${req.time}, ${req.place}`,
    `## 1. Real-world truth\n\nTrue in the real world up to the time of writing (${today}). For a scene set later, the story's own truth carries on from there.\n\n${list(slice.realWorld)}`,
    `## 2. The story world as ${req.character} knows it\n\nThe world everyone can perceive:\n\n${list(slice.world)}\n\nEvents ${req.character} was part of, up to this moment:\n\n${list(slice.knownEvents.map((e) => `${e.rawTime} · ${e.place} · with ${e.participants.filter((p) => !sameName(p, req.character)).join(', ') || 'no one'}: ${e.text}`))}`,
    `## 3. ${req.character}'s private state\n\nWhat ${req.character} carries that others may not know:\n\n${list(slice.personal)}`,
  ].join('\n\n');
}

const ViewpointOut = z.object({
  answer: z.string().describe('The answer, from inside the character'),
  gaps: z.array(z.string()).describe('Things the question assumed that the character cannot know'),
});

export async function askViewpoint(store: ProjectStore, req: ViewpointRequest & { question: string }): Promise<ViewpointAnswer> {
  const sauce = await readSauce(store);
  const slice = sliceViewpoint(sauce, req);
  const today = new Date().toISOString().slice(0, 10);
  const snapshot = renderSlice(req, slice, today);
  const out = await runAgent({
    store,
    agent: 'viewpoint',
    purpose: 'viewpoint',
    traceId: newTraceId(),
    schema: ViewpointOut,
    brief: `${snapshot}\n\n# Question\n\n${req.question}`,
  });
  const path = `${VIEWPOINTS_DIR}/${new Date().toISOString().replace(/[:.]/g, '-')}-${req.character.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.md`;
  await store.writeAssistant(
    path,
    `${snapshot}\n\n# Question\n\n${req.question}\n\n# Answer\n\n${out.output.answer}\n\n${out.output.gaps.length ? `## Gaps\n\n${out.output.gaps.map((g) => `- ${g}`).join('\n')}\n` : ''}`,
  );
  return { ...out.output, path, withheld: slice.withheld, known: { events: slice.knownEvents.length, personal: slice.personal.length, world: slice.world.length, realWorld: slice.realWorld.length } };
}
