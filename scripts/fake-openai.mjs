// A scripted OpenAI-compatible model server for clicking through SkAIWriter without
// spending money. It answers by JSON-schema name ("<agent>_<purpose>") with canned
// replies. Used by `npm run dev:fake`; never by tests (they use FakeProvider).
import http from 'node:http';

const replies = {
  producer_chat: (msg) => ({
    reply: `Noted. I've captured that as an intent. (fake reply to: "${msg.slice(0, 60)}")`,
    intents: [{ summary: msg.slice(0, 80), detail: msg, verbatim: [], pasted: [] }],
    fieldUpdates: [],
    newRequiredFields: [],
    authorizations: /figure it out/i.test(msg) ? ['Figure out the details yourself; don\'t be tedious.'] : [],
    agentSettings: /gemini/i.test(msg) ? [{ agent: 'audience', setting: 'provider', value: 'gemini' }] : [],
    requestMerge: /merge/i.test(msg),
    coaching: /coach/i.test(msg) ? [{ agent: 'drafter', principle: 'Show feelings through action; never name them.', regressionTask: 'Write two sentences where a woman learns her brother lied.', regressionExpectation: 'Her reaction is shown through action; no emotion word is used.' }] : [],
    // "Answer: …" settles a decision the merge paused for, and resumes it.
    saveMessage: false,
    mergeAnswer: /^answer:/i.test(msg) ? { answer: msg.replace(/^answer:\s*/i, ''), resume: true } : { answer: '', resume: false },
    newAgents: /hero/i.test(msg) ? [{ name: 'heros-journey', objective: "Review the story arc against the hero's journey.", role: 'critic', prompt: 'Compare the arc with epic tales and say what the next beat needs.' }] : [],
  }),
  // Answers each planned sauce file's call; the file is named in the brief.
  'continuity_sauce-edit': (_msg, lastUser) => {
    const path = /## Your file: (\S+)/.exec(lastUser)?.[1] ?? 'notes.md';
    const text = {
      'characters/sherry.md': '# Sherry\n\n- Sherry burns easily in the sun. {story · author · planned · fact}\n- Sherry spends a day at the beach in chapter 1. {story · author · committed · fact}\n',
      'physics.md': '# Physics\n\n- Every home has a small fusion furnace. {story · author · planned · fact}\n',
    }[path] ?? `# ${path}\n`;
    return { files: [{ path, edits: [], content: text, remove: false, intentIds: [] }] };
  },
  'producer_chat-summary': () => ({ summary: '- The author asked for a beach story about Sherry. (fake summary)' }),
  'continuity_chapter-summary': () => ({ summary: 'Sherry takes the early bus to the shore, meets Roger at the café, and burns by noon.' }),
  'continuity_read-files': () => ({ read: [], why: 'The summaries are enough.' }),
  'drafter_read-files': () => ({ read: [], why: 'The summaries are enough.' }),
  'composer_read-files': () => ({ read: [], why: 'The summaries are enough.' }),
  'producer_read-files': () => ({ read: [], why: 'The notes are enough.' }),
  'continuity_sauce-catchup': () => ({
    files: [{ path: 'characters/roger.md', content: '# Roger\n\n- Roger works the café counter and tries his schoolboy French. {story · ai · committed · fact}\n' }],
    notes: 'The draft introduced Roger.',
  }),
  'drafter-claude_candidate': () => ({ content: '# Chapter 1\n\nSherry took the early bus to the shore and burned by noon. (Claude candidate)\n', notes: 'Beat-complete.' }),
  'drafter-gpt_candidate': () => ({ content: '# Chapter 1\n\n"Sunscreen?" Roger asked. Sherry laughed. By noon she was brick-red. (GPT candidate)\n', notes: 'Scene and dialogue.' }),
  'drafter-grok_candidate': () => ({ content: '# Chapter 1\n\nSherry fell asleep on the sand on purpose, to find out what the sun would do. (Grok candidate)\n', notes: 'Took the risk.' }),
  maverick_ideas: () => ({
    options: [
      { idea: 'Roger is not flirting with the waitress; he is rehearsing a confession to Sherry.', why: 'Turns a throwaway beat into a thread.' },
      { idea: 'The sunburn spells a word where her straps were.', why: 'A strange, specific image to carry the chapter.' },
      { idea: 'The beach is closed for a fusion test and she goes anyway.', why: 'Ties the premise to her day.' },
    ],
    pick: 'The rehearsed confession: it gives the next chapter somewhere to go.',
  }),
  'drafter-gemini_candidate': () => ({ content: '# Chapter 1\n\nThe sun was a furnace that nobody owned. Sherry let it have her. (Gemini candidate)\n', notes: 'Voice first.' }),
  composer_compose: () => ({
    content: '# Chapter 1\n\nThe sun was a furnace nobody owned. Sherry took the early bus anyway, and by noon she was brick-red. "Sunscreen?" Roger asked, too late.\n',
    used: [{ candidate: 'A', what: 'the beat order' }, { candidate: 'B', what: "Roger's line" }, { candidate: 'C', what: 'the furnace image' }],
    notes: 'Opened on the strongest image, kept the bus and the burn, ended on Roger.',
  }),
  'composer_revise-1': () => ({ files: [], rebuttals: [], notes: '' }),
  'composer_revise-2': () => ({ files: [], rebuttals: [], notes: '' }),
  'continuity_sauce-update': () => ({
    sauceChanges: [
      { path: 'characters/sherry.md', change: 'new', brief: 'Sherry burns easily; she spends a day at the beach in chapter 1.', chapters: [], intentIds: [] },
      { path: 'physics.md', change: 'new', brief: 'Every home has a small fusion furnace.', chapters: [], intentIds: [] },
    ],
    questions: [{ text: 'Which beach? I assumed a public beach near the city.', intentIds: [] }],
    notes: 'Added Sherry and the fusion premise.',
  }),
  'continuity_chapter-plan': () => ({
    chapterPlan: [{ path: 'chapter-01.md', change: 'new', brief: 'Sherry goes to the beach and gets a sunburn; Roger appears.', intentIds: [] }],
    notes: 'One new chapter for the beach day.',
  }),
  'drafter_squash-edit': () => ({
    files: [],
    styleRules: ['Curly quotation marks throughout.'],
    styleWrites: [],
    handBack: [],
    notes: 'One book-wide rule, for the proofread.',
  }),
  proofreader_proofread: () => ({ files: [], suggestions: [{ text: 'The café is on the shore in one line and in town in another.', suggestion: 'Put the café on the shore throughout.' }], notes: '' }),
  drafter_draft: () => ({
    files: [{ path: 'chapter-01.md', content: '# Chapter 1\n\nSherry left the furnace humming and took the early bus to the shore. By noon her shoulders had gone the colour of brick. She swore at the sky.\n\nAt the café, Roger leaned over the counter and tried his schoolboy French on the waitress. ' + new Date().toISOString().slice(11,19) + '\n', intentIds: [], rewritesVerbatim: [] }],
    rebuttals: [],
    notes: '',
  }),
  'drafter_revise-1': () => ({ files: [], rebuttals: [{ index: 0, argument: 'Roger grew up in Montreal; his French is natural.' }], notes: '' }),
  'drafter_revise-2': () => ({ files: [], rebuttals: [], notes: '' }),
  continuity_check: (() => { let n = 0; return () => (++n % 3 === 1
    ? { findings: [{ severity: 'issue', text: 'Roger speaks fluent French, but sauce says he failed school French.' }], prior: [] }
    : { findings: [{ severity: 'info', text: 'Chapter 1 is consistent with sauce.' }], prior: [{ index: 0, open: false }] }); })(),
  audience_check: () => ({ findings: [{ severity: 'warning', text: 'The sunburn line is a little flat for a literary audience.' }], prior: [] }),
  voice_check: () => ({ findings: [{ severity: 'issue', text: 'The café sentence reads like a travel brochure, not like your clipped style.' }], prior: [] }),
  'heros-journey_check': () => ({ findings: [{ severity: 'info', text: 'This is the call to adventure; the refusal should come next.' }], prior: [] }),
  producer_dispute: () => ({ rulings: [{ index: 0, outcome: 'possible-feature', rationale: 'A Montreal childhood would explain it and adds depth.', instruction: '' }] }),
  'producer_listen-question': () => ({ answer: 'Not yet. The draft so far never shows her hearing about the promotion; the sauce plans for her to learn it in chapter three.' }),
  viewpoint_viewpoint: () => ({ answer: 'I keep my hands round the cup so he cannot see them shake. Forty dollars until payday, and he wants to talk about the furnace again.', gaps: ['Jane cannot know about the sabotage yet.'] }),
  drafter_derivative: () => ({ title: 'The Furnace', content: 'One woman. One beach. One very bad sunburn, in a world where every home burns its own small star.' }),
  'producer_format-research': () => ({ profile: '- A novella runs 17,500 to 40,000 words. {real · ai · committed · fact}', extraRequiredFields: [], message: 'I looked up the novella form: 17,500 to 40,000 words, usually one main plot line.' }),
  'fact-checker_plan': () => ({ claims: [{ text: 'Fusion furnaces are not yet sold for homes.', sauceIndex: -1, queries: ['home fusion reactor for sale'] }] }),
  'fact-checker_verify': () => ({ verdicts: [{ claimIndex: 0, verdict: 'unverified', url: '', note: 'The fake model does not read search results.' }] }),
  drafter_regression: () => ({ response: 'She folded the letter twice and put the kettle on.' }),
  'producer_regression-judge': () => ({ pass: true, reason: 'The reaction is shown, not named.' }),
  'producer_picture-plan': () => ({
    pictures: [{ name: 'sherry-on-the-bus', path: 'chapter-01.md', after: 2, caption: 'Sherry on the early bus', prompt: 'A young woman with short red hair rides an empty early-morning bus toward the sea, sunlight through the windows.', shape: 'landscape', references: [] }],
    revise: [],
    remove: [],
    notes: 'One picture for the opening.',
  }),
  'designer_pdf-layout': () => ({
    css: '@page { size: 6in 9in; margin: 0.75in; }\nbody { font: 12pt/1.5 Georgia, serif; }\n.title-page { break-after: page; text-align: center; padding-top: 30%; }\n.chapter { break-before: page; }\n.picture img { max-width: 100%; }',
    notes: 'A plain 6 × 9 layout.',
    understood: 'A plain 6 × 9 inch book, every chapter in order, one page per sheet.',
    sheets: 'none',
    paper: { width: 0, height: 0 },
    leaveOut: [],
  }),
  'designer_pdf-review': () => ({ matches: true, problems: [], forAuthor: [], notes: 'The pages follow the profile.' }),
  'designer_cover-layout': () => ({
    css: ".front { display: flex; flex-direction: column; justify-content: space-between; text-align: center; color: #fff; font-family: Georgia, serif; }\n.title { font-size: 40pt; margin: 0.3in 0 0; }\n.author { font-size: 16pt; }\n.spine { display: flex; align-items: center; justify-content: center; }\n.spine-text { writing-mode: vertical-rl; font: 10pt Georgia, serif; color: #fff; }\n.back-text { font: 11pt/1.4 Georgia, serif; color: #fff; padding: 0.3in; }",
    notes: 'White serif type over the art, title at the top of the front.',
  }),
  'designer_cover-review': () => ({ matches: true, problems: [], forAuthor: [], notes: 'The words read clearly over the art.' }),
  // The Producer stops the merge for the author only when asked to in the chat ("ask me first").
  'producer_plan-check': (_msg, lastUser) => ({ pause: /ask me first/i.test(lastUser), question: 'Which beach should Sherry go to: the public one near the city, or the private cove?' }),
  // A sequel's setup: the first fact of each batch is in the book when the book says it, one is unclear, and an instruction leaves out what it names.
  'continuity_sequel-judge': (_msg, lastUser) => ({
    verdicts: [...lastUser.matchAll(/^- (f\d+): (.+)$/gm)].map(([, id, text], i) => (i % 4 === 3 ? { id, verdict: 'unsure', why: `The book does not settle this: ${text}` } : { id, verdict: i % 4 === 2 ? 'plan' : 'silent' })),
  }),
  'continuity_sequel-chapter': () => ({ facts: [], clashes: [] }),
  'producer_sequel-proof': () => ({ fails: [] }),
  'producer_sequel-rule': (_msg, lastUser) => {
    const who = /include anything about (\w+)/i.exec(lastUser)?.[1]?.toLowerCase();
    return { leaveOut: who ? [...lastUser.matchAll(/^- (\S+): (.+)$/gm)].filter(([, , t]) => t.toLowerCase().includes(who)).map(([, id]) => id) : [] };
  },
  'producer_sequel-answers': () => ({ understood: 'I will leave that out of the sequel wherever it appears. (fake)' }),
  'continuity_sequel-ending': () => ({ ending: '## The last scene\n\nSherry sits on the porch at dusk, burnt and content.\n\n## Unresolved\n\n- Whether the furnace is safe.' }),
  'producer_sequel-opening': () => ({ message: 'We left Sherry on the porch at dusk. How much time has passed, and whose story is this one?' }),
  'producer_merge-summary': () => ({
    summary: 'I added **Sherry** and the fusion furnace premise to sauce, and drafted chapter 1 with her sunburn.\n\nOne decision for you: which beach.',
    decisions: ['Sherry takes the early bus, so the beach is a public one near the city.'],
    questions: [{ text: 'Which beach should it be?', intentIds: [], suggestion: 'Name it as a public beach near the city.' }],
    proposedFixes: ['Say what time Sherry leaves the beach, so the evening scene follows.'],
    fixesLevel: 'minor',
  }),
};

/** Fill fields a canned reply leaves out with empty values, from the request's schema (as FakeProvider does in tests). */
function fill(reply, schema) {
  if (!schema) return reply;
  if (Array.isArray(reply)) return reply.map((r) => fill(r, schema.items));
  if (!reply || typeof reply !== 'object') return reply;
  const out = { ...reply };
  for (const [k, p] of Object.entries(schema.properties ?? {})) {
    if (k in out) out[k] = fill(out[k], p);
    else out[k] = Array.isArray(p.enum) ? p.enum[0] : p.type === 'array' ? [] : p.type === 'boolean' ? false : p.type === 'object' ? fill({}, p) : p.type === 'number' || p.type === 'integer' ? 0 : '';
  }
  return out;
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const data = JSON.parse(body || '{}');
    const name = data.response_format?.json_schema?.name ?? '';
    const lastUser = [...(data.messages ?? [])].reverse().find((m) => m.role === 'user')?.content ?? '';
    const authorMsg = /## The author's new message\n\n([\s\S]*?)\n\n/.exec(lastUser)?.[1] ?? '';
    const make = replies[name];
    const schema = data.response_format?.json_schema?.schema;
    if (!make) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `no reply for ${name}` } })); return; }
    const out = {
      id: 'fake', object: 'chat.completion', created: Date.now() / 1000 | 0, model: 'fake-model',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(fill(make(authorMsg, lastUser), schema)), refusal: null } }],
      usage: { prompt_tokens: 1200, completion_tokens: 400, total_tokens: 1600 },
    };
    setTimeout(() => {
      if (!data.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out)); return; }
      // The app asks for every reply as a stream (openaiCompatible.ts): the same reply, as chunks.
      const chunk = (choices, usage) => `data: ${JSON.stringify({ id: 'fake', object: 'chat.completion.chunk', created: out.created, model: out.model, choices, ...(usage ? { usage } : {}) })}\n\n`;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(chunk([{ index: 0, delta: { role: 'assistant', content: out.choices[0].message.content }, finish_reason: null }]));
      res.write(chunk([{ index: 0, delta: {}, finish_reason: 'stop' }]));
      res.write(chunk([], out.usage));
      res.end('data: [DONE]\n\n');
    }, 300);
  });
}).listen(4999, '127.0.0.1', () => console.log('fake openai on 4999'));
