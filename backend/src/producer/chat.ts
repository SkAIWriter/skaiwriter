import { z } from 'zod';
import { requireModelKey } from '../agents/modelKey';
import { AGENT_SETTING_KEYS, ChatMessageSchema, PROVIDER_IDS, type ChangeSet, type ChatTurn, isNewFieldKey, missingRequiredFields, REQUIRED_FIELD_KEYS, type ChatMessage, type Intent, type PastedText, type ProjectMeta, wordCount } from '@skai/shared';
import { runAgent } from '../agents/runner';
import type { ProjectStore } from '../projects/projectStore';
import { readAuthorizations, readDraft, readSauce, renderFiles, sortPaths } from '../projects/content';
import { AUTHORIZATIONS_FILE, PRODUCER_CHAT } from '../projects/folders';
import { addIntents, isMerging, mergeStateOf, readPending } from '../changesets/service';
import { answerFromChat } from '../changesets/mergeControl';
import { newTraceId } from '../trace/tracer';
import { AGENT_NAME, AgentDefinitionError, agentPath, coachingPath, listAgents, renderAgentFile } from '../agents/definitions';
import { createCandidate, setAgentActive } from '../agents/manage';
import { addRegressionCase } from '../agents/regression';
import { changeAgentSettings, describeSettings, summarizeAgent } from '../agents/settings';
import { addKept, listKept, releaseKept } from '../projects/keepExact';
import { PronunciationFileError, readPronunciation, renderPronunciation, writePronunciation } from '../projects/pronunciation';
import { researchFormatInBackground } from './formatResearch';
import { readStyle, saveStyle } from './images';
import { listProfiles, saveProfile } from '../build/profiles';
import { previousBooks, previousChapters, previousMaterial, previousPapers, requireSetUp } from '../changesets/previousBook';
import { chatMemory, describePasted, PASTE_CHARS, savePasted, THIS_MESSAGE } from './chatHistory';

/** Sauce under this size goes into the chat brief in full; larger sauce is listed by file. */
const FULL_SAUCE_CHARS = 40_000;

const ProducerChatOut = z.object({
  reply: z.string().describe('Your reply to the author, in Markdown'),
  intents: z
    .array(
      z.object({
        summary: z.string().describe('One line, in the author\'s terms'),
        detail: z.string().describe('Everything the author said about it, so a merge run needs nothing else'),
        verbatim: z
          .array(z.string())
          .describe("Prose the author wrote themselves in this message, as material to work from. It is not protected and may be rewritten. Empty if none."),
        pasted: z
          .array(z.string())
          .describe(`The saved names of pasted texts (see "Texts the author pasted") this intent works from, from this message or an earlier one, or "${THIS_MESSAGE}" for the author's new message when you set saveMessage. The merge gets each in full; it sees no other earlier message. Empty if none.`),
      }),
    )
    .describe('New intents from this message only. Empty when the author only discussed or asked something.'),
  fieldUpdates: z
    .array(z.object({ key: z.string(), value: z.string() }))
    .describe('Project fields the author explicitly stated in this message'),
  newRequiredFields: z
    .array(z.object({ key: z.string(), label: z.string() }))
    .describe('Extra fields this target format needs beyond the common ones; usually empty'),
  authorizations: z
    .array(z.string())
    .describe(
      'Standing permissions the author granted in this message, such as "you work out the legal issues", "you write the warlord story" or "don\'t be tedious, figure it out". One rule each, in the author\'s terms, that a later merge can act on. Empty when the author granted none.',
    ),
  requestMerge: z
    .boolean()
    .describe('True only when this message explicitly asks to merge, run or apply the change-set now: it opens "Merge your changes" for the author to start one. Never true on your own initiative.'),
  mergeAnswer: z
    .object({
      answer: z
        .string()
        .describe("Only while the merge is paused for your decision: the author's answer to it, settled in this message, written as guidance for the merge's agents in the author's terms. Empty otherwise."),
      resume: z.boolean().describe('True when the author settled the decision in this message and nothing stops the merge going on; it resumes at once.'),
    })
    .describe('The decision the paused merge waits on (see the merge section of the brief).'),
  coaching: z
    .array(
      z.object({
        agent: z.string().describe('Name of the agent being coached'),
        principle: z.string().describe('A broad principle, with no worked example and no text from this story'),
        regressionTask: z.string().describe('A self-contained task that would show whether the agent kept the lesson'),
        regressionExpectation: z.string().describe('What a good answer to that task does'),
      }),
    )
    .describe('Coaching the author gave an agent in this message; usually empty'),
  keepExact: z
    .array(
      z.object({
        text: z
          .string()
          .describe("The author's exact words, copied character for character from their message, or from the draft when they point at existing text. Never your paraphrase."),
        where: z.string().describe('Where the author wants it, in their words; empty if they did not say'),
      }),
    )
    .describe('Text the author explicitly asked to keep exactly as written ("use this exact phrase", "keep this unchanged"). Never add text the author did not ask to protect. Usually empty.'),
  releaseKept: z
    .array(z.string())
    .describe('Ids of kept items the author now allows to change. Usually empty.'),
  pronunciation: z
    .object({
      changed: z.boolean().describe('True only when the author told you in this message how something should be said aloud, or changed or withdrew such a note'),
      notes: z
        .array(
          z.object({
            note: z.string().describe("The rule in the author's terms, which may cover a whole class of names"),
            term: z.string().describe('One name or word exactly as written in the book; empty when the note is a general rule'),
            sayAs: z.string().describe("How that term is said, spelled out plainly in the book's language; empty when term is empty"),
          }),
        )
        .describe(
          'When changed is true: the whole list after this message, keeping every existing note the author did not change or withdraw. When the author gives a general rule, keep it as one note with an empty term, and add one note with a term for each instance of it already in the sauce or draft. Empty when changed is false.',
        ),
    })
    .describe("Read-aloud pronunciation notes. They feed the voice service only, never the writing."),
  artStyle: z
    .object({
      changed: z.boolean().describe('True only when the author described in this message how the pictures should look, or changed that'),
      style: z.string().describe("When changed: the book's whole art style after this message, in the author's terms (medium, palette, mood, line, influences). Empty otherwise."),
    })
    .describe('The art style added to every picture prompt (spec §10.2).'),
  agentSettings: z
    .array(
      z.object({
        agent: z.string().describe('Name of the agent'),
        setting: z.enum(AGENT_SETTING_KEYS),
        value: z.string().describe('The new value as text, e.g. "gemini", "high", "16000", "0.7". Empty resets it to the SkAIWriter default.'),
      }),
    )
    .describe(
      "Model setting changes the author asked for in this message, for this project only (provider, model, effort, maxTokens, temperature). Empty when the author asked for none. Never change settings on your own initiative.",
    ),
  pdfProfiles: z
    .array(
      z.object({
        slug: z.string().describe("The profile's slug from the PDF builds list; empty for a new profile"),
        name: z.string().describe("The profile's name"),
        description: z.string().describe('The whole description after this change, in the author\'s terms, keeping every point and note the author did not change'),
      }),
    )
    .describe('PDF build profiles the author asked you in this message to change or create. Usually empty.'),
  newAgents: z
    .array(
      z.object({
        name: z.string().describe('Short lowercase name, e.g. heros-journey'),
        objective: z.string().describe('One objective only'),
        role: z.enum(['critic', 'simulator']),
        prompt: z.string().describe("The agent's standing instructions"),
      }),
    )
    .describe('Agents the author asked you to create in this message; usually empty'),
  newCandidates: z
    .array(
      z.object({
        name: z.string().describe('Short lowercase name, e.g. drafter-noir'),
        stance: z.string().describe('How it writes, in the author\'s words: what it reaches for that the other candidates do not'),
        provider: z.enum(PROVIDER_IDS),
        model: z.string().describe('A model id, or empty for the provider\'s default'),
      }),
    )
    .describe('Draft candidates the author asked you to add in this message: each writes its own draft of every new chapter for the Composer. Usually empty.'),
  agentSwitches: z
    .array(z.object({ agent: z.string(), active: z.boolean() }))
    .describe('Agents the author asked you in this message to switch on or off. Never on your own initiative. Usually empty.'),
  saveMessage: z
    .boolean()
    .describe("True when the author's new message, though shorter than the size that is saved by itself, is mainly a text of their own to work from (a scene, a chapter, a poem, notes or an outline they wrote) rather than talk to you. It is saved as an uploaded text, like a long paste. False for instructions, answers and discussion, and when it is already saved."),
  consult: z.string().describe('A question for your creative partner before you reply, or empty (as it usually is)'),
  search: z.array(z.string()).describe('Web searches to run before you reply (see Web search), or empty (as it usually is)'),
});



export async function readChat(store: ProjectStore): Promise<ChatMessage[]> {
  const raw = (await store.readOptional(PRODUCER_CHAT)) ?? '';
  return raw
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => ChatMessageSchema.parse(JSON.parse(l)));
}

export async function appendChat(store: ProjectStore, msg: ChatMessage): Promise<void> {
  await store.appendAssistant(PRODUCER_CHAT, `${JSON.stringify(msg)}\n`);
}

function renderMeta(meta: ProjectMeta): string {
  const fields = Object.entries(meta.fields).map(([k, v]) => `- ${k}: ${v}`);
  const missing = missingRequiredFields(meta).map((f) => `- ${f.key} (${f.label}): not yet given`);
  return `## Project fields\n\n${[...fields, ...missing].join('\n') || '(none yet)'}\n\nCommon field keys: ${REQUIRED_FIELD_KEYS.join(', ')}.`;
}

export async function sendChat(store: ProjectStore, text: string): Promise<ChatTurn> {
  requireModelKey();
  await requireSetUp(store);
  const authorRef = await store.recordAuthorInput('chat', text.slice(0, 40), `${text}\n`);
  const pastedNow = await savePasted(store, text);
  let author: ChatMessage = { role: 'author', text, at: new Date().toISOString(), intentIds: [], ...(pastedNow ? { pasted: pastedNow } : {}) };
  const traceId = newTraceId();
  const earlier = await readChat(store);
  // Keep the author's message in the conversation even if a model call fails.
  await appendChat(store, author);
  const memory = await chatMemory(store, earlier, traceId);

  const meta = await store.readMeta();
  const pending = await readPending(store);
  const sauce = await readSauce(store);
  const sauceSize = Object.values(sauce).reduce((n, s) => n + s.length, 0);
  const draft = await readDraft(store);
  const agents = await listAgents(store);
  const summaries = await Promise.all(agents.map((a) => summarizeAgent(store, a)));
  const authorizations = await readAuthorizations(store);
  const kept = await listKept(store);
  // A hand edit can break the file; the Producer can still rewrite it when asked.
  const pronunciation = await readPronunciation(store).then(renderPronunciation, (err: unknown) => {
    if (err instanceof PronunciationFileError) return `(${err.message} If the author asks to change it, return the whole list.)`;
    throw err;
  });

  const style = await readStyle(store);
  const notes = (await previousBooks(store)).notes;
  const profiles = await listProfiles(store);
  const pendingIntents = pending?.intents.filter((i) => !i.dropped) ?? [];
  const brief = [
    '# Task: reply to the author and capture their intents',
    renderMeta(meta),
    `## Pending intents\n\n${pendingIntents.map((i) => `- ${i.id}: ${i.summary}`).join('\n') || '(no pending intents)'}\n\n${mergeBrief(pending, store.projectId)}`,
    sauceSize <= FULL_SAUCE_CHARS ? 'Sauce is in the project material above.' : `## Sauce files\n\n${sortPaths(Object.keys(sauce)).join('\n')}`,
    `## Draft (v${draft.version})\n\n${sortPaths(Object.keys(draft.files)).map((p) => `- ${p} (${wordCount(draft.files[p] ?? '')} words)`).join('\n') || '(no draft yet)'}`,
    `## Standing authorizations\n\n${authorizations.trim() || '(none)'}\n\nDon't ask the author about anything these already hand to you.`,
    `## Kept exactly as written\n\nText the author has protected, by id. Add to it only when the author asks you to keep text exact; release an item only when they say it may change.\n\n${kept.map((k) => `- [${k.id}]${k.where ? ` (where: ${k.where})` : ''}: ${k.text.length > 200 ? `${k.text.slice(0, 200)}…` : k.text}`).join('\n') || '(none)'}`,
    `## Read-aloud pronunciation\n\nHow the voice service says the book's names and words. Change it only when the author tells you how something is said. When the book has invented names whose sound isn't plain from the spelling, you may offer to note them, but don't guess how they're said.\n\n${pronunciation}`,
    `## Pictures\n\nArt style for every picture: ${style || '(none yet)'}\n\nWhen the author asks for pictures, capture an intent for them: the merge has you plan where each picture goes and write its prompt, and the pictures are made when the author accepts the proposal. When the author describes how the pictures should look, set artStyle.`,
    `## PDF builds\n\nEach profile describes, in the author's words, how one PDF of the book looks; the designer lays the book out from it and checks the printed pages. When the author brings you what the designer raised, help them decide. How the PDF looks (type, spacing, what happens when words don't fit a page) goes in the profile: set pdfProfiles. A change to the words or a picture is an intent. Building costs money, so the author starts it from Publish › PDF builds; after you change a profile, tell them to build again.\n\n${profiles.map((p) => `### ${p.name} (slug: ${p.slug})\n\n${p.description}`).join('\n\n') || '(none)'}`,
    `## Agents\n\nEach agent's current model settings in this project. You may change them when the author asks, for this project only; SkAIWriter's defaults never change.\n\n${summaries
      .map((a) => `- ${a.name} (${a.role}${a.active ? '' : ', inactive'}): ${a.objective}\n  Settings: ${describeSettings(a.settings, a.resolved)}${a.overridden.length ? ` (changed here: ${a.overridden.join(', ')})` : ''}. ${a.capabilities.effort ? `Effort is ${a.capabilities.effort}.` : 'Effort is ignored.'} ${a.capabilities.note}`)
      .join('\n')}`,
    memory.summary ? `## Earlier in this conversation (summarized)\n\nThe conversation's earlier turns, in your own summary; the later turns follow as messages.\n\n${memory.summary}` : '',
    notes.length ? `## The author's notes from the previous project\n\nTheir own notes for this book; nothing in them has happened. Read one before you discuss it, and name it in \`pasted\` in an intent that works from it.\n\n${notes.map((n) => `- ${n.ref} (${n.name})`).join('\n')}` : '',
    pastedBrief(memory.pasted, pastedNow),
    `## The author's new message\n\n${text}`,
    'Do not repeat intents already pending. If this message refines a pending intent, capture the refinement as a new intent that names the one it refines.',
  ]
    .filter(Boolean)
    .join('\n\n');

  // Pasted texts folded out of the messages can be read in full before answering.
  const folded = memory.pasted.filter((p) => !p.inHistory);
  const foldedTexts = Object.fromEntries(await Promise.all(folded.map(async (p) => [p.text.ref, (await store.readOptional(p.text.ref)) ?? ''] as const)));
  // A sequel's Producer knows the previous book, and can open its chapters, the unused ideas and the author's notes (spec §10.13).
  const earlierBook = await previousMaterial(store, { traceId });
  const library = { ...foldedTexts, ...(earlierBook ? { ...(await previousPapers(store)), ...(await previousChapters(store)) } : {}) };

  const result = await runAgent({
    store,
    agent: 'producer',
    purpose: 'chat',
    traceId,
    schema: ProducerChatOut,
    brief,
    // Sauce changes only at a commit, so it is the cached part of every chat turn.
    context: [earlierBook, sauceSize <= FULL_SAUCE_CHARS ? renderFiles('Sauce', sauce) : ''].filter(Boolean).join('\n\n') || undefined,
    history: memory.history,
    library,
    partner: 'maverick',
    search: true,
  });
  const out = result.output;
  // The Producer may judge a shorter message to be a text of the author's own: it is saved the same way.
  const pasted = pastedNow ?? (out.saveMessage ? await savePasted(store, text, true) : undefined);
  if (pasted && !pastedNow) {
    author = { ...author, pasted };
    await markPasted(store, author);
  }
  const pastedRefs = new Set([...notes.map((n) => n.ref), ...memory.pasted.map((p) => p.text.ref), ...(pasted ? [pasted.ref] : [])]);
  // Pages the Producer searched for this reply; intents it captured from it carry them.
  const webSources = result.searched?.sources ?? [];

  const intents = await addIntents(
    store,
    out.intents.map((i) => ({
      source: 'chat' as const,
      summary: i.summary,
      detail: i.detail,
      verbatim: i.verbatim,
      authorRef,
      model: result.model,
      webSources,
      material: [...new Set(i.pasted.map((r) => (r.trim() === THIS_MESSAGE && pasted ? pasted.ref : r.trim())))].filter((r) => pastedRefs.has(r)),
    })),
  );

  if (out.fieldUpdates.length || out.newRequiredFields.length) {
    const next = await store.readMeta();
    for (const f of out.newRequiredFields) {
      if (isNewFieldKey(f.key.trim(), next.extraRequiredFields)) next.extraRequiredFields[f.key.trim()] = f.label;
    }
    const priorFormat = next.fields.targetFormat;
    for (const f of out.fieldUpdates) if (f.key.trim() && f.value.trim()) next.fields[f.key.trim()] = f.value.trim();
    await store.writeMeta(next);
    if (next.fields.targetFormat && next.fields.targetFormat !== priorFormat) researchFormatInBackground(store, next.fields.targetFormat, authorRef);
  }

  const known = new Set(agents.map((a) => a.name));
  const coached: string[] = [];
  for (const c of out.coaching) {
    if (!known.has(c.agent)) continue;
    const existing = (await store.readOptional(coachingPath(c.agent))) ?? `# Coaching for ${c.agent}\n\n`;
    await store.writeAssistant(coachingPath(c.agent), `${existing.trimEnd()}\n- ${c.principle.replace(/\s+/g, ' ').trim()}\n`);
    await addRegressionCase(store, c.agent, c.regressionTask, c.regressionExpectation, authorRef);
    coached.push(c.agent);
  }

  const createdAgents: string[] = [];
  for (const a of out.newAgents) {
    if (!AGENT_NAME.test(a.name) || known.has(a.name)) continue;
    const config = { name: a.name, objective: a.objective, provider: 'anthropic' as const, model: '', effort: 'medium' as const, maxTokens: 8000, role: a.role, active: true, onIssue: 'revise' as const };
    await store.writeAssistant(agentPath(a.name), renderAgentFile(config, a.prompt));
    createdAgents.push(a.name);
  }

  const authorized = out.authorizations.map((a) => a.replace(/\s+/g, ' ').trim()).filter(Boolean);
  if (authorized.length) {
    const existing = (await store.readOptional(AUTHORIZATIONS_FILE)) ?? '# Standing authorizations\n';
    await store.writeAssistant(AUTHORIZATIONS_FILE, `${existing.trimEnd()}\n\n${authorized.map((a) => `- ${a}`).join('\n')}\n`);
  }

  const keptAdded: string[] = [];
  for (const k of out.keepExact) {
    if (k.text.trim()) keptAdded.push((await addKept(store, k.text, k.where.trim(), authorRef)).id);
  }
  const keptReleased: string[] = [];
  for (const id of out.releaseKept) if (await releaseKept(store, id.trim())) keptReleased.push(id.trim());

  const hints = out.pronunciation.changed
    ? out.pronunciation.notes
        .map((h) => ({ note: h.note.trim(), term: h.term.trim(), sayAs: h.term.trim() ? h.sayAs.trim() : '' }))
        .filter((h) => h.note || (h.term && h.sayAs))
    : null;
  if (hints) await writePronunciation(store, hints);

  const profilesSaved: string[] = [];
  for (const p of out.pdfProfiles) {
    if (!p.name.trim() || !p.description.trim()) continue;
    const slug = profiles.some((x) => x.slug === p.slug.trim()) ? p.slug.trim() : null;
    profilesSaved.push((await saveProfile(store, slug, p.name, p.description)).name);
  }

  // The Producer brings the author's answer into a merge it paused, and resumes it (spec §10.4).
  const answered = out.mergeAnswer.answer.trim() && pending?.merge?.pause?.code === 'producer_decision' ? out.mergeAnswer.answer.trim() : '';
  const resumed = answered ? await answerFromChat(store, answered, authorRef, out.mergeAnswer.resume) : false;

  const styled = out.artStyle.changed && out.artStyle.style.trim() ? await saveStyle(store, out.artStyle.style) : null;

  const settingsApplied: string[] = [];
  const settingsRejected: string[] = [];
  // New draft candidates and agents switched on or off, only when the author asked.
  for (const c of out.newCandidates) {
    try {
      createdAgents.push(await createCandidate(store, c));
    } catch (err) {
      if (!(err instanceof AgentDefinitionError)) throw err;
      settingsRejected.push(`${c.name}: ${err.message}`);
    }
  }
  for (const s of out.agentSwitches) {
    try {
      await setAgentActive(store, s.agent, s.active);
      settingsApplied.push(`${s.agent} switched ${s.active ? 'on' : 'off'}`);
    } catch (err) {
      if (!(err instanceof AgentDefinitionError)) throw err;
      settingsRejected.push(`${s.agent}: ${err.message}`);
    }
  }
  for (const name of [...new Set(out.agentSettings.map((s) => s.agent))]) {
    if (!known.has(name) && !createdAgents.includes(name)) {
      settingsRejected.push(`${name}: there is no agent by that name`);
      continue;
    }
    const r = await changeAgentSettings(
      store,
      name,
      out.agentSettings.filter((s) => s.agent === name).map((s) => ({ setting: s.setting, value: s.value })),
    );
    settingsApplied.push(...r.applied);
    settingsRejected.push(...r.rejected);
  }
  // The reply was written before the changes were checked, so the outcome is stated after it.
  const outcome = [
    pasted ? `Your ${pastedNow ? 'pasted ' : ''}text, ${describePasted(pasted)}, is saved as an uploaded document. A change that works from it carries all of it into the merge.` : '',
    keptAdded.length ? `Kept exactly as written: ${keptAdded.join(', ')}.` : '',
    keptReleased.length ? `Free to change again: ${keptReleased.join(', ')}.` : '',
    profilesSaved.length ? `PDF profile saved: ${profilesSaved.join(', ')}. Build it again from Publish › PDF builds to see the change.` : '',
    styled ? `Art style for the pictures: ${styled}` : '',
    hints ? `Read-aloud pronunciation notes: ${hints.length}${hints.length ? ` (${hints.map((h) => h.term || h.note).join('; ')})` : ''}.` : '',
    settingsApplied.length ? `Settings changed in this project: ${settingsApplied.join('; ')}.` : '',
    settingsRejected.length ? `Not changed: ${settingsRejected.join('; ')}.` : '',
    resumed ? 'Your answer went into the merge, and it is running again.' : answered ? 'Your answer went into the merge; resume it from "Merge your changes" when you are ready.' : '',
  ].filter(Boolean);

  // Never an empty turn: it says nothing to the author, and some providers refuse it in the history.
  const reply = out.reply.trim() || (intents.length ? 'Captured.' : 'I have no answer this time. Please ask again.');
  const producer: ChatMessage = {
    role: 'producer',
    text: outcome.length ? `${reply}\n\n_${outcome.join(' ')}_` : reply,
    at: new Date().toISOString(),
    intentIds: intents.map((i) => i.id),
    ...(result.consulted ? { consulted: result.consulted } : {}),
    ...(result.searched ? { searched: result.searched } : {}),
  };
  await appendChat(store, producer);
  return { author, producer, intents, requestMerge: out.requestMerge && !isMerging(store.projectId), coached, createdAgents, authorized, settingsApplied, settingsRejected };
}

/** Record on the author's message, already in the chat, that it was saved as a text. */
async function markPasted(store: ProjectStore, author: ChatMessage): Promise<void> {
  const messages = await readChat(store);
  const at = messages.findLastIndex((m) => m.role === 'author' && m.at === author.at && m.text === author.text);
  if (at < 0) return;
  messages[at] = author;
  await store.writeAssistant(PRODUCER_CHAT, messages.map((m) => `${JSON.stringify(m)}\n`).join(''));
}

/** The pasted texts the Producer can attach to intents, and the rule that only attaching them reaches a merge. */
function pastedBrief(pasted: { text: PastedText; inHistory: boolean }[], now: PastedText | undefined): string {
  const lines = [
    ...pasted.map((p) => `- ${p.text.ref}: ${describePasted(p.text)}${p.inHistory ? ', in the messages below' : ', no longer in the messages below; ask to read it if you need it'}`),
    ...(now ? [`- ${now.ref}: ${describePasted(now)}, the author's new message`] : []),
  ];
  return [
    '## Texts the author pasted',
    `An author message of ${PASTE_CHARS} characters or more is a document, saved as an uploaded text. A shorter one is saved too when you judge it a text of the author's own to work from (a scene, a chapter, notes they wrote) rather than talk to you: set saveMessage, and name it "${THIS_MESSAGE}" in the intents that use it. A merge sees one only through an intent that names it in \`pasted\`: name it in every intent that works from it (bring it in as the draft, edit it, take facts from it), including an intent captured turns after it was pasted. A merge sees nothing else from earlier messages. When a text is pasted with no word on what to do with it, ask.`,
    lines.join('\n') || '(none)',
  ].join('\n\n');
}

/** What the Producer is told about the one merge (spec §10.4), including a decision it paused the merge for. */
function mergeBrief(cs: ChangeSet | null, projectId: string): string {
  const state = mergeStateOf(cs, projectId);
  const merge = cs?.merge;
  const head = '## The merge\n\n';
  if (!merge) return `${head}No merge exists. The author starts one from "Merge your changes", choosing the intents and its settings.`;
  const locked = `It took these intents: ${merge.intentIds.join(', ')}. Anything new you capture waits for the next merge; changing or dropping one of these restarts it.`;
  if (state === 'running') return `${head}A merge is running. ${locked} Leave requestMerge false.`;
  if (state === 'approving') return `${head}A merge has finished and waits for the author on "Merge your changes", to review its changes and open decisions and accept it, or to abandon it. ${locked}`;
  if (merge.pause?.code === 'producer_decision') {
    return `${head}You paused the merge after its plan, before any drafting, to ask the author:\n\n> ${merge.pause.text}\n\n${locked} When the author settles it in this message, put their answer in mergeAnswer as guidance for the merge's agents, set resume, and tell them the merge goes on. If they are still deciding, help them and leave mergeAnswer empty.`;
  }
  return `${head}The merge is paused: ${merge.pause?.text ?? 'it stopped'}. ${locked} The author resumes it from "Merge your changes".`;
}
