# SkAIWriter: Requirements Specification

Nov 28, 2026 · @Michael Cain Finley

## 1. Purpose and scope

SkAIWriter is a web tool in which one author and an AI assistant, the Producer, develop a written work together, organized into projects. The author supplies ideas, direction and text. The Producer writes, merges and checks the work against a structured model of the project called sauce.

Three ideas define the product:

- **Sauce.** A structured record of everything true in the work, kept apart from the prose, with the origin of every fact recorded.
- **Change-sets.** Every change is proposed as a reviewable set and merged across sauce and draft together, like a git merge but for the specific genre and audience.
- **A supervised team of agents.** The Producer farms work out to single-purpose agents, each with its own model, parameters, prompt and coaching.

The tool must serve very different kinds of work: a novel, a novella, a screenplay, a press release, a prediction for the new year, a strategic plan.

**How to read this document.** It states requirements only. It does not choose a language, framework, model or file format. "Must" marks a requirement the author stated or agreed. "Proposed" marks a design suggestion the author has not explicitly confirmed; the main ones are collected in section 14. Appendix A holds the author's original words and wins over this document wherever the two disagree.

**Out of scope for the first version:**

- More than one user per project.
- Speech-to-text input.
- Storage anywhere other than the local file system.
- Secondary outputs that are kept in step with the draft.

## 2. Glossary

These terms have one meaning throughout the product, its prompts and its interface.

| Term | Meaning |
| --- | --- |
| Author | The one human user. Also called writer or user; all the same person. |
| Producer | The assistant the author talks to. The only required agent; it supervises all the others. |
| Project | One work in progress with exactly one intended output. |
| Sauce | The structured model of a project: characters, timeline, map, physics, relationships, plot, style and genre profile. Used without "the". |
| Fact | One assertion in sauce, tagged with where it came from and how far it can be trusted. |
| Draft | The living text of the project's output, which the author and Producer review and update. |
| Intent | One thing the author wants added or changed, stated in chat or made as a direct edit. |
| Change-set | The pending group of intents, plus the Producer's proposed edits to sauce and draft that carry them out. |
| Merge run | The Producer's work of turning a change-set into one consistent proposal across sauce and draft. |
| Commit | The author's acceptance of a reviewed change-set, which makes it permanent and creates a new version. |
| Version | An incremental copy of the draft, saved at each commit. |
| Build | Generating a PDF of the current draft. |
| Derivative | A one-off secondary output such as a blurb or cliff notes. Not maintained afterwards. |
| Snapshot | A saved copy of the whole project that can be restored later. |
| Agent | A worker with one objective and its own model, parameters, prompt and coaching notes. |
| Viewpoint snapshot | The slice of knowledge and personal state available to one character at one time and place. |

## 3. Project lifecycle

A project can begin almost empty, but the Producer may not write draft prose or run a build until the author has supplied every required field.

1. **Create.** From the project chooser the author adds a project. A new-project dialog asks for a few key fields, starting with the target format (press release, novella, screenplay and so on). Every field can be left blank at this point, including the name.
2. **Seed.** The author gives a starting point. It may be an idea ("what if every home had a small fusion furnace..."), a paragraph of their own prose in a narration voice, or just a pointer to the genre. The Producer starts sauce from it.
3. **Pass the gate.** Brainstorming and building sauce are allowed straight away. Before writing draft prose or running a build, the Producer checks the required fields and asks the author for any that are missing. The target format decides which fields are required.
4. **Work.** The author and Producer repeat the change-set loop in section 7: gather intents, merge, review, commit.
5. **Build.** On request, the Producer generates a PDF of the current draft.
6. **Derive.** On request, the Producer generates a one-off derivative such as a blurb or cliff notes. A derivative is not stored with the draft and is never updated by later change-sets.
7. **Snapshot and restore.** The author can save a snapshot at any point. Restoring an old snapshot first saves a snapshot of the current state automatically, so a restore never loses work.
8. **Clone.** The author can clone a project and continue it as a separate project.
   A **sequel** (§10.13) is different: a new project that starts after this one's ending.
9. **Rename.** The author can rename a project. The name is the project's folder; the working title, used in the book, is a separate field. When renaming, the author can change the working title to the new name too, which is offered by default when the working title matched the old name. That change is recorded as the author's own field change.

**Required fields (proposed).** Working title, target format, audience education level, audience maturity level, target length, genre and subject matter, and level of sophistication. Further fields may be required by a given format.

## 4. Project folders and the storage service

Every project has four folders, and every read or write of them goes through a storage service so the files can later move to a database or Google Drive.

```
<project>/
  author/       Only what the human provided: typed input and uploads
  assistant/    Whatever structure the Producer wants to keep
  output/
    v0001/      One sub-folder per committed version of the draft
    v0002/
  trace/        Every API call in OTEL format, plus the running cost estimate
```

| Folder | Rules |
| --- | --- |
| author | Holds only input from the human: chat messages they typed, files they uploaded, and direct edits they made in the canvas. It is an append-only audit trail. No agent edits or deletes anything in it. |
| assistant | The Producer decides the structure. It holds sauce, agent definitions, coaching notes, regression cases, pending and archived change-sets, and agent conversations. |
| output | Version sub-folders containing incremental drafts. A version is never changed after it is written. |
| trace | All API calls in OpenTelemetry format and the running estimate of AI cost for the project. Append-only. |

**Storage service requirements:**

- No component touches the file system directly. Everything goes through one service interface.
- The first implementation stores to the local file system. The interface must not assume one, so that a database or Google Drive can replace it.
- Project files are human-readable text, so the author can open and edit any of them in the canvas, and so they diff cleanly when git collaboration arrives (section 13).
- API keys and other configuration live outside every project folder.

**Proposed placements.** Build PDFs sit in the version folder they were built from. Derivatives go to `output/derived/`, each stamped with its source version. Snapshots go to a fifth folder, `snapshots/`, which the storage service manages and which is itself left out of snapshots.

## 5. Sauce

Sauce is the single structured record of what is true in the work, who knows it, and where each fact came from. The Producer keeps it separately from the prose and checks every change against it.

### 5.1 Layers the author can see and edit

Sauce organizes the work into its layered parts: character sketches with back stories, the overall plot line and sub-plots, and the constraints below. The draft itself is the top layer. The author can open and edit any layer, or ask the Producer for a change and let it ripple through all of them.

### 5.2 Constraint domains

The Producer tracks these separately. The attributes listed are examples the author gave, not a fixed schema.

| Domain | What it covers | Example attributes |
| --- | --- | --- |
| Characters | People in the work, in all their mess | Born traits and learned behaviors; assets; health concerns; family and friends; goals; skills; dimensions such as relatability and empathy, spirituality, thoughtfulness, intelligence, pace |
| Relationships | Typed links between characters, each with many attributes | Friend, family, love, co-parent, best friend, communal or roommate, colleague |
| Map | Geography of the work | Weather, connectivity, travel time, time zone, landscape, population density, animals, air quality, habitability and hospitality, wilderness and civilization |
| Timeline | Events, and who knows what when | See section 6 |
| Physics | The rules of how the world works, real or invented | A premise such as "every home has a small fusion furnace" and what follows from it |
| Style | One or more styles, since a work can have many | Diction and sentence structure; scene setup and action; dialog and narration; chapter formation |
| Genre profile | What the target audience and the corpus of similar work imply | Audience, subject matter, length, sophistication |

### 5.3 Provenance on every fact

Every fact carries four tags. Without them, the consistency checks would enforce the AI's guesses against the author.

| Axis | Values |
| --- | --- |
| Domain | Real world; story world; one character's belief |
| Source | Author; web, with a citation; AI |
| Status | Committed in the draft; planned by the author but not yet written; proposed in a pending change-set |
| Modality | Fact; forecast; opinion |

Genre decides which axes are enforced and how strictly:

- A press release needs every real-world fact cited and signed off by the author.
- A novel mostly needs internal consistency, with real-world checks only where the story touches reality. Jane must be old enough to remember Vietnam.
- A prediction or a strategic plan must keep fact apart from forecast.

A fact whose source is AI is weaker than one from the author or the committed text. Agents must not treat it as established.

### 5.4 Sparse and dynamic

- An attribute exists only when the text commits to it or the author decides it. There are no empty templates to fill in.
- Broad attributes are known early: intended length, audience education level, audience maturity level.
- Dynamic attributes, invented for one project, are what make the work unique. The Producer must be able to add new kinds of attribute to a project at any time.
- Transient state, such as a character's mood or when she last worked out, is inferred on demand. It is written to sauce only if the draft uses it.

## 6. Braided time and viewpoint snapshots

Time is a thread that runs through every character and every place independently. Threads braid when characters are together or when they talk, and stay separate when they are apart, lacking information or still discovering it.

### 6.1 The braid

- Every event has a time, a place and participants.
- Each character's thread records what that character knows or believes, and when they learned it.
- Sauce keeps separate versions of a fact for characters who are apart. Two characters may hold different beliefs about the same thing at the same moment.
- Knowledge passes between threads only when characters are together or communicate. The passing is itself an event on the timeline.
- Each place has its own thread too, since its state changes over time.

### 6.2 Errors this makes checkable

- A character acts on something they cannot yet know.
- A character is in two places at once, or travels faster than the map allows.
- A time zone, age or date does not add up.
- Something in the story contradicts real history where the story touches it.

### 6.3 Viewpoint snapshots

Agents must be able to "experience" the "reality" from one character's perspective at one specific time. A viewpoint snapshot is a query on sauce that takes a character, a time and a place, and returns three layers:

1. **Real-world truth** up to the time of writing, for historical accuracy.
2. **Fictional truth** in the world of the project, as known to the characters present, up to that moment.
3. **Personal history** of the viewpoint character that the others do not know: how much money she has, whether she feels good, when she last worked out, what she is worried about, whether she is afraid.

The author's example: ask how Jane would react to Michael at a cafe in Paris in 2047. For a scene set in the future, real-world truth stops at the time of writing and the project's fictional truth carries on from there.

Requirements:

- A snapshot can be taken at any time and place in the braid.
- An agent working from a snapshot receives only that slice of sauce. An agent that could see everything would leak what the character cannot know.
- Scenario modeling of this kind is central to the product. It is what makes the work believable, interesting and accurate.

## 7. Change-sets and the merge

Nothing changes the draft or sauce except through a change-set the author has reviewed and accepted. That one rule is what lets the Producer have complete freedom to manage the process and propose changes.

&#91;embedded content: change-set loop · 4 steps, 2 branches\]

A comment sends the change-set back for re-work as often as needed. Only acceptance writes to the project.

### 7.1 Gather

As the author works, the Producer captures everything they write and collects it as intents in a pending change-set. Intents come from three places:

- **Chat.** Direction ("now make a chapter about Sherry's trip to the beach... make sure she gets a sunburn... but otherwise, have fun"), a suggested turn of phrase ("lets say amy likes 'logical fun'"), or verbatim text to integrate.
- **Canvas edits.** Direct edits to any file, whether draft or sauce.
- **Uploads.** Text the author wrote offline.

An intent can be small or sweeping: 1,000 new words at the end of the draft, a character's gender changed, Jane made ten years older, Roger given French so he can flirt with the waitress in chapter 6. One change-set usually holds several, built up over many turns of the chat. While gathering, the Producer may draft provisional text and discuss it; all of it stays pending.

### 7.2 Merge run

The whole set then gets the full merge treatment. The Producer manages the run as it sees fit, within these rules:

1. Structural changes resolve in sauce first. Jane's new age is settled before any prose is touched.
2. Intents are checked against each other, since one may change what another can mean.
3. The change ripples through every layer it touches: character sketches, plot and sub-plots, constraints, and the draft.
4. Agents verify timelines, fact-check where needed, and look for contradictions and inconsistencies, judged for the specific genre and audience.
5. Conflicts are resolved automatically until a decision is needed that lies outside what the author has authorized or stated. Those decisions go to the author.

### 7.3 Review

The author reviews the proposed diff before anything is committed.

- The diff covers sauce and draft together.
- It can be read as highlighted markup, or listened to read aloud. Read-aloud starts only when the author clicks for it (section 11).
- Each intent is separately reviewable, with dependencies between intents shown. The author can keep Jane's age and reject Roger's French.
- Where the diff rewrites a sentence the author typed verbatim, it says so. This is information, not a block.

The author then does one of three things: accepts; comments, and the Producer re-works the change-set, as many times as it takes; or abandons the change.

### 7.4 Commit

On acceptance, sauce is updated, the new draft is written to a new version folder in output, and the change-set is archived with its intents, diff and decisions.

**Must (2026-12-04): the author accepts or rejects each area.** The review opens with a table of every changed file (draft first, then sauce), each with Accept or Reject and, when rejected, an optional reason. With nothing rejected the author accepts and commits. With something rejected they choose:

- **Re-work now:** the merge runs again, starting from the accepted files and redoing each rejected one to meet its reason (or leaving it as it was, when no reason was given). The run sees the rejected text so it does not propose it again.
- **Add to a new change-set:** the accepted files commit as the next version, and each rejected file becomes an intent in the next change-set, carrying what it was for and why it was rejected. When a draft file is rejected, sauce the run added from the draft waits too, because it may describe what was rejected; pictures planned in a rejected chapter are not made.

Rejections are kept in `author/` and on the archived change-set. See A.11.

**Must (2026-12-04): one command area.** Every choice on the review page is made in one place at the top, "How do you want to integrate your work?": the area table, applying the Producer's recommended fixes, a comment (also for answering the Producer's questions), dropped intents with Restore, Run merge, Abandon and Accept. It says in plain words what will happen, and, when the proposal can't be accepted, exactly why. The rest of the page is for reading. Dropping an intent and abandoning ask first. Requests written for the author (the fixes, rejections) are never shown as their own comments. Checker findings are grouped by what the author does with them: for you to decide, problems still open, and notes and settled findings. When the Producer recommends changes not yet in the draft, the area asks about them first: accept them and merge again, continue the merge without them, discuss them with the Producer in chat (the chat opens with them ready to send; the proposal stays as it is), or abandon the merge. A fifth choice, auto-accept the recommendations until they are minor, asks first for the most rounds, the level of recommendation to move on at (none, minor or moderate, as the Producer rates them), a budget for the whole run, and whether to commit or wait at the end; it never commits while the Producer has questions or a checker sent something to the author. The page shows when auto mode is on and which round it is on, with a way to stop it, and afterwards says how it ended. Every action in the area has one style and says what it does. The rest of the page is folded sections, each change in Proposed changes can be accepted or rejected there too, and a changed file opens in a dialog rather than jumping down the page.

### 7.5 Nothing the author wrote is sacred

A change-set may overwrite anything the author wrote earlier, including verbatim text. The originals stay in the author folder as an audit trail and are never altered.

**Must (2026-11-29): the exception is text the author asks to keep exact.** When the author tells the Producer to use an exact phrase, or that some content must stay unchanged (a turn of phrase up to whole chapters), the Producer stores it in a designated keep-exact corpus. Every writer uses kept text word for word, and the checkers report any alteration. When a change would require altering a kept item, no agent rewrites it: the merge asks the author, who releases the item or adjusts the plan. The Producer adds to the corpus only on the author's explicit instruction, judged by rule, not by inspecting the text, so it works in any language. See A.7.

## 8. Agents

The Producer is the only required agent and the only one the author talks to. Every other agent is a single-purpose worker that the Producer spins up, briefs and supervises.

### 8.1 The Producer

- Converses with the author and captures intents.
- Runs merges and decides which agents a task needs.
- Creates agents, including new ones the author asks for at any time.
- Supervises every conversation between agents so none goes off the rails.
- Raises an issue to the author when something critical needs re-work or a big decision is needed.

### 8.2 Roster

The set of agents is dynamic. Some are preset and some are created when a need appears. The author left the choice of always-present agents to the design; the roster below is proposed.

| Agent | Objective | Present |
| --- | --- | --- |
| Producer | Work with the author; supervise everything else | Always (required) |
| Drafter | Write and revise prose. The only agent that edits the draft | Always |
| Continuity | Keep sauce, and check drafts against timeline, map, physics and characters | Always |
| Voice | Compare prose with the author's own writing and catch generic AI prose (section 9) | Always |
| Audience | Speak for the genre and the reader: what is appropriate, how long, how sophisticated | Always |
| Fact-checker | Check real-world claims, using web search | On demand |
| Copy editor | Grammar and diction | On demand |
| Plot | Plot design, structure and story arc | On demand |
| Humor | Find and sharpen what is funny | On demand |
| Viewpoint simulator | Answer as one character from a viewpoint snapshot (section 6.3) | On demand |
| Author-requested | Anything the author asks for, such as a hero's journey agent that reviews the story arc against epic tales | On demand |
| Draft candidates | Each writes its own draft of every new or rewritten chapter for the Composer. Open-ended: the author adds any number, each on any model with its own stance, and switches them off or removes them (2026-12-05, A.12). Defaults on Claude, GPT, Gemini and Grok | While switched on |
| Maverick | The Producer's creative partner: rich, surprising options and a second voice to break ties. The Producer may consult it when the author's direction leaves a choice open and gives little to go on, and decides for itself whether to use it; the author sees what was asked and offered, and can switch it off (A.12). Grok by default | While switched on |

### 8.3 Design rules

- **One objective per agent.** Objectives that pull against each other go to separate agents. One agent adds texture while another keeps it short.
- **Critics report; they do not edit.** Only the Drafter changes prose. This prevents agents from undoing each other's edits.
- **Every task has an explicit brief** from the Producer: the objective, the slice of sauce and draft the agent needs, and the form of the answer.
- **Each agent is separately configurable:** its own model, parameters and prompt, so the author can use different models for different jobs.
- **Agent definitions are files** in the assistant folder that the author can open and edit.
- **The always-present roster stays small,** because every agent call and every message between agents costs money.

Background for these rules: Anthropic's account of [building its multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system) and the Berkeley study [Why Do Multi-Agent LLM Systems Fail?](https://arxiv.org/abs/2503.13657)

### 8.4 Disagreements between agents

Agents can message each other when they disagree. A grammar enforcer may object to poor word choices in dialog that are right for that character's education and background. An audience representative may argue with the creative source about what suits the audience.

- The Producer supervises every such conversation.
- Housekeeping controls apply: default precedence rules (character voice outranks grammar inside dialog), a cap on the number of rounds, and clear triggers for escalation.
- Disputes are also judged on merit, not by precedence alone. That is how interesting things can happen.
- A dispute has three possible outcomes: one side prevails; the two settle on a compromise; or the anomaly is raised to the author as a **possible feature**. A character with little education who uses a big word may be a window into high intellect.
- If the author keeps a possible feature, it is recorded in sauce as a trait, and the checkers stop flagging it.

### 8.5 Coaching and regression

The author and the Producer perfect each agent over time by coaching it when it misses something or could take a different approach.

- Coaching is stored as broad principles. An agent is never shown worked examples that it could start lifting directly into the story line.
- The cost is accepted: an agent's edits may be a little more meta and take a few more turns.
- Each coaching event also produces a regression case. Regression cases are a held-out test set that the agent never sees.
- After any change to an agent's prompt, model or parameters, the regression cases are run to confirm earlier lessons still hold.

### 8.6 Agents across projects

- The author can tell the Producer to bring one or more agents in from a different project.
- An imported agent is a copy, with its origin recorded, so coaching it in one project does not change it in another (proposed).
- Cloning a project carries all of its agents and their coaching with it.

## 9. Author voice and GenAI drift

The Producer definitely writes, so the product must detect prose that reads as generic AI output and raise it to the author for intervention.

The author's involvement ranges widely, and all of it is valid:

- **Coaching the story along.** "Now make a chapter about Sherry's trip to the beach. Somewhere in there make sure she gets a sunburn because we need that in the next chapter but otherwise, have fun."
- **Suggesting turns of phrase.** "Lets say amy likes 'logical fun'."
- **Typing verbatim output text to integrate.** "Honza thought the silence was delicious, but like the Prague night cold, too dark and long to be without a drink."

The concern is work that becomes too GenAI-based, especially with models that are highly RLHF'd. Requirements:

- The Voice agent compares proposed prose against the author's own writing.
- Its benchmark is the author folder, never the current draft. Overwrites of the author's text therefore cannot erode the benchmark.
- When prose drifts from the author's voice toward generic AI style, the Producer escalates to the author. It does not quietly re-generate.
- Phrase suggestions from the author are recorded in sauce as style facts, so every agent can use them.

Proposed additions:

- The Voice agent runs on a different model from the Drafter, so it is not judging its own habits.
- The Voice agent reports, per chapter, how much of the text is still the author's own wording.

## 10. User experience

The top level offers two choices, Config or Choose project. Inside a project, the author works in one view with the canvas on the left and the chat drawer on the right.

| Screen | Must provide |
| --- | --- |
| Config ("AI keys", the key icon at the top right of every screen) | Entry of API keys. Other settings will be added later. |
| Choose project | A project folder tree, with the options to add a folder or add a project. |
| New project | A dialog asking for a few key fields, starting with target format. All may be left blank (section 3). |
| Project home, where a project opens | From the top: the work's numbers (words in publication, chapters, unmerged changes, spend); **Review and merge changes**, only when a merge exists or intents wait, saying which; **Ready to publish**, only when there is a version. With none of these, instructions to chat with the Producer to get started. Its account of the merge is the merge record's (section 10.4), so it never disagrees with the merge page. |
| Project view: canvas (left) | The file tree for this project. The author can navigate to any file and view or edit it. Edits are tracked until the commit merge. |
| Project view: chat (right) | Conversation with the Producer, through which the author can do everything in this document. Chat also tracks edits until the commit merge. |

The author's ways of working that the project view must support:

- See and edit any layer of the work directly, or ask the Producer for the change.
- Review a change-set as highlighted markup.
- Click to hear text read aloud. Speech never starts on its own, because a misunderstanding could cause large cost and delay.
- Accept a change-set, comment on it for re-work, or abandon it.
- Save a snapshot, restore one, run a build, and ask for a derivative.
- Ask for a new agent, coach an existing one, or bring one in from another project.

Proposed additions:

- A visible indicator of pending changes, with the diff review shown in the canvas.
- A running cost meter for the project.
- Agent prompts and coaching notes shown as ordinary files in the tree, so "view or edit any file" covers them.

### 10.1 Listen and edit

*Agreed 2026-12-01 (Appendix A.8). Phase 1 built 2026-12-01.*

The author can review one file by ear, talking back as they listen. This is for a single draft file, not the whole project.

**Must:**

- Narration reads the file one paragraph at a time, using the existing read-aloud service. It reads the exact text and applies the pronunciation notes. After each paragraph it stops and waits for the author.
- A realtime speech-to-speech model handles the conversation. It does not narrate the text. It must be an Anthropic model if one exists; otherwise OpenAI's Realtime API.
- The author can speak at any point, including in the middle of a paragraph. When the realtime model hears the author start, the narration pauses.
- What the author says is one of three things. The realtime model decides which, by rule; no keyword matching, so it works in any language.
  - **A note** ("let's shorten that", "he'd never talk that way, make it more formal", "change Chicago to New York"). It is captured as an intent anchored to the file, the version, the paragraph and a short excerpt, and is shown in the session's notes list.
  - **A question** ("does she already know he got the promotion at this point?"). It is answered aloud from sauce plus the draft up to the current paragraph, never from later text.
  - **A command**: continue, read that again, go back, or end the session. Buttons and keys do the same.
- Notes go into the pending change-set like any intent. Nothing is rewritten during the session; the author merges and reviews as usual.
- The author can end the session by voice or from the UI.
- Before the session starts, the author sees an estimate and sets a per-session cost limit. The session ends when that limit or the project's spend cap is reached, and after an idle timeout.
- The API key never reaches the browser. The browser connects with a short-lived session token, and the backend controls the session: it runs the tools, traces usage and records what the author said.
- Every utterance's transcript is recorded in `author/` as an author input, so provenance records it with the models that heard it and transcribed it. Recordings of the author's voice are not kept.
- The session is tied to one version. If a newer version is committed, the session ends; its notes keep their excerpts.

**Proposed for later:** "fix it now" (rewrite the current paragraph during the session and read it back), sauce files, a Gemini Live adapter, and a whole-book session.

### 10.2 Pictures

*Must. Built 2026-12-02 (Appendix A.9).* The work can hold pictures, as in a children's book.

- **Placement is the author's.** In a draft file, the author puts the cursor where the picture belongs and chooses **Picture**. A picture is one Markdown line of its own, `![caption](images/<id>)`, so it can be moved like any paragraph.
- **The author iterates on the prompt.** A picture keeps every attempt with its prompt, model, shape and references, and the author chooses which attempt to use. Every prompt is kept in `author/images/` as author input.
- **Models:** the author picks per picture from those with keys: Gemini's Nano Banana Pro (the default; best at consistent characters) and Nano Banana 2.1, and OpenAI's GPT Image 2.6 Sunburst and Flare. The cost estimate shows before each picture, and each is traced and priced.
- **Consistency:** a project art style is added to every prompt, and the author can send earlier pictures as references.
- **Viewing:** in the Read view a picture shows in place and a click opens it in a modal; in the Edit view a thumbnail shows under its line and opens the same modal.
- **Versions:** placing, moving or swapping a picture goes through the change-set. A change-set of nothing but picture changes merges with no model call ($0). Commit copies the chosen picture of every picture in the draft into the version's `images/` folder, so each version keeps the pictures it showed.
- **Writers keep pictures:** every agent is told to keep picture lines as written and move them only with their text. The merge flags a picture a writer dropped, and a placed picture with nothing made for it.
- **PDF:** each PDF build profile says how pictures are laid out (§10.3). Read-aloud skips them.
- **The Producer plans pictures (A.9, second request).** When the author asks in chat, or the format calls for illustrations, Continuity flags it and the Producer plans the pictures after the writing. For each picture it decides where it goes (after a numbered block, so no word changes) and writes the caption, the prompt (each recurring character described the same way every time), the shape, and the earlier pictures to send as references. The author reviews the planned pictures in the proposal and can comment to change them. The author gives the art style in chat (the Producer saves it) or in the picture dialog.
- **Planned pictures are made when the author accepts.** The accept button shows how many and what they will cost. They are made as a background task, a few at a time, each after the pictures it references, and the version is committed once all exist. If a picture fails, nothing is committed; pictures already made are kept, and accepting again makes only the rest.

**Proposed for later:** picture records in the provenance chain, and character reference sheets sent automatically.

### 10.3 PDF builds

*Must. Built 2026-12-04 (Appendix A.10). Replaces the fixed manuscript and book layouts.*

- **Profiles describe the PDF in the author's words** under a name ("Children's book", "Printable draft"). Every project starts with a default set; the author edits them, makes new ones and deletes them, for this project only. Each saved profile is author input in `author/builds/`.
- **A merge never builds a PDF.** In Publish › PDF builds the author picks a profile and runs it on the latest version, after seeing what it may cost.
- **The designer agent lays the book out.** SkAIWriter turns the draft into plain HTML (title page, chapters, text runs, pictures); the designer writes all the CSS from the profile; Chrome prints it.
- **The designer reviews the printed pages** as pictures (every page of a book up to 64 pages, a sample of longer ones), with any box measured as too small for its text, and revises the layout until it matches, at most three rounds per run. Hidden or cut-off text always fails a round.
- **The author gets a link to view the PDF when it is done, and a download button.** Every round's PDF and CSS are kept in the version folder (`builds/<profile>/`), written once.
- **The author can tell the designer what is wrong** ("let's capitalize chapter titles"). The next run starts from the last layout and changes what the note asks; the author can also keep the note in the profile for later builds. A profile's last approved layout is where its next build starts.
- **Layouts are general, so they survive new versions** (2026-12-04, after a build of a new version broke on rules written for single chapters). A rule may never target a chapter by file or position; a mechanical check fails any round whose CSS does. Text that may not fit its box is fitted by the printer: the CSS names a smallest size (`--fit-min`), and the printer shrinks that box's type only as far as it must. What was shrunk is reported to the reviewer and the author.
- **The printer does the page mechanics CSS can't (2026-12-07).** A long passage is shared out evenly over as many pages as it needs, breaking only between paragraphs, so every page can be centred; a box that must start on a left or right page gets a blank page before it when it lands on the wrong side. The printer measures where pages fall; it never reads the words. Before this, the Circle Pond builds went round in circles on picture-left, text-right spreads and centred continuation pages, which CSS alone cannot do in Chrome.
- **What only the author can settle goes to the author, not round after round** (Appendix A.10). The reviewer separates what a layout can fix from what it cannot: two points of the profile that pull against each other, a choice the profile leaves open, or a fault in the book itself (a picture, the words). Those end the run and are shown as "for you to decide". The reviewer sees the earlier rounds' reviews and stays consistent with them.
- **"Talk it over with the Producer"** opens the Producer chat with what the designer raised, ready to add to and send; nothing is sent until the author sends it. The Producer can change a profile when the author asks, or capture an intent for the words or a picture. The author then builds again.

### 10.4 Merge your changes

**Must (2026-12-06).** "Merge your changes" is where the author turns their intents into the next version. It replaces the change-set page of 2026-12-05 and its 19 states, which had grown in layers until authors could not tell what they controlled. The author's words are in A.14; the earlier request, that one place decides the state, is in A.13 and still holds.

#### Principles

1. **The author controls the work.** At every moment the page says what the merge is doing, whether it needs the author, and what the author can do about it.
2. **A merge has its own state and changes nothing in the project until the author approves.** The page says so.
3. **Five states, and no more.** The page is always in exactly one of the five states below. Detail (why a merge paused, which stage is running, what a report holds) lives in open lists under the states, never in new states.
4. **Reassure and guide; never just report.** Every state opens with what is happening and what the author can do next, in plain words. Facts (errors, token counts, model names) are one click away. Nothing on the page is an unexplained error.
5. **Nothing the author made is ever lost.** Intents, comments and edits stay whatever happens to a merge.
6. **Ask before a loss or a cost.** Cancelling and abandoning ask first. Anything that calls a model shows its likely cost and waits for a click.
7. **Gentle, not alarming.** A problem that is not the author's fault is a pause with a reason, never a red banner.
8. **Engine and page are kept apart** (see "The merge record" below), so each can change without the other.

#### The five states

| State | When | What the author sees | What the author can do |
|---|---|---|---|
| **Not merging** | No merge is running and no intents wait | "You're up to date with vNNNN." | Nothing is needed |
| **Configuring** | Intents wait and no merge exists | The waiting intents and the merge's parameters | Choose any or all intents, set the parameters, see the likely cost, start |
| **Running** | A merge is in progress | The stage it is in, the round, the spend so far | Pause (at the next reasonable point) or cancel (after a warning) |
| **Paused** | A merge has stopped and waits to be resumed | Why it paused and who has to act | Resume or cancel; for the Producer's pause, talk it over in the chat; review the last finished round, when there is one |
| **Approving** | A merge has finished and waits for the author | A summary: what changed, how much is left to decide, cost, rounds; the notes, folded away | Review and accept, or abandon; continue merging, when the Producer wants another round |

- The menu item is named **Merge your changes**. It shows the state, and it is marked when the merge needs the author's attention: any pause the author must act on, and Approving.
- **Only one merge exists at a time.**
- The author can leave the page and come back at any time; it always reflects the merge. Chat with the Producer keeps working while a merge runs.

#### Configuring

- The author ticks the intents to include. **Unchosen intents wait for the next merge.** When intents belong together, including them all is the author's job.
- **The chosen intents lock when the merge starts.** Changing an included intent, adding one, or taking one out means restarting the merge: the agents' work so far is put away (a copy archived) and the page returns to Configuring.
- **Unsaved edits are offered first** (2026-12-28, A.23). Before a merge, the page lists each file of the current draft or sauce with text the author typed but did not add, and adds the ones they choose as intents. Starting with any left over asks first. Text typed over an older version is not offered.
- **A merge is always automatic.** A full merge's parameters are: the most rounds, the level of recommendation at which it stops, a budget, whether it stops when a round is no better than the one before, and whether it waits for approval at the end or accepts when nothing is open. A one-round merge is a single pass. There is no separate auto mode.
- **There are three kinds of merge:**
  - **Full:** every stage, from sauce to fact-check. **The only kind with rounds, and the only one where the Producer recommends changes.**
  - **Squash** (2026-12-28, A.21): one nearly mechanical pass. The author's edits go in as typed, their wording requests are made, and the Proofreader corrects what is plainly wrong. No sauce update, candidates, checkers or Producer; a request that changes the story waits for a full merge. It ends in two things the author decides: **file changes**, each accepted or rejected, and **suggestions**, what the Proofreader noticed and did not change, each approved as an intent for a full merge or dropped. It always waits for the review. A rejected change puts the old text back, and becomes an intent only when the author says what they want instead.
  - **As is** (2026-12-28): the author's direct edits become the next version exactly as typed. No agent runs, so it is free, needs no key, and is saved at once with nothing to review. Only the author's own edits of the current version can go in; chat requests, uploads and edits of an older version stay waiting. Sauce changes only where the author edited it.
  - An info icon beside the choice opens a table comparing what the three do.
- An optional note of guidance for this merge, kept as author input.
- Standing delegations ("you work out X") stay in the chat and apply to every merge, as now.

#### Running, and pausing

- **Pause** stops the merge at the next reasonable point, which is the end of the stage in progress. **Paused always means resumable**: a resumed merge continues from what is finished and does not pay for it again.
- **Cancel and abandon are the same thing.** Both ask first, discard the agents' work (a copy is archived), and keep every intent. The page returns to Configuring. Intents are removed one at a time, in Configuring.
- A merge pauses for a reason. Each reason has a code, a plain sentence, and an owner: **the author**, or **a fix outside the app**. The list is open; the author may add reasons, and adding one needs no change to the page. It starts with:

| Reason | Owner | When |
|---|---|---|
| The author paused | The author | The author pressed Pause |
| A service needs attention | A fix outside the app | A key is out of funds or refused, or a provider keeps failing |
| The connection dropped | A fix outside the app | Calls keep dropping or stalling after their retries |
| The spend cap or the merge's budget is reached | The author | The merge has spent its budget, or the next call would pass the spend cap |
| Required fields are missing | The author | The required-field gate found gaps after the sauce update |
| The Producer needs a decision | The author | A contradiction or a continuity choice in the intents that no delegation or guidance covers |
| Something unexpected failed | The author | A stage failed for a reason none of the above names |

- **The Producer's pause** comes after the plan stage, before any drafting, so the question is asked before the money is spent. The author answers in the ordinary Producer chat; the Producer brings what it needs into the merge and resumes it.
- Making an accepted proposal's planned pictures is part of the merge: the page stays in Running, and a failure is a pause.

#### Approving

**Must (2026-12-25, A.17).** The outcome of a merge gives the author clear choices, each with what it means: abandon it, fix what stopped it so it can go on, or review and accept it.

- The summary gives what changed (chapters, sauce files, pictures), how many decisions are left for the author, the cost, the rounds and time, and any problems it met and got past.
- **Review and accept** has three steps. Every choice is saved as it is made, so the author can leave and come back. Nothing in the project changes until the end.
  1. **Changes**, one diff at a time, each accepted or rejected, with an optional reason. A changed chapter is decided passage by passage; sauce, and a new or removed chapter, as a whole file. The author can accept everything still open, the rest of a file, or all sauce, at once. **"Learn this pattern"** (2026-12-28, A.22), ticked with an answer, teaches the review that change's exact replacements (such as two spaces for one): every open change made only of accepted patterns is accepted, and one made only of rejected patterns is rejected. Any other mix comes to the author. A pattern taught both ways is in neither list, and what it had answered comes back. Matching is exact text; it lasts for the one review, and each pattern can be taken back. **A rejected change goes back into the intents** (in a squash, only with a reason), with the reason and a note in front: the author decided to exclude this change from the last merge.
  2. **Decisions**: everything the agents left open, from whichever agent, in one list without repeats. For each, the author does what is suggested, leaves it, or tells the Producer what to do. **What they ask for becomes an intent for the next merge.**
  3. **Save**: what saving will do, in plain words, then vNNNN.
- What the author did not look at is accepted, and a decision they skipped is left as it is; the last step says how many of each.
- **Continue merging** is offered only when the Producer wants another round and a limit stopped it: the merge's budget, or the most rounds. The author sees what a round likely costs and gives a bigger budget; the next round then makes what the Producer still recommends, and the review starts over on its result, which always waits for the author. When the Producer is done, or stuck, it stops and there is nothing to continue.
- There is no "merge again" for a merge that is done: what the author asks for in the review is the next merge.
- **Abandon** asks first; it is the same as cancel.
- **The notes** (the Producer's account, the choices it made under the author's delegations, what the checkers found and what became of it, candidates, sources, cost call by call) are folded under the summary, in sections with a one-line gist each. **Nothing in the notes needs the author**: whatever does is a decision in the review.

#### The merge record: how engine and page stay apart

**Must (2026-12-06), the requirement:** the engine must be free to evolve on the server without tight coupling to the page, and the page must allow experience changes that do not constrain the engine. **Proposed, the design:**

- **The engine** owns the stages of a merge, their saved results, pausing and resuming, cost, and what is allowed next. It knows nothing about how anything is displayed.
- **The page** owns layout, wording, emphasis and what is folded. It never works out the state, decides what is allowed, or branches on an engine detail such as a stage's name.
- **The merge record** is the one thing that passes between them, defined once in the shared contract:
  - **state**: one of the five;
  - **reason** (Paused): its code, its owner, and a plain sentence written by the engine;
  - **progress** (Running): a label and a position written by the engine, shown as given;
  - **actions**: what the author may do now, each an id with the inputs it takes; the page offers only these and sends back an id with inputs;
  - **summary** and **report** (Approving): the totals, and the notes as a list of typed sections.
- **The allowed moves are one table**: state, action, next state. No other code decides a move.
- The page keys its own words to codes and falls back to the engine's plain sentence, and it has a generic rendering for any reason, action or report section it gives no special treatment. So the engine can add any of these without a page change, and the page can be reworded and rearranged without an engine change.
- The engine runs as stages, each with a saved result. Pausing, resuming and replaying a recorded run all use those results.

#### Rules settled while building it (2026-12-06)

- **Between rounds, a limit ends the rounds; within a round, it pauses.** When a round leaves recommendations at or below the stop level, the round limit is reached, a round is no better than the one before, or another round would pass the budget, the merge goes to Approving and its summary says why. Within a round the budget is checked at the end of each stage: once the merge has spent it, the merge pauses before the next stage (reason: budget), and resumes only with a budget above what it has spent. It never pauses for its budget with only the Producer's write-up left to run, since everything else is paid for by then. The project's spend cap stops any single call that would pass it.
- **Required fields pause the merge after the sauce work** (reason: missing fields); it resumes with the drafting once they are filled.
- **A pause asked for during the last stage** is answered by the merge stopping for approval; it does not carry into the next run.
- **Taking the last finished round** of a merge that stopped in a later one asks first, since the stopped round's work is lost.
- **Cancelling a running merge anywhere** (the page, or the Tasks menu) is abandoning it.
- **Problems it met and got past**, in the summary, are pauses for a service, the connection or an unexpected failure that were resumed. A question or the author's own pause is not one.
- **A new or composed chapter rejected whole holds back the sauce the merge added from the final draft**, since that sauce may describe the rejected words. It comes back too, as an intent: bring sauce up to date with the chapters that were kept. For a smaller rejection the sauce stays, and the intent asks the next merge to correct it.
- **After accepting**, the page says what happened: "Saved as vNNNN", or "Nothing changed, so no new version was saved". When a version was saved, a "Success" dialog says so wherever the author is in the project, and closing it goes to the project's home page.
- A proposal made before this page existed is shown as a merge waiting for approval.

#### Changing it

- **The five states change only here**, with the author's agreement.
- **A new pause reason, action, stage or report section** is added to the engine's list and the shared contract. The page needs no change; it may give the new item better words or its own rendering later.
- **Every planned item ends as a change or a finding.** Work is never dropped silently.
- **Wording** follows the principles above: guidance first, facts one click away, the author's terms.

### 10.5 Covers

*Must (2026-12-07, Appendix A.15).* The cover maker makes a printed book's full wraparound cover: one picture whose left part is the back cover, then the spine, and whose right part is the front.

- **The author gives the exact size.** The author enters the trim size (width and height, in inches or millimetres), the page count, the paper's thickness per page and the bleed, and SkAIWriter works out the spine and the full cover: full width = bleed + trim width + spine + trim width + bleed, full height = bleed + trim height + bleed, spine = pages × paper thickness. Common papers are offered with their thickness; any other can be typed. When the printer's own calculator gives a different spine, the author types it and the full size follows. The page counts of the latest PDF builds are offered.
- **The author describes the design** in their own words (the picture, the mood, where things go) and gives the words for the cover: title, subtitle, author, spine text and the back-cover text. The author may send pictures from the book as references and may add the book's art style.
- **The art and the words are made apart (author's choice, 2026-12-07).** An image model paints the wraparound art with no text. The designer agent sets the title, author, spine text and back text as real type over it, and Chrome renders the cover at its exact size, so spelling is exact and spine text stays on the spine. The designer looks at the rendered cover and revises the type until it reads well, at most three rounds a run. Text that leaves its panel (the front, the spine or the back, inside the safe margin) is measured and always fails a round. A space for the printer's barcode can be kept clear on the back.
- **Every run makes a cover version (author's choice, 2026-12-07)**, numbered on its own (c0001, c0002…) and written once in `output/covers/`. Each holds a 300 DPI PNG and a PDF at the exact full size (author's choice, 2026-12-07), the art, the type's CSS, and a record of the size, the words, the design, the model and the prompt. The newest is the current cover unless the author picks another.
- **The author iterates.** From any cover version the author can make another: with new art, or with the same art and changes to the words, the size or the type. A note says what to change ("darker sky", "bigger title"). New art from a note sends the earlier art to the image model as a reference, so it changes what the note asks.
- **Viewing:** the cover is shown with optional guides for the trim, the spine and the safe area. The author can download the PNG and the PDF.
- **Resolution is checked.** The record says the art's resolution at the printed size; under 300 DPI the author is told, since printers ask for 300.
- **Cost:** an estimate shows before each run (the art at print size, and the designer's rounds), and every call is traced.
- Every size, design and note the author gives is kept in `author/covers/`.

### 10.6 Ebook

*Must (2026-12-07, Appendix A.16).* Publish › Ebook makes the latest version into an ebook the author can upload to Amazon KDP.

- **Reflowable EPUB 3 (author's words: "does not have to follow their proprietary format as long as it is reflowable").** KDP takes EPUB directly, as do Apple Books, Kobo and Google Play. The reader's device sets the type and the pages: no page sizes and no fixed type sizes.
- **What goes in:** each draft file as a section in reading order, its pictures with their captions, a title page, a table of contents (a section's first heading, or "Section N"), and the title and author from the cover's words (else the working title). The front of the current cover, cut at the trim, is the ebook cover when there is one.
- **Small enough to sell.** Amazon charges a delivery fee per megabyte on each sale at the 70% royalty, so pictures wider than 1600 px are scaled down.
- **Free.** No model is called; the file is made fresh on each download.

### 10.7 Saving to GitHub

*Must (2026-12-16, the author).* A project can be saved to a GitHub repository: a backup, and the way a project moves to another computer. This is the first part of section 13's git direction; it is not collaboration.

- **Saving is a click.** The save icon › Save to GitHub. Nothing is committed or sent by itself. Each save is one commit of everything that changed, then a push.
- **Getting set up is part of it.** The app carries its own git, so nothing has to be installed. The user signs in to GitHub once per computer by typing a short code on GitHub's page. The first save asks where: the user's account or one of their organizations, a repository name, and private (the default) or public; the app makes the repository.
- **The flag.** The top bar and the project list say where a project stands: with no repository, that this computer has the only copy; with one, whether GitHub is behind this computer (and by how many changes) or up to date; and when GitHub can't be reached, or has a save this computer lacks, that.
- **Never overwrite.** A save is refused while a merge or other task runs, and while GitHub has a save this computer lacks.
- **Left out:** snapshots, audio, picture attempts (the chosen pictures are in each version), PDF builds, and any file over 100 MB, which is named. Each save writes a README naming SkAIWriter as the tool.
- **A licence for a public project.** The first save of a public project offers a licence (CC BY-NC-ND 4.0 or CC BY 4.0, or none: all rights reserved), written once as LICENSE.
- **Open from GitHub.** The Projects screen opens a saved project as a new one, with its history: a GitHub address, or one of the signed-in user's repositories. Public ones need no sign-in. Only GitHub addresses are accepted, and only SkAIWriter projects; a project of the same name gets a number.
- **Examples.** The Projects screen offers the public examples, Circle Pond and Bowl Tortoise, to open with one click; one already opened here links to it.
- **Get the latest.** When GitHub has a newer version (saved from another computer), the project list labels the project; opening the project asks GitHub at once and offers to get it; and the chat, where the author adds to the project, reminds them to get it first. Saving is refused until they do. When this computer has no work of its own since, the project becomes GitHub's version. A public project is checked without a sign-in.
- **Not yet: combining.** When both computers changed the project, the only choice for now is to take GitHub's version, with this computer's work kept in a snapshot first (PLAN, "Get latest from GitHub", has the rules for combining).

### 10.8 What is included in publication

*Must (2026-12-28, Appendix A.18).* A draft can hold files that aren't the book, such as a scratchpad.

- **Each file of the latest draft has a checkbox, "Included in Publication", beside its version number.** It is ticked until the author unticks it. An unticked file shows the heading "NOT INCLUDED IN PUBLICATION".
- **The choice belongs to the file's name and carries over to later versions.** It is not a change to the draft, so it needs no merge.
- **Excluded files are left out of everything made for readers**: PDFs, the ebook, the whole-book audio, derivatives and the draft in the zip. The agents still read them in chat and merges.
- **Every Publish option first lists them** ("The following files are excluded from publication:"), and the author continues or cancels.
- **A PDF or audiobook made before the choice changed is out of date.** It isn't put in the zip or shown as ready until it is made again.
- **The home page counts only the included files**, in its words and its chapters.
- The authorship report still covers every file: it is the record of the whole version, written once when it is saved.

### 10.9 Renaming draft files

*Must (2026-12-28, Appendix A.20).* File names set the order of the book, so renaming is also how the author reorders chapters.

- **"Rename files" lists every file of the latest draft with its name to edit, and shows the order the book will have.** All the renames are made at once, so two chapters can swap names.
- **No agent runs.** The same text is saved at once as the next version under the new names. Older versions keep theirs. Headings inside the files, and whether the story still holds together, are the author's to look after.
- **What the project keeps by file name follows:** waiting edits, unsaved typing, "Included in Publication", and the files a PDF profile leaves out.
- **The authorship report records a rename as a rename,** and follows each file's history back past it.
- **A request to bring sauce's chapter numbers up to date** is left for the next full merge, unless the author unticks it.
- It is refused while a merge is in progress, for a name that is taken or that can't be a file name, and when a newer version was saved meanwhile.

### 10.10 Taking text from an older version

A draft document of an older version that is still in the current one, by name, can be compared with it (2026-12-28, A.24). The comparison is between the older document, with any unsaved typing in it, and the current one, with any edit that is waiting or unsaved.

- The author ticks the differences they want. Nothing is ticked at first. Those that come from typing never added as an intent are marked, and can be ticked together.
- Applying puts them into the current document as **unsaved text**, as if typed there. The older document is not changed.
- Opening the current document and adding the edit as an intent stays the author's step.

### 10.11 Reading aloud

*Added 2026-12-28 (A.25).*

- Text is read in short pieces of whole paragraphs. A piece never runs across a scene break or a chapter. A paragraph with no letter or digit in it (such as ⁂) is a scene break: a 2-second pause, not words. Chapters of a whole-book reading are 3 seconds apart.
- **Every piece is checked.** It is transcribed by a separate service and compared with the text. If words are missing, added or clearly different, it is read again, up to three times, and the closest reading is kept. Places that still differ are listed beside the player, with a time to click. Words that only sound alike are not reported, because transcribing makes such mistakes itself.
- The check needs an OpenAI key. Without one, or when transcription fails, the reading is kept and the author is told that it was not checked.
- Each piece is kept, so an edit pays only for the pieces it changed. The estimate shows what is still to be made, including the check.
- A pronunciation note for one name is applied by writing the name the way it is said in what is sent to the voice; the draft never changes. General notes go as instructions.
- The project settings hold the reading style, in the author's words, and the word said before a chapter's heading ("Chapter" by default, so "# One" is read "Chapter One"). The word is used only for files whose name starts with it.
- OpenAI's voice is a realtime model, because OpenAI ends its speech models on 2027-01-06. ElevenLabs is used instead when it has a key; it takes no reading style.

### 10.12 Search

*Added 2026-12-30 (A.26).*

- **Search** in the top bar, or ⌘K (Ctrl+K), searches the open project for exact words, ignoring capitals, accents, the kind of quotes and dashes, and spacing. It calls no model and costs nothing.
- Results are links, grouped: the current draft, sauce, what the author said and uploaded (newest first), and other project files. A file is also found by its name.
- Older versions of the draft and saved edits are searched only when the author ticks a box. SkAIWriter's working files (agent runs, traces, snapshots) and the Producer's side of the chat are not searched.
- A click opens the file with the words selected. The last search stays while the project is open.
- A chapter with an edit waiting to merge is searched with that edit, as the editor shows it. Typing not yet added as an intent exists only in the browser, so the page sends it with the search, and it is searched in place of the file's saved text.

### 10.13 Sequels

*Added 2026-12-30 (A.27).* **Save › Start a sequel…** makes a new project for the next book. It is a single cut: the new project holds its own copy of everything it needs, stands alone, and never looks back at the old one, which is not changed.

**What it starts from.** The latest version's draft files, with the author's edits waiting to merge applied. Typing that was never added as an intent is offered, file by file. Requests that are not yet text, and the proposal of an open merge, are not part of the book; the dialog names them.

| From the old project | In the sequel |
|---|---|
| Draft files included in publication | **The previous book**: read by the agents, changed by nobody |
| Draft files excluded from publication | The author's notes for the new book: not things that happened |
| Sauce | Nothing is copied as it is. Every fact is judged against the previous book first |
| Agents, coaching, art style, pronunciation, PDF profiles, the author's own writing (for Voice), project fields | Carried over; the working title is the new name |
| Standing authorizations | The ones the author ticks |
| Versions, summaries, chat, merges, runs, audio, covers, kept text, costs | Left behind |

A sequel of a sequel carries every earlier book.

**The check.** After the author sees the cost and clicks, agents judge each sauce fact against the previous book's text, which is the only authority:

| Against the book | Result |
|---|---|
| The book says it | In, with status `previous` and the passage that shows it |
| The book says otherwise | Out; what the book says goes in instead |
| The book is silent and it fits | In as `background`: true for now, open to change, since no reader has seen it |
| How to write (style, format) | In as `background` |
| A plan that did not happen | Out, on the ideas list |
| Once stated by a draft, no longer there | Out: the author cut it. Listed, and can be brought back |
| Can't tell | A question for the author |

- A `previous` fact needs an exact quotation. SkAIWriter checks that the words are in the book, and a second agent that they support the fact; one that fails becomes a question.
- A fact the book shows only in part is split: the part it shows goes in, and the rest is judged as a fact of its own.
- What a character says or believes is recorded as theirs, not as true.
- Agents also read chapter by chapter for what the book establishes and sauce never recorded, and for places where the book disagrees with itself, which are questions.

**The review.** The author answers questions, or writes an **instruction** ("don't include anything about this character"). An agent works out by meaning what the instruction leaves out, brings in, rewords and answers; the author sees the effect first, then applies or discards it, and can undo it later. Instructions can also be given before the check. They stand: every later agent in the sequel is told them. Everything that went in or stayed out can be browsed with its reason, and switched. A fact the book contradicts cannot be switched on.

**Where the book ends.** An agent then writes a short page: where everyone is, who knows what, what is unresolved, the closing mood. The author corrects and approves it, and the sequel is ready: sauce is written, the draft is empty, and the Producer opens the chat from that ending, asking where the story goes. Until then the chat and merges wait.

**Holding to the previous book.** In every full merge and chat turn the agents have the ending, the instructions, and a summary of each earlier chapter, and can read any chapter in full. `previous` facts are locked: agents can add beside them, and one an agent drops is put back; only the author's own edit to sauce removes one. New text that slips against the previous book is corrected to agree with it. When the author's own request contradicts it, that is raised as a question, never settled silently.

## 11. Tracing and cost

Every API call a project makes is recorded in its trace folder in OpenTelemetry (OTEL) format, alongside a running estimate of the AI cost incurred on the project.

- The trace covers every call: models, web search and text-to-speech.
- The cost estimate is computed from the token counts in the trace and a configurable price table, since prices change.
- Money already spent is the one thing review-before-commit cannot undo. A per-project spend cap is therefore the only hard limit on the Producer's freedom.
- Any expensive operation shows an estimate and waits for the author to confirm. This covers read-aloud, re-merging a full manuscript and large fan-outs to many agents.
- A cloned project starts with an empty trace and a cost meter at zero (proposed).

The author's original wording was a running estimate "+/- $100". This document reads that as an alert threshold of $100 per project by default; see section 14.

## 12. External services and configuration

The author supplies API keys for a range of models and for a web search API; the tool must work with whichever of them are configured.

| Service | Used for | Notes |
| --- | --- | --- |
| Language models, several providers | Every agent | Each agent's model and parameters are chosen separately from those configured |
| Web search | Fact-checking and real-world truth | A fact taken from the web carries its citation in sauce |
| Text-to-speech | Read-aloud of drafts and diffs | Runs only on the author's click |
| PDF generation | Builds | Output is a PDF of the current draft |

- Keys are entered on the Config screen and stored in application config, never inside a project folder.
- The project settings (the gear) also set which device sound plays on (read-aloud, and Listen and edit). The choice is kept in the browser, for every project, since it belongs to one computer. If that device isn't connected, the system's default is used.
- A key for any one model provider runs the whole tool: each provider has a default model, and an agent whose provider has no key uses another configured provider. When a step needs a model and no provider has a key, a dialog asks for one (any provider), then repeats the step; "Go back" cancels it, and nothing is recorded.
- Input to the Producer is text only: typed by the author, or uploaded in files as text. There is no speech-to-text.
- Proposed: uploads accept plain text and markdown directly, and Word or PDF files by extracting their text.

## 13. Future directions the design must not block

Two later capabilities are already known, and the first version must leave room for both.

- **Collaboration through git.** Saving to GitHub (section 10.7) is the first step. Git credentials will be configured on a project so many people can check it out and work on it. A merge mode will let the owning author reconcile their work. This is why project files are plain, diff-friendly text and why keys stay out of project folders.
- **Other storage.** Project documents will move from the file system to a database, Google Drive or similar. This is why all file access goes through the storage service.

The Config screen will also gain settings beyond API keys.

## 14. Assumptions to confirm and open questions

Seventeen points below were proposed during design and not explicitly confirmed by the author, and six questions are still open. An implementer should treat the proposals as defaults and check with the author before building anything costly on them. Other details in sections 5 to 9 also originated in Claude's suggestions; the author saw them and raised no objection. Appendix A shows exactly what the author said.

### 14.1 Proposals awaiting confirmation

| # | Proposal | Section |
| --- | --- | --- |
| 1 | The required fields at the gate are working title, target format, audience education level, audience maturity level, target length, genre and subject matter, and sophistication. | 3 |
| 2 | Build PDFs are stored in the version folder they were built from. | 4 |
| 3 | Derivatives are stored in `output/derived/`, stamped with their source version. | 4 |
| 4 | Snapshots live in a fifth folder, cover the whole project including any pending change-set, and are excluded from later snapshots. | 3, 4 |
| 5 | Every fact carries four provenance tags. The author named domain and source; status and modality were added in design. | 5 |
| 6 | A merge run starts when the author asks for it, not after every message. | 7 |
| 7 | Intents in one change-set can be accepted or rejected separately where their dependencies allow. | 7 |
| 8 | Abandoned change-sets are archived, not deleted. | 7 |
| 9 | The always-present agents are Drafter, Continuity, Voice and Audience, in addition to the Producer. | 8 |
| 10 | Critic agents report findings and only the Drafter edits prose. | 8 |
| 11 | An agent imported from another project is a copy, not a live link. | 8 |
| 12 | The Voice agent uses a different model from the Drafter and reports how much of each chapter is still the author's wording. | 9 |
| 13 | Phrases the author suggests are recorded in sauce as style facts. | 9 |
| 14 | The project view adds a pending-changes indicator, a cost meter, and agent prompts and coaching notes as files in the tree. | 10 |
| 15 | A per-project spend cap is a hard limit, and every expensive operation, not only read-aloud, needs a confirming click. | 11 |
| 16 | "+/- $100" means a spend alert threshold of $100 per project by default. A cloned project starts its trace and cost meter from zero. | 11 |
| 17 | Uploads accept plain text and markdown, plus text extracted from Word and PDF files. | 12 |

### 14.2 Open questions

- Can the author read the agents' conversations with each other, or only the Producer's summary of them?
- How does the author tell the Producer what it may decide alone during a merge run, and where is that standing authorization recorded?
- Does every commit also save the state of sauce, so that an old draft version can be restored together with the sauce that matched it?
- Is the corpus of similar work supplied by the author, found by web search, or both?
- Which fields does each target format require beyond the common set, and what was the rest of the format list after "screen play"? The author's message ended there.

## Appendix A. The author's original text (sauce for SkAIWriter)

This appendix reproduces everything the author wrote during the design conversation of 28 November 2026, word for word and with typos left in. It is the author-sourced material for SkAIWriter itself, and it wins over sections 1 to 14 wherever they disagree. Only line spacing has been normalized. The short context line above each message is not the author's text.

### A.1 Opening brief

*Context: the author's first message, describing the product.*

> I want to build a writing assistant.  its a web tool that lets me organize work in to projects.
>
> like I could start a project with an idea (what if every home had a small fusion furnace...) or I might start with a paragraph in a narration voice that I wrote offline (They had been inseparable since the day the orphanage closed...).  Or maybe just a pointer to the genre (i want to make a press comment on the emergence of AGI at anthropic...)
>
> as I work, the assistant would capture everything I write or say and help merge it in with the body of work that's already in the project.  Maybe I just write 1000 words at the end of the current body of work, or maybe I want to change the gender of a character - either way, the assistant uses would verify timelines, fact-check where needed, look for contradictions or inconsistencies and suggest changes - like a git merge but for the specific genre and audience.
>
> the assistant would separately track all the constraints on the work:
>
> Timeline
>
> Map
>
> Physics
>
> characters
>
> The assistant would organize the work into all its layered parts - character sketches with back stories, the overall plot line and sub-plots, and of course a draft of the output.  I would be able to see and edit any of them, or just ask the assistant for what I want changed, and let it ripple the changre through them all.
>
> I could revirew and accept the diff or comment and get the assistant to re-work it until I am satisfied or I abandon the change.  I could review the diff as highlighted mark up or listen to the output read aloud.
>
> the assistant woud farm out parts of the work to sub-agents that handle different things (consistency, grammar, diction, humor, fact checking, plot design, etc.) so that I could use different models, parameters, prompts, etc. and so that the assistant and I could perfect each of those sub-domains over time by coaching them when I notice that they miss something or could do a different approach to something.  These sub-agents would be able to message each other when they disagree (ie a grammar enforcer might object to poor word choices in character dialog that are perfectly appropriate for that character's education and background; or an audience/genre representative might argue with the creative source about what is appropriate for the audience).  The assistant will always supervise these conversations to make sure they don't go off the rails and raise it to me if there's a need to re-work something critical or make a big decision.
>
> Its important to think of a lot of structure behind each project.  Characters have born traits and learned behaviors, they have assets and health concerns, they have family and friends, they are messy ith goals and skills and dimensions - relatability/empathy, spirituality, thoughtfulness, intelligence, pace etc. etc.
>
> Geography has weather and connectivity, travel time, time zone, landscape, population density, animals, air quality, habitability and hospitabiluty, wilderness and civilixation, etc
>
> time is a threa that runs throuh every character and place independently.  It gets braided when characters are togher or when they talk but keeps separate versions of facts and knowledge when they are apart or lacking information or discovering it.
>
> Relationships have many types and each of them has many attributes
>
> Friend
>
> Family
>
> Love
>
> Co-parent
>
> Best friend
>
> Communal / roommate
>
> colleague
>
> The work itself can have many different styles, each of them with its own
>
> - diction, sentence structure
> - scene setup, action
> - dialog and narration
> - chapter formation
>
> An of course the target audience and corpus of similasr work drives a genre thwat covers
>
> - audience
> - subject mater
> - length
> - sophistication
>
> the assistant should have a dynamic set of worker agents that it can spin up to focus on any of these areas. Some of they may be pre-set (ex: grammar checker) and some dynamic (maybe we decide we need a sub to focus on humor).
>
> I will provide API keys for a range of models and for a web search API.  project documents will be on the file system but that sholuld be wrapped in a service layer so we can move it to a database or google drive etc. later.
>
> evrery prokect will have an assistant folder that has whatever structure the assistant wants to store.  It will have an author folder that only includes whatever input and uploads the human writer has provided.  an output folder will have version sub-folders containing incremental drafts of the work.  a trace folder will hold all API calls in OTEL format along with a running estimate +/- $100 of the AI costs incurred on the proejct
>
> we're just designing the requirements - dont try to code anything.  what do you think so far?  lets be brief in this interaction so we can discuss lots of topics quickly - later you can write more detail about different aspects that you want to capture in minutia

### A.2 Reply to the first design review

*Context: the numbers answer nine points Claude raised: 1 change-sets as the unit of work; 2 provenance on every fact; 3 braided time; 4 a sparse, genre-driven schema; 5 rules for agent disputes; 6 regression tests for coaching; 7 a cost estimate computed from the trace; 8 speech services; 9 whether the assistant writes prose or only merges and checks.*

> 1\) regarding the change set concept I think you're proposing that the author works with the assistant on a number of different ideas (I want to start chapter 3 with "That's how they all found out..." and then I want Jane to be 10 years older so she can remember Vietnam, and I need for Roger to speak french so he can flirt with the waitress in chapter 6...) across multiople iterations in a chat thread, and then the whole set gets committed at once for the full merge treatment, with normal merge conflict resolution (automated until a decision has to be made that is outside of what the author has authorized or stated).  is that right?
>
> 2\) provenance - heavily influenced by genre, right?  a press release about a company vs a prediction for the new year vs a strategic plan vs a novel...  So we need to tease this apart... fact IRL?  fact in the fictional world?  fact in one character's mind but not anothers?  came from teh author?  came from the web?  came from the AI?
>
> 3\) braided time - thank you.  prob need a way for sub agents to "experience" the "reality" from one character's perspective at one specific time.  so we could ask how jane would react to michael at a cafe in paris in 2047 given the truth until the time of writing (historical accuracy), the "fictional truth" in the world of the project that is known to jane and michael up to the time of their conversation, the "personal history" that jane has which is not known to michael (how much money she has, whetehr she feels good, when was the last time she worked out, what is she worried about, is she afraid, etc,). This kind of scenario modeling at any given time / place in the braid is key to making the work believable, interesting, accurate, etc.
>
> 4\) sparse genre - agree.  broad attribs like how long the work is meant to be, the audience education level, audience maturity level, etc. etc. can be known but the dynamic attributes are what will make the work unique
>
> 5\) agent disputes - agree on controls and housekeeping rules. But I want to evaluate on merit as well.  I think that's how really interesting things can happen.  Like a character with little education that uses a big word is a window into high intellect that might be interesting.
>
> 6\) I like the coaching concept and the regression.  but I want to keep the coaching broad - dont show the agent k-shots that it starts leveraging directly into the story line.  this may mean the sub agent edits are a little more meta and they take a few more turns but it will pay off.
>
> 7\) cost - good
>
> 8\) prob want to require human to click something to hear it spoken aloud.  otherwise a misunderstanding can lead to big cost and delauys
>
> 9\) the assistant definitely writes.  The human/author/user/writer (all the same) may only coach the story along ("now make a chapter about Sherry's trip to the beach.  somewhere in there make sure she gets a sunburn because we need that in the next chapter but otherwise, have fun") or suggest turns of phase  ("lets say amy likes 'logical fun'") Or they may type verbatim output text to integrate ("Honza thought the silence was delicious, but like the Prague night cold, too dark and long to be without a drink").  There's definitely a concern with having the work too GenAI based, especially with models that are highly RLHF'd.  the asdsistant should be able to detect this and escalate to the author for intervention.

### A.3 On overwriting the author's own text

*Context: answers Claude's question of whether a change that ripples into a sentence the author typed verbatim may rewrite it, or must only flag it.*

> definitely allowed to overwrite what the human said previously.  we'll keep track of what the human said as an audit trail but nothing they do is sacred down the track if a change set needs to update it.

### A.4 Producer, agents, interface and naming

*Context: the numbers answer five topics Claude offered: 1 what the assistant may decide alone; 2 the agent roster; 3 the workspace interface; 4 folder layout and the storage service; 5 how a project starts. Until this message the structured model had been called "the bible". The message ends mid-sentence.*

> 1\) As long as the change set is reviewable before commit, the assistant can have complete freedom to manage the process and propose changes.
>
> 2\) the Producer (that's what we'll call the assistant that the author interacts with) is the only required agent from my perspective.  And the author should be able to ask for another agent to be created and added at any time (ex:  the story is a bit flat.  I want to have a hero's journey agent review what we're doing and recommend what needs to happen to move the story arc along using epic tales etc.).  based on what's needed, you can decide which other agents are always present.  use best practices for multi-agent systems (research this but my instinct is separate different objectives if they are contradictory like one agent tjhat tries to add texture while another agent tries to keep it short etc)
>
> 3\) UX top level is config OR choose project.   Config has API keys (and other stuff later).  Choose project has a project folder tree or the option to add a folder or add a project.  once you choose a project, you have a view with the chat drawer on the right and the canvas on the left.  Canvas shows the file tree for this project and you can nav to any file and view or edit it (edits tracked until commit merge).  Chat lets you do all the things we'lve been talking about (and also tracks edits until commit merge).
>
> 4\) what else do you need to know
>
> 5\) Instead of the bible, we'll call the user's folder "the sauce".  less offensive, more original.  And the boot strap ("new project") can start with a dialog asking for a few key fields like the target format (press release?  novela?  screen play

### A.5 Sauce, the gate, and answers to five questions

*Context: point 5 continues the naming of sauce. Points a to e answer Claude's questions: a single user or many; b several outputs from one sauce; c whether agents and coaching carry across projects; d branches; e whether voice input is live dictation or recordings.*

> 5\) we can just call it "sauce" without "the" and use it as you had intended to use "bible".   The project can start very sparsely without even having a name but before the producer can write anything or do a "build" (ie PDF gen) they have to provide all the fields needed
>
> 4\) responding to your bullets:
>
> a) one user for now.  eventually we'll configure git credentials on the project so lots of people can check it out and work on it, then we'll have a merge mode that the owning author can use to reconcile
>
> b) multiple outputs - each project has one specific output that it intends to make, and that's the life draft that the author and producer are reviewing and updating.  A build makes a PDF version of that.  However, the opton to make blurb or cliff notes or whqtever is a good idea - just not stored with and maintained with the draft.
>
> c) agents and coaching across projects - the author can tell the producer to get one or more agents from a different project.  They can even clone a project and continue it.
>
> d) branching - at any given point, I might want to save a snapshot.  And if if I want to restore from an old snapshot I autonmatically get a snap of the current state saved off.
>
> e) assume the agent will get text typed by the user or uploaded in files as text.

### A.6 Request for this specification

*Context: the author asks for this document and names the product.*

> yup lets write up a spec I can hand over to opus 5.5 on my local.  I'd like to include an appendix with the actual text of things I've written here as a "sauce" document for the tool itself.
>
> by the way, its called SkAIWriter

### A.7 On keeping text exact, and drafting a chapter several ways

*Context: answers Claude's proposal to fan out the Drafter into several candidate drafts and a final Composer, 2026-11-29.*

> we have to run the final output through all the normal checks to catch inconsiyencies or contradictions.  Its a lot of checking but that's the cost of doing bisiness.... multiple drafts, each checked so the final drafter has inputs, then the output of the final draft also checked because it may introduce somthing accidentally, and anyway if it invented some plot elements or story lines those need to be incorporated into the time braid, character sketches, etc.
>
> I don't want a hard "verbatim" on everything I write... lets have the producer store stuff I want kept exact in a designated spot (could be whole chapters, could be a turn of phrase etc.).  I'll tell the producer "use this exact phrase" or "here's some content I want unchanged" so it will know when to add to that corpus.
>
> I expect the final draft composer will write its own version, not just select and smooth.  It should consider the overall style and story, review the work of the first stage drafters, and write something that it thinks is as good or better than any of them.
>
> you can propose the candidate line up.  I like fable for the final but keeop that soft so I can tel the producer I want something different.  the work so far is good... don't stray too far.
>
> it runs on new and heavily changed chapters.

*Claude asked whether a change that requires altering kept text should stop and ask rather than rewrite; the author answered "1 good". On how kept text is recognized:*

> I don't want you to parse anything.  are you nuts?  I'm talking about rules for the producer, not code you figure out.. this has to work in lots of languages.  don't overfit please!!!

### A.8 Listening to a file and talking back

*Context: a new feature request, 2026-12-01.*

> I want to add an interactive audio edit mode.  this would be for a single file that I'm looking at, not the whole project.  In this mode, the agent would read it out loud one paragraph at a time and then stop.  I would be able to comment verbally "lets shorten that" or "he would never talk that way - make it more formal" or "change chicago to new york".  the notes would be captured and potentially answered, like if I said "does she already know he got the promotion at this point?".  Then I could tell the agent to continue and it would read more, or I could end the session on the UI or on voice.  scope this out first - we're not building uet

*Claude scoped a speech-to-text, model, text-to-speech chain. The author answered:*

> I think we want a realtime model here not a STT->model->TTS

*Claude asked whether the realtime model should read the paragraph itself, or whether exact narration should play while the realtime model handles only the talk ("B"); which provider; and whether a per-session cost limit was acceptable. The author answered:*

> B. openai if A\ has no model.  per session limit is fine

### A.9 Pictures

*Context: a new feature request, 2026-12-02.*

> lets add the abiluty to include images, as in a children's book.  the user would specify where to place the image and they can iterate on the prompt for it. in edit mode, its a click to view in a modal, in PDF outputs the image is inlined.

*Claude asked which image model, how picture changes reach a version, and how pictures stay consistent. The author chose both Gemini and OpenAI, picked per picture; picture changes through the change-set, free when they are the only changes; and a project art style plus earlier pictures as references (not automatic character sheets).*

*Later the same day, after a first draft of an illustrated book came back with no pictures:*

> I want to tell the producer to come up with pictyres that illustrate the book, and have it plan where they should go and how to prompt them.  I will provide a style and when I commit that change set, it will build and integrate the pictures.  sound right?

### A.10 PDF builds

*Context: a new feature request, 2026-12-04, after the first fixed picture-book layout.*

> I'd like to make the PDF build more agentic and less canned so we have a more flexible way to get higher quality.  I want to configure profiles that describe the output ("images vertically centered on each page, text opposite and also vertically centered.  No paragraph indent etc.") and name the configuration ("children's book" or "printable draft" etc.).  every project starts with the default set but I can edit and save changes for my project or create new ones. a merge won't automatically build the pdfs.  instead when I go to outputs, I choose the PDF Build I want and if I run it, it gets made.  an agent reviews it and adjusts to make sure it matches what I asked and I get a link to view it when the agent is done.  I can tell the agent if there's a problem ("lets capitalize chapter titles").  there's a download button when I am done.

*Claude asked which engine and what to do with the old layouts. The author chose Chrome printing HTML and CSS, and replacing the old Manuscript and Book PDF items with the profiles.*

*Later the same day, after the first build of a new version ended with problems the review could not resolve, the author asked for the fixes Claude proposed and added:*

> Also prob should have an option that's clear to the user about what the designer wants to change if anything... in other wroods istnead of "finishing with issues" the user can't act on, there syould be a way to switch to the producer agent with the designer feedback ready to incorporate

### A.11 Accepting part of a change-set

*Context: a request for the change-set review, 2026-12-04.*

> on the "Pending change-set" I want a small table at the top with "accept" or "reject" for each area and an option to "re-work now" or "add to new change set"

*After first using it, the author reviewed every control on the page and concluded:*

> the merge page needs a super clear command area where I can tell what I'm accepting, what I'm asking to do.

### A.12 More drafters, and a creative partner for the Producer

*Context: 2026-12-05, after the author added an xAI key.*

> I think it woudl also be valuable for the producer to have a sub agent for creative brainstorming.  like a partner it can use to break ties or gen rich interesting choices.  Like a foil to the producer straight man.  a little maverick... user can turn it off and on, producer still gets to decide whether to listen to it or not.  won't change normal course-of-business but when the producer is feeling lonely making decisions becuase the writer is not really providing much richness, that's a great role for Grok to play... could be any model but grok is suited because it will fearlessly discuss anything.

*Asked whether drafters are named individually, Claude proposed making candidates open-ended (any number, any model, switched on and off by the author); the author agreed, and asked to keep for later a way to review how each drafter's model contributes.*

### A.13 The change-set page's states

*Context: 2026-12-05, after reviewing the change-set page control by control.*

> the states are good.  lets document the expected experience and then implement it separately so we have principles to fall back on when there are needed changes (adding a new state, adding a new option to an existing state).  we should use one common place to determine the state and render accordingly so there's not a lotof state changes all over the place.
> I want to show the merge process clearly at the top from the user's persdpective.. we'll show the expected flow merge start -> merging -> merge proposal -> merge done with error states coming off of merging (goes to merge decision and back to merging) and merge proposal branching to merge feedback and back to merging.

*Earlier the same day, on the failure banner:* "reassure and guide always... writers are not technical people".

### A.14 Merge your changes

*Context: 2026-12-06, after a review of the whole repository. The author asked what intents and a change-set are, then:*

> the merge process is still confusing.  lets try to simplify it.
>
> the menu button is "change-set" but really it shoud be "Merge your Changes"
>
> Only one merge can run at a time.  under "merge your changes" I should see something that relfects the state of the merge:
>
> * not merging: no merge is running and there's nothing to merge
> * configuring: no merge is running but I can choose any or all of my pending intents, set parameters for the merge, and start a merge
> * running: a merge is in progress
> * paused: a merge has been paised and is waitin to resume by the user.  there's information about why for the user to see.
> * approving: a merge has completed and the user can review before action
>
> The outstanding merge, if any, has state of its own bt does not change the project state until the user approves.
>
> the user can come in and out of "merge your changes" and it always reflects what's happening with the merge.  the user can continue interacting with the producer while the merge runs.  The "merge your changes" button changes state to show that it needs user attention.  Any time a merge is running, the user can pause (at the next reasonable point, with the option to resume) or cancel it (with a warning).
>
> a running merge will pause itself if there are resolvable issues like API keys that need funds or other intermittent challenges.
>
> the producer can pause a merge when there are important decisions about contiuity or contradictions etc. to resolve in the intents.  the merge state will reflect this and the yser can chat with thepriducer (in the normal producer chat) about this.  The producer can then introduce the changes it needs and resume the merge.
>
> when a merge is ready for approval, I see a summary of what happened (rounds, cost, errors, changes, etc) and options to:
>
> * accept merge (review and toggle individual changes).  this concludes the merge
> * abandon merge (with confirm)
> * merge again (presumably with additional decisions or content injected by the producer)
>
> I have the option to review the deep notes that are present in the UI now in an organized way that lets me make the determination if I want to dig.
>
> [...] the current experience is evolved and layered somewhat incomprehensively and its going to throw off users who feel they don't control the wotk

*On how it is built:*

> I'd like this UI to be built with solid separation of concerns and layering that allows for compound engineering... I don't want to devolve into the current chaos again as we iterate.  This is a complex operation and I want the engine to have the power to evolve on the server without tight coupling to the UI, and for the UI to allow experience updates that don't constrain the engine.

*Claude raised nine points where the arc needed a rule. The author's answers:*

> paused means resumable - ok
> three causes and two owners - ok to enumerate but later if I want to add another one, I get to do that, right?
> intents lock - yes.  changing an intent (or adding a new one, or excluding one that was previously included) means restarting the merge.
> unchosen intents go with the next merge.  If they need to travel togehter, its up the the author to inclide them all
> abandon keeps ideas - good
> cancel and abandon are same - yes.  you get me.
> unticking a change at accept - agree we include this in the intents and prepend a note... the author decided to exclude this change from the last merge.
> producer pauses -agree, and all options needed for the merge to run including the producer guidance syuld be part of the config dialog nefore the merge runs
> automode - correct, its always auto.  a one round auto mode is just a single pass

*Asked whether that moved the Producer's guidance into the dialog, the author said the dialog should hold whatever parameters the merge needs, and left the placement of the Producer's guidance to Claude ("your call"). The author also said "burn the ships": the old page is replaced, not kept alongside.*

### A.15 Cover maker

*Context: 2026-12-07.*

> lets add a cover maker feature.  it will ask for the precise dimensions of the required book cover, the design details for it, and generate a versioned image that can be viewed and itereated.  the cover image wraps the book so the back of the book cover is on the left of the image and the right side is the front.  the wirter should be able to provide the full cover dimensions based on the page count and paper thickness

*Claude asked three questions. The author chose: art from the image model with the words set as type by the designer (not all painted by the image model); each version gives a PNG and a print PDF; cover versions are numbered on their own, apart from the book's versions.*

### A.16 Ebook

*Context: 2026-12-07.*

> please add an output format that is suitable for an ebook upload to amazon.  does not have to follow their proprietary format as long as it is reflowable

### A.17 The outcome of a merge

*Context: 2026-12-25. The author found a finished merge unclear: what "Merge again" did, whether "Accept" still let them review, and which of the notes needed them.*

> lets talk about the outcome of a merge attempt
> - I can abandon the merge, address some issue that stopped it so it can continue, or I can accept it.  I have a clear options to take each of those actions with some info about what I'm choosing.  And there's a notes section I can expand or collapse.
> - if I accept a merge, i can review individual changes as diffs and easily work through the list of them - accepting or rejecting each one.  and I can review indiviual open decisions, givng the producer instructions on how I want to handle each of them.  these open decisions come from all the different agents and become intents for the next merge

*Claude proposed dropping "Merge again", since open decisions now go to the next merge, and the author approved. On a merge that had stopped at its budget between rounds, the author then said:*

> I wan the option to give the producer more merge money if it wants more. I want it to stop if it wants to stop.

*And on 2026-12-26, about a merge that is complete:*

> at the end of a merge when its finally complete give me a modal "success" with an OK box... and take me back to the home page


### A.18 What is included in publication

*Context: 2026-12-28. The author learned that a scratchpad file in the draft folder would be printed as the last chapter.*

> when I open a draft I want to see a checkbox "Included in Publication" that defaults to true at the top by the version number.  if this box is un-ticked a heading "NOT INCLUDED IN PUBLICATION" appears as a warning.  Also when I use any of the publish optons if there are any files with it unchecked, I get a warning "The following files are excluded from publication:"

### A.19 A merge with no agents

*Context: 2026-12-28.*

> I want a third merge option which is just to promote the content as-is, no agent edits

### A.20 Renaming draft files

*Context: 2026-12-28. The author agreed that a rename saves a version at once, and that a request to update sauce is ticked by default.*

> lets do a rename option on the draft files. first, what would that look like as a code operation, ie no agents (so its up to the writer to ensure continuity etc.)

### A.21 A squash is one pass

*Context: 2026-12-28, after a two-round squash whose Producer recommended changes that no squash stage could make.*

> The squash should me a nearly mechanical operation that makes my edits official checks a few things. If it has producer-level changes, those would likely be a full merge, right? How about we only allow multiple rounds on full merges? then the simpler merges would result in either file changes that I approve or intent candidates for a full merge that I also approve.

> comparing to v0016 is not a problem. I'm fine with reviewing all the changes, mine and proofers. just make sure I have an "accept all" option. [...] (1) squash can do wording changes but the final simplest form of merge cannot (2) no producer ideas except in full merges (3) no save without review.

### A.22 Learning a pattern in the review

*Context: 2026-12-28, reviewing 302 changes of which half were only double spaces made single.*

> fixing in code is overfit to this issue. How about you give me an option to "learn this pattern". it looks at the exact replace patterns on the current diff. if I tick the box and hit "accept" it auto-checks all subsequent diff pages and if all the changes match one of the accepted patterns, it auto-accepts. Same for "reject". If a page contains both accept and reject patterns, the page surfaces for review. If the same pattern would be in "accept" and "reject" lists, it is removed from both.

### A.23 Unsaved edits before a merge

*Context: 2026-12-28, after a rewritten chapter opening that was typed but never added as an intent stayed behind on the old version.*

> before a merge starts list the chapters with unsaved edits and give me a chance to accept them as intents for the merge

### A.24 Taking text from an older version

> if I open an document from an old version and that doc is still in the current tip version, i want an option to revoew the diffs and apply them. I still have to open the current version and save the changes as an intent.

### A.25 Reading aloud that keeps every sentence

*Context: 2026-12-28. The author heard sentences missing from audio. The speech model was found to drop them while reporting success, and its maker was about to end it. After hearing how others do it and what each service costs, and after a one-chapter test, the author agreed to a realtime voice with every piece checked.*

> does the whole book read aloud work incrementally? I think it is dropping sentences sometimes. does it introduce chapters or pause between sections? does it have any instructions to the agent about reading style? hwo to pronounce things?

> for for $30... so no way to keep the cost down with gpt-realtime?

### A.26 Search

> give me a global search that lists clickable links

### A.27 Sequels

> under "save" I want to add an option to start a new project as a sequel. the draft of this project becomes sauce for the next one. think about how it would work best so that when I use it It will respect the end of the previous work and let me begin steering the story. we'll want to start the new project with all the necessary content but not duplicate old summaries and prior versions etc.

> I want to be very strict about what those chapters say. I don't wan to inherit all the old sauce as-is. Instead, I want to consider each sauce fact in the context of the first book and only include it in the second book if it is aligned or if it is additional information.

> don't look at the published stuff... look at the draft files please. rely on the current tip version including unmerged edits to draft files. that's the starting point. when I'm reviewing the facts to make the sequel, include a box where I can explain what I want done and have an agent apply it. like I might say "dont include anything about this character" so then instead of asking me another 100 qyestions about her, a agent would either auto-answer or re-write the fact question list.

> don't worry about second editions. one "save->sequel" and the new project is cut off and stands alone. second editions are just for typo's and adding forewards.
