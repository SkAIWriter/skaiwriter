# CLAUDE.md

Guidance for Claude Code (claude.ai/code) working in this repository.

SkAIWriter is a local, single-user web tool in which one author and a team of AI agents, led by a Producer, develop a written work from idea to publication. `SkAIWriter Requirements Specification.md` is the source of truth for what the product does; its Appendix A (the author's own words) wins over everything else. If a local `PLAN.md` exists (it is not in git), it says what is being built now: read it before starting work and update its Status when you finish.

The author's private projects are never named in this repo. Notes that need them say **Project N**, **Project C** or **Project S**. Circle Pond and Bowl Tortoise are the public examples.

## Commands

Node 24+. An npm workspace: `shared`, `backend`, `frontend`. `shared` builds first; the others import `@skai/shared` from its `dist/`.

- `npm install`, then `npm run dev`: API on 127.0.0.1:4100, Vite UI on http://127.0.0.1:5190 (proxies `/api`).
- `npm run dev:fake`: the whole app against `scripts/fake-openai.mjs`, a canned model server. No keys, no cost; projects go in `.fake-projects/`.
- `npm test`: builds shared, then the backend vitest suite, then the frontend's (Testing Library in jsdom).
- `npm run typecheck` / `npm run build`.
- One test: `npx vitest run src/__tests__/changeSetLoop.test.ts -t "merges"` from `backend/`.
- After changing `shared/src`, run `npm run build -w shared`, or the other packages see stale types.
- `npm test`, `npm run build` and any shared build restart the dev API (`tsx watch` sees `shared/dist` change), which ends a running merge. Never run them while a merge runs in `npm run dev`.

Config is `.env` in the repo root (see `.env.example`); the Config screen writes it. Projects live in `~/SkAIWriter/projects` unless `SKAIWRITER_PROJECTS_DIR` is set. Prices are `config/prices.json`, re-read on every cost computation.

**Testing without spending money.**
- `vitest.config.ts` points `SKAIWRITER_ENV_FILE` at a missing file and blanks every key; the architecture test checks this.
- Tests mock `providers/llm/registry` (and search, tts) with `FakeProvider` from `src/__tests__/helpers.ts`, which answers by schema name `<agent>_<purpose>` (e.g. `continuity_sauce-update`) and fills fields a reply leaves out with empty values.
- A new agent call needs a canned reply in both `FakeProvider` responders and `scripts/fake-openai.mjs`; the architecture test fails if the fake server lacks a fixed purpose.
- Test projects in a real workspace are named `AGENT_TEST_<purpose>`, working title the same, never an author's project name. Create them with `workspace.createProject` directly (the route starts background format research).

## Architecture

**Storage.** No code touches the file system directly. `storage/types.ts` (`StorageService`) is the only I/O interface; `LocalFsStorage` the only implementation. Paths are relative POSIX; `..` is rejected. `projects/projectStore.ts` (`ProjectStore`) enforces the folder rules (spec §4), with names in `projects/folders.ts`:
- `author/` is create-only (`recordAuthorInput`): every chat message, canvas edit, upload and field change, unchanged.
- `trace/` is append-only.
- `output/vNNNN/` is written once, all at once: staged in `output/.incoming-vNNNN` and renamed into place.
- Only `assistant/` can be rewritten (`writeAssistant`).

A version holds `draft/`, its matching `sauce/` (the story's facts), `changeset.json`, `provenance.json` and `authorship.md`. Live sauce is `assistant/sauce/`. The current draft is the latest version's `draft/`; there is no working copy.

**Change-sets are the only write path for sauce and draft** (`changesets/`).
- Intents come from Producer chat (`producer/chat.ts`), canvas saves (`projects/canvas.ts`, `canvasEditMode`) and uploads. They gather in `assistant/changesets/pending.json`, which also holds the one merge. Every read-modify-write of it holds `withPending` (a re-entrant per-project lock). A background job never inherits its starter's lock (`startJob` runs in `withoutLocks`).
- **Merge your changes** (spec §10.4) is a state machine: `mergeStateOf` decides the state, `mergeMoves.ts` is the move table, `performMergeAction` (`mergeControl.ts`) checks every action with `move()` and is the only route that changes a merge. `mergeRecord` builds the `MergeRecord` (`shared/src/merge.ts`) the page renders.
- A merge is a job of rounds (`drive`). Each round is `runRound` (`merge.ts`): stages `STAGES` (plan, sauce, gate, draft, review, catch-up, pictures, fact-check, summary) or `SQUASH_STAGES` (edit, proofread) for a squash merge, which is one pass: only a full merge has rounds (`hasRounds`) and a Producer's write-up. A squash's account is written from its records (`squashAccount`), and what the Proofreader noticed becomes suggestions the author approves for a full merge. An as-is merge (`asIs.ts`, `asWritten`) saves the author's own edits with no model call and no review. `roundOutcome` decides another round, approval, or accepting by itself. Accepting is `acceptStage` (`accept.ts`).
- **The review** (`review.ts`, `passages.ts`; `patterns.ts` for the exact replacements the author teaches it to accept or reject): the author accepts or rejects each change unit (`unitsOf`: a passage of a changed chapter, or a whole file) and answers each open decision (`decisionsOf`). `saveReview` keeps it on the merge; accepting applies it: rejections and decisions become intents for the next merge. `continue` (another round, bigger budget) is offered only while `producerWants` says more. Anything that needs the author must be a decision, never only a note in the report.
- **Pauses are resumable.** Each stage works on a copy of the round state and commits it when done; the state and every model call (keyed by `memo`) are saved in `MERGE_WORK`, so a resumed or restarted merge pays only for unfinished work. `pauseFor` (`mergePause.ts`) classifies errors by who must act (`PAUSE_REASONS`). The job never throws: how it stopped is written on the merge.
- Intents lock when a merge starts; later ones wait. Changing a locked intent calls `putAwayMerge` (archive, cancel, back to Configuring). Abandoned change-sets are archived, never deleted.
- Every planned item ends as a change or a finding (`accountForPlan`).
- **Writers return edits, not whole files** (`fileWrites.ts`): exact find → replace passages, whole `content` for new or rewritten files, or `remove`. Edits that don't match go back to the same agent once (`<purpose>-fix`); what still fails is an escalated finding. Matching is exact text, never reading words.
- The author's canvas edits to the current draft are applied directly (`authorDraftEdits`) before any writer runs.
- A later round starts from the reviewed proposal (`reworkBase`, `seeded`): its files are seeded into the round, and agents change only what the comments ask.
- New and rewritten chapters use the ensemble (`ensemble.ts`): every active `candidate` with a key drafts, critics check each, the `composer` writes the final chapter. Edits use the single Drafter.
- Writers see an index of the draft (`summaries.ts`, one summary per exact chapter text) and read chapters on demand (`runAgent`'s `library`).
- When the author delegates in chat, the Producer appends a rule to `assistant/authorizations.md`; every merge brief includes it, and the summary reports `decisions` made under it.

**Keep-exact** (`projects/keepExact.ts`): text the author asked to keep word for word. **Nothing parses the story's text**: no string matching or word splitting decides what is kept or changed, because it must work in any language. Those judgments are rules for agents.

**Agents.** A Markdown file `assistant/agents/<name>.md`: YAML front matter (`AgentConfigSchema`: provider, model, effort, maxTokens, role, active, onIssue) and the prompt. Templates in `agents/templates.ts` are SkAIWriter's defaults and never changed by a project; `loadAgent` seeds missing standard agents. Settings are validated against `providers/llm/capabilities.ts`. Optional roles (candidate, critic, simulator, partner) can be switched off; any active critic joins every review.
- `agents/runner.ts` `runAgent`: checks the spend cap, builds the system prompt (`conventions.ts`, then the agent prompt, then `assistant/coaching/<name>.md`), calls the model, validates the reply against a zod schema (re-asks on a broken reply), traces the call, saves brief and reply to the run folder.
- LLM-facing zod schemas must not use optional fields (strict mode requires every property).
- Coaching goes in `assistant/coaching/`; held-out cases in `assistant/regression/<agent>/cases/` are never put in a brief.
- `partner` (the Maverick) and `search` options let an agent ask for ideas or web results once, then answer again.

**Model calls.**
- One key for any provider runs everything: `DEFAULT_MODELS` (registry) names each provider's model, and must be priced. A step that needs a model calls `requireModelKey()` before it records anything or starts a job; the `NoModelKeyError` reaches the page as `MODEL_KEY_NEEDED`, where `ModelKeyDialog` asks for a key and the client repeats the request.
- `maxTokens` is the answer budget; every request adds `THINKING_ROOM` for thinking, capped at the provider's limit. **Never ask a model to fit a budget; split the job.** Long single calls are the fragile part.
- **Prompt caching is a prefix match.** `LlmRequest.system` is segments, most shared first: `CONVENTIONS`, shared material (`context`), then role and coaching; the task goes last, in the brief. **Never put anything per-call in `context`.** `mergeMaterial` builds a merge's material once, byte for byte.
- **Never send Claude a structured-output schema** (`output_config.format`): a different schema invalidates the cache, and every step has its own. The schema goes in the brief; `runAgent` extracts and validates.
- Resilience: stalled Claude streams end after `STALL_MS`; dropped connections retry once; busy services (429, 5xx) are waited for (`BUSY_WAITS_MS`); a cut-off reply's text is saved in the run file.

**Merge review** (`critique.ts`): `runCritics` runs Continuity and every active critic, then mechanical timeline checks; findings keep a fixed order (the Drafter rebuts by index). `reviewCycle` runs up to `MAX_REVISION_ROUNDS` of revise, adjudicate, recheck. Voice, timeline, provenance and fact-check contradictions go to the author as questions, never for rewriting. `factCheck.ts` checks real-world claims through `providers/search`.

**Sauce helpers** (`sauce/`): `provenance.ts` (fact tags `{domain · source · status · modality}`), `timeline.ts`, `viewpoint.ts` (`sliceViewpoint`, the deterministic filter for viewpoint snapshots: test any change against leaks), `overlap.ts`, `authorVoice.ts`.

**Background jobs** (`projects/jobs.ts`): merges, audio, format research and builds run through `startJob` in an `AsyncLocalStorage` context, so every model call reports itself and stops on cancel. Code that tolerates one agent failing must rethrow `stopsTheRun(err)`. Every job, and every model call, holds keep-awake (`providers/power`, `caffeinate` on macOS); check `pmset -g log` before debugging connection pauses. Jobs live in memory.

**Provenance** (`changesets/provenance.ts`): each version's `provenance.json` records the author inputs acted on (with SHA-256), comments, decisions, model calls, ensembles, web sources and a hash of every file, chained to the previous record. `verifyProvenance` re-hashes on every report. Older versions are rebuilt and marked `reconstructed`.

**Features** (spec §10):
- **PDF builds** (`build/`, `providers/print/`): the `designer` agent writes all CSS for plain HTML (`bookHtml`, `BOOK_STRUCTURE`); Chrome (puppeteer) prints; pages are rendered and reviewed as images. The printer paginates (`--split`, `--page-side`), fits type (`--fit-min`), measures overflow, and imposes sheets (`impose.ts`). Layouts must be general: CSS targeting one chapter fails the round. Code sent with `page.evaluate` is a string (tsx adds helpers the browser lacks).
- **Included in Publication** (`projects/publication.ts`): anything made for readers reads the draft through `readPublished`, never `readDraft`; excluded names are in `project.json`. An output made with a different set is out of date.
- **Rename files** (`changesets/renameDraft.ts`; name rules in shared `draftNames.ts`): saves the next version with the same text under new names, no agent, through `saveVersion` like every commit. Anything new that is kept by draft file name must follow a rename there.
- **Covers** (`build/cover.ts`, `coverGeometry` in shared), **Ebook** (`build/ebook.ts`, EPUB 3, no model call), **reading aloud** (below), **derivatives** (`producer/derivative.ts`), **snapshots**, **clone** and **rename**.
- **Sequels** (spec §10.13): `producer/sequelStart.ts` makes the new project (the one cut; it asks no model); `sequelWork.ts` has the agents judge old sauce against the previous book, every quotation looked up in the text (`Quotations`) and finished calls kept (`memo`); `sequelState.ts` keeps the judgements and the author's steps, and `outcome` always works out what is in from them, so an undo only drops a step. `changesets/previousBook.ts` is all a merge or chat knows of the earlier book: `previousMaterial`, `previousChapters` (opened on demand), `keepPreviousFacts` (puts back `previous` facts a write dropped). Nothing writes to `assistant/previous/book-<n>/` after the project is made.
- **Search** (`projects/search.ts`, spec §10.12): exact words after folding case, accents, quotes and spacing, with offsets into the text the canvas shows (`waitingEdits`). A new folder the author can read must be added to its places.
- **Reading aloud** (spec §10.11, `producer/speech.ts`): `planFor` works out the pieces (`speechText.ts`) and their cache keys, the same for the estimate and the reading. `readPiece` reads each one, has it transcribed (`providers/transcribe`), compares it with the text (`speechCheck.ts`) and reads it again while words differ. OpenAI's voice (`providers/tts/openai.ts`) is a realtime model: it converses unless held to the text, and its own transcript claims words it skipped, so only a separate transcription counts. Names are respelled from `projects/pronunciation.ts` in what is sent, never in the draft.
- **Listen and edit** (`producer/listen.ts`): narration a passage at a time; the conversation is OpenAI's realtime model over WebRTC, with a sideband WebSocket on the server for tools and usage. The server owns where narration is. Never leave a call open without a session.
- **Saving to GitHub** (spec §10.7, `projects/github.ts`): a click commits and pushes the project folder, which is its own git folder (`.git`, plus `README.md` and `.gitignore` rewritten each save; all hidden from the tree and snapshots by `isAppRootEntry`). Git is `providers/git` (isomorphic-git, on the real folder from `StorageService.localPath`); sign-in (device flow), owners, repos and repo creation are `providers/github`. Open from GitHub (`openProjectFromGitHub`) clones into a hidden `.opening-*` folder and names it only once it is a whole project; the examples are `EXAMPLES`. Get latest (`getLatestFromGitHub`) fetches and resets to GitHub's `main` when this computer has no work of its own; otherwise only on request, after a snapshot. Opening a project asks GitHub afresh (`?fresh=1`); everything else trusts an answer for `REMOTE_CHECK_MS`. The token is `GITHUB_TOKEN` in `.env`. Tests push to a real local `git http-backend` (`gitHttpServer` in helpers); a git call that waits on it must not block the process.
- **Pictures** (`projects/pictures.ts`, `producer/images.ts`): a draft line `![caption](images/<id>)`; attempts in `assistant/images/<id>/`, chosen pictures in `output/vNNNN/images/`, never in `draft/`.
- **Producer chat memory** (`producer/chatHistory.ts`): older turns fold into a running summary; long pastes are saved as uploads that intents carry whole into a merge.

**Tracing and cost** (`trace/`): every external call appends one OTLP/JSON span to `trace/spans.jsonl` through `recordLlmCall`, `recordWebSearch` or `recordSpeech`; never build a span by hand. Cost is always recomputed from spans and `config/prices.json`, never stored; unpriced items count $0 and are flagged. `budget.capUsd` is the hard stop (`checkSpendCap`). Anything that costs money shows an estimate and waits for a click.

**HTTP** (`routes/`): Fastify on 127.0.0.1. `routes/localOnly.ts` refuses any request whose Host or Origin isn't this machine (DNS rebinding, cross-site pages). Project ids are workspace-relative paths, base64url-encoded (`encodeProjectId`). Error classes map to status codes in `routes/errors.ts`.

**Frontend** (`frontend/src`): React 18, TanStack Query v5, react-router 7, Tailwind 3.
- Colors are semantic tokens (`bg-surface`, `text-muted`), never raw palette classes.
- Talk to the backend only through `api/client.ts`. Business rules are decided on the backend and shown by the UI.
- The merge page (`components/merge/`) renders the `MergeRecord` only, through `MergeClient`; sample records for every state are in `__tests__/mergeSamples.ts`.
- Menu items that are unavailable stay visible with a `disabledReason`. Hover help uses `InfoTip`.
- Sound plays through `AudioPlayer`, or calls `applyAudioOutput` (`lib/audioOutput.ts`) first: the device chosen in the project settings, kept per browser.
- Unsaved editor text is kept per project and file in localStorage (`lib/drafts.ts`).
- Effects use block bodies (Chrome's `scrollIntoView` returns a Promise).

## Engineering policy

`backend/src/__tests__/architecture.test.ts` enforces most of this on every `npm test`, including no runtime import cycles in the backend.

**Layers: platform, app, HTTP, UI.** Dependencies point one way: UI → HTTP → app → platform.
- **Platform** (`storage/`, `providers/`, `trace/`, `env.ts`, `logger.ts`, `concurrency.ts`): generic services that know nothing about projects, sauce or agents. When it needs something from the app, it declares an interface (`StorageService`, `TraceSink`, `LlmProvider`).
- **App** (`projects/`, `changesets/`, `agents/`, `sauce/`, `producer/`, `build/`): domain logic. Never imports `routes/` or Fastify.
- **HTTP** (`routes/`, `server.ts`): parse with zod, call one app function, return its result.
- **UI** (`frontend/`): presentation only.
- **Contract** (`shared/`): every type that crosses HTTP lives once in `@skai/shared` (`shared/src/api.ts`).

**One definition of each thing.** Search before writing a helper, message, type, prompt, schema or UI pattern; reuse or generalize. One zod schema feeds both the strict JSON schema and validation. Words are counted and compared only with `wordsOf`/`wordCount` in shared. Tests share fixtures through `__tests__/helpers.ts`. Deliberate exceptions are commented (the fake server's canned replies).

**Each piece of work makes the next easier.** When a bug reveals a class of mistake, fix the instance and add a guard (a test, an architecture check, a tighter type). When a real run teaches something non-obvious, write it as a comment at the exact spot in the code. Prefer checks over reminders.

**Style.**
- Log with `createLogger(module)` (Pino), never `console`.
- Read config only through `env()` in `backend/src/env.ts`.
- No `any`, no `ts-ignore` or `eslint-disable`, no TODO stubs.
