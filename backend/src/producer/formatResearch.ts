import { startJob, trackActivity } from '../projects/jobs';
import { z } from 'zod';
import { isNewFieldKey, REQUIRED_FIELD_LABELS, type ChatMessage, type WebSource } from '@skai/shared';
import { citedIn, consulted } from '../sauce/sources';
import { runAgent } from '../agents/runner';
import type { ProjectStore } from '../projects/projectStore';
import { PRODUCER_CHAT } from '../projects/folders';
import { addIntents } from '../changesets/service';
import { isWebSearchConfigured, searchWeb } from '../providers/search';
import { newTraceId } from '../trace/tracer';
import { createLogger } from '../logger';

const log = createLogger('FormatResearch');

const ResearchOut = z.object({
  profile: z.string().describe('Facts about the format as sauce bullets with provenance tags, citing web sources where used'),
  extraRequiredFields: z
    .array(z.object({ key: z.string(), label: z.string() }))
    .describe('Fields this format cannot be written without, beyond the common ones listed in the brief; usually empty'),
  message: z.string().describe('A short note to the author on what you learned and anything you need from them'),
});

/**
 * Target formats are not a fixed list. When the author names one, the
 * Producer researches it and invents the format profile as it goes; the
 * profile reaches sauce through the change-set like everything else.
 */
export async function researchFormat(store: ProjectStore, format: string, authorRef: string): Promise<void> {
  const traceId = newTraceId();
  const evidence: string[] = [];
  const webSources: WebSource[] = [];
  if (isWebSearchConfigured()) {
    for (const q of [`${format} literary form structure conventions`, `how to write a ${format}`]) {
      const res = await trackActivity({ agent: 'web search', purpose: q, model: '' }, () => searchWeb(store, traceId, q, 5));
      if (!res.ok) continue;
      evidence.push(...res.results.map((r) => `- ${r.title} (${r.url}): ${r.snippet}`));
      webSources.push(...consulted(q, res.results));
    }
  }
  const out = await runAgent({
    store,
    agent: 'producer',
    purpose: 'format-research',
    traceId,
    schema: ResearchOut,
    brief: [
      `# Task: work out what a "${format}" is, as a target format for this project`,
      `## What the author has already given\n\n${Object.entries((await store.readMeta()).fields).map(([k, v]) => `- ${k}: ${v}`).join('\n') || '(nothing yet)'}\n\nNever ask the author for anything listed here.`,
      'Describe its structure, length, typical sections or units, voice, conventions, and how its audience reads it. Write each point as a sauce bullet with tags; cite a web source as web:<url> when a result supports it, otherwise source ai.',
      `Every project already asks for these fields, so never add them again under any name: ${Object.values(REQUIRED_FIELD_LABELS).join('; ')}. Add an extra required field only if no prose in this format can be written without it.`,
      evidence.length ? `## Web search results\n\n${evidence.join('\n')}` : '## Web search\n\nNot configured. Use what you know, tag it as ai, and say so to the author.',
    ].join('\n\n'),
  });

  const meta = await store.readMeta();
  for (const f of out.output.extraRequiredFields) {
    if (isNewFieldKey(f.key.trim(), meta.extraRequiredFields)) meta.extraRequiredFields[f.key.trim()] = f.label;
  }
  await store.writeMeta(meta);
  await addIntents(store, [
    {
      source: 'chat',
      summary: `Format profile: ${format}`,
      detail: `Record what this target format is in sauce (e.g. genre.md), so every agent writes to it. Researched profile:\n\n${out.output.profile}`,
      verbatim: [],
      authorRef,
      model: out.model,
      webSources: [...webSources, ...citedIn(out.output.profile)],
    },
  ]);
  const note: ChatMessage = { role: 'producer', text: out.output.message, at: new Date().toISOString(), intentIds: [] };
  await store.appendAssistant(PRODUCER_CHAT, `${JSON.stringify(note)}\n`);
}

/** Research as a background job; a failure is reported in the chat rather than lost. */
export function researchFormatInBackground(store: ProjectStore, format: string, authorRef: string): void {
  startJob(
    store.projectId,
    {
      kind: 'format-research',
      label: 'Format research',
      detail: format,
      step: `The Producer is researching "${format}"`,
      onEnd: async (ended) => {
        if (ended.status !== 'failed') return;
        const note: ChatMessage = { role: 'producer', text: `I could not research the format "${format}": ${ended.error ?? 'unknown error'}`, at: new Date().toISOString(), intentIds: [] };
        await store.appendAssistant(PRODUCER_CHAT, `${JSON.stringify(note)}\n`);
      },
    },
    () => researchFormat(store, format, authorRef),
  );
}
