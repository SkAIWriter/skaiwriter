# SkAIWriter

**Like `git merge`, but for human-readable documents**: fiction and non-fiction, with layered, textured stories.

A writing studio that runs on your own computer. You and a team of AI agents take a written work from idea to publication: a picture book, a novel, essays, a screenplay.

SkAIWriter is an open-source project that does not profit from any activity: it has no fees, ads or commissions. What you pay for AI goes straight to the provider whose key you use.

You can write all the content, word for word, or work with an agent, the **Producer**, to capture your intent. When you're ready, hand over control to the Producer and let it do a **merge**. That's when your latest changes get incorporated with the entire draft by your team of agents:
- **Continuity** keeps the story's facts (the "sauce") straight.
- Several **drafters** on different models each write a version of a new chapter.
- A **composer** writes the final chapter from all of them.
- **Critics** check voice, audience and facts.

You accept or reject each change. Every version is kept, with a record of which words came from you and which came from a model, what went into each version, and what it cost. Want John to become Jane, everywhere? The agents handle the name, all the grammar, and point out any plot inconsistencies. It's your intent, merged into your work, the easy way.

**Ready to publish.** It makes the files that print-on-demand and ebook services such as Amazon KDP ask for, so a finished book can go straight to them:
- a **print-ready PDF** of the interior, laid out for the trim size and paper you describe;
- a **wraparound cover** (front, spine and back) sized from the page count and paper, with bleed and a space for the barcode;
- an **EPUB ebook** that KDP, Apple Books, Kobo and Google Play accept, with pictures scaled down to keep Amazon's per-sale delivery fee low;
- an **authorship report** saying which words came from you and which from AI, for KDP's AI disclosure and for copyright registration.

**Download everything** puts the draft and all of these in one zip file.

Beyond that, it can:
- make pictures for the book;
- read the book aloud;
- let you listen to a chapter and talk back to it with your voice.

**Examples:** two real projects you can open and look through, with their whole history from the first chat message on:

- [*Circle Pond*](https://github.com/SkAIWriter/circle-pond), an illustrated read-aloud storybook, made with SkAIWriter from first idea to a book [on sale on Amazon](https://www.amazon.com/dp/B0HTKH6TQB).
- [*Bowl Tortoise*](https://github.com/SkAIWriter/bowl-tortoise), a short literary book of philosophy, still being written.

On the Projects screen, under **Examples**, click **Open**. Looking around needs no keys.

> **Status:** tested on macOS with Claude. Claude models from Anthropic are the preferred, and the only fully tested, models for the key agents (the Producer, Continuity, the Drafter and the composer). Other providers are used for niche work: a second opinion from the critics, extra drafts, pictures, read-aloud and web search. Any other combination is at your own risk.

## Get started

On a Mac, open **Terminal** (press Cmd-Space, type `Terminal`, press Return), paste this line and press Return:

```sh
curl -fsSL https://raw.githubusercontent.com/SkAIWriter/skaiwriter/main/install.sh | bash
```

It takes a few minutes the first time. Nothing needs installing first, and it never asks for your password. When it's done, SkAIWriter opens in your browser. Keep the Terminal window open while you use it; closing it stops SkAIWriter.

Next time, double-click **SkAIWriter** on your Desktop. Pasting the line again updates SkAIWriter and keeps your keys and projects.

To look around, open an example under **Examples**. The first time you ask it to write, it asks for a key from any one AI provider: Anthropic, OpenAI, Google or xAI.

Everything goes in a `SkAIWriter` folder in your home folder: the app, its own copy of Node.js, and your projects. [install.sh](install.sh) is short, if you'd like to read what it does first.

**If you already use git and Node.js 24:** `git clone https://github.com/SkAIWriter/skaiwriter.git`, `cd skaiwriter`, `npm start`.

## What you need

- **A Mac.** The installer brings everything else, Node.js included. (If you clone the repo instead, you need Node.js 24 or newer.)
- **An Anthropic key** (console.anthropic.com), for Claude: the preferred, and only fully tested, models for the key agents. A key for any one other provider (OpenAI, Google Gemini or xAI) also runs everything, since an agent set to a provider with no key uses the one you have, but the key agents are untested on those models.
- **Optional keys**, each adding something:

| Key | What it adds |
|---|---|
| OpenAI | The Voice critic, a GPT drafter, pictures, read-aloud, and listen-and-edit (talking to your book) |
| Google Gemini | The Audience critic, a Gemini drafter, pictures, web search for fact-checking |
| xAI | The Maverick (the Producer's creative partner) and a Grok drafter |
| Brave Search | Web search for fact-checking and format research |
| ElevenLabs | Read-aloud voices (otherwise OpenAI's) |

**This spends real money on your API accounts.** Anything that costs money shows an estimate and waits for your click, and each project has a spend cap. A merge on a short picture book costs a few dollars; on a novel it can cost tens of dollars.

### Trying it with Google's free Gemini plan

Google offers a free Gemini API plan, which is a way to try SkAIWriter before paying for anything. SkAIWriter has no connection to Google and does not recommend or vouch for this plan; it is Google's offer, on Google's terms, which can change at any time. Know before you use it:

- **Google may use what you send.** Google's terms for the free plan let it use what you send to improve its products. Read them before sending unpublished work.
- **The daily limits are small.** Chatting with the Producer works; a merge makes many calls and may stop for the day partway through. It resumes later where it stopped.
- **It is not what SkAIWriter is tested with.** Expect weaker writing than with Claude.

To get a free key:

1. Go to [aistudio.google.com](https://aistudio.google.com) and sign in with a Google account.
2. Click **Get API key**, then **Create API key**, and copy the key.
3. In SkAIWriter, paste it under **Google (Gemini)**: under the key icon at the top right, or in the dialog that asks for a key.

## Where things are kept

- **Your projects:** `~/SkAIWriter/projects`, one folder each. Set `SKAIWRITER_PROJECTS_DIR` in `.env` to keep them somewhere else.
- **Your keys:** `.env` in the app's folder (`~/SkAIWriter/app` if you used the installer, otherwise the folder you cloned). Keys never go into a project folder, and git ignores `.env`. You can set keys with the key icon at the top right, or copy `.env.example` to `.env` and fill it in.

## Saving to GitHub

A project can be saved to a GitHub repository, as a backup and to move it to another computer. Open the project and click the flag in the top bar (it starts as "Your work is only on this computer"), or use **Save to GitHub** under the save icon. You sign in once by typing a short code on GitHub's page; the app carries its own git, so there's nothing to install. The first save asks where (your account or an organization), what to call the repository, and whether it is private (the default). After that, each save is one click; nothing is sent until you click.

On another computer, **Open from GitHub** on the Projects screen brings it back, history and all. When a project has been saved from another computer since, the Projects screen labels it, and opening it offers **Get the latest**. If this computer has changes of its own too, you can take GitHub's version, and this computer's work is kept in a snapshot first; combining the two isn't built yet.

## Privacy and safety

- Everything runs on your computer. The app listens only on 127.0.0.1 and refuses requests from other websites.
- Your text goes to the AI providers whose keys you enter, and to GitHub only when you click Save to GitHub.
- A project folder holds everything about the project: your chat messages, uploads, every version, and the record of model calls and costs. Think before sharing one.

## Key SkAIWriter Terms

- **Producer**: Your main contact, in the chat on the right. It talks things through with you, turns what you ask for into intents, and runs the team of agents.
- **Intent**: One change you want, captured from a chat message, an edit you make, a file you upload or a note you speak. Intents wait for a merge; you can drop any of them first.
- **Merge**: Merge your changes is where the team turns the waiting intents into the next version: it plans, updates the sauce, writes, reviews its own work, and shows you the result to approve or send back.
- **Version**: One approved state of the whole work (v0001, v0002…). Every version is kept, with a record of what went into it and what it cost.
- **Draft**: The text of the work itself, chapter by chapter. What you read and edit is the latest version’s draft.
- **Sauce**: The facts and plan behind the work, kept apart from the prose: characters, places, timeline, style and the like. The agents write from it and check the draft against it.
- **Agents**: The AI team. Drafters write, the composer combines several drafts into one, Continuity keeps the sauce and story straight, critics check voice and audience, the fact-checker checks real-world claims, the designer lays out PDFs, and the Maverick offers bold ideas. Agents, on the left, shows each one’s model and lets you coach it.
- **Ask a character**: Interview a character from their own point of view: they know only what they would know at that point in the story.
- **Publish**: What you make from a version to put out in the world: a print-ready PDF, a cover, an ebook, audio, and the authorship report, which says which words came from you and which from AI. Download everything downloads it all in one zip file.
- **Spend cap**: The most a project may spend on AI. At the cap every model call stops until you raise it. It is under the gear icon.
- **Snapshot**: A copy of the whole project, kept on this computer, that you can go back to. Under the save icon.
- **Clone**: A separate copy of the project, to try another direction without touching the original. Under the save icon.
- **Git and GitHub**: GitHub is a website that keeps copies of files; git is the tool it uses to record each saved state. Save to GitHub backs a project up and lets you work on it from another computer; Get the latest brings in a save made on another computer.

## For developers

Clone the repo, then:

```sh
npm install
npm run dev         # the app at http://127.0.0.1:5190, reloading as you change code
npm test            # all tests: no network, no keys, no cost
npm run build       # typecheck everything and build the UI
```

**Free test mode:** `npm run dev:fake` runs the whole app against a canned local model server, so you can click through chats and merges with no keys and no cost. The answers are placeholders, not writing. Its projects are kept in `.fake-projects/`. It uses the same address as the normal app, so stop one before starting the other.

- What the product does and why: `SkAIWriter Requirements Specification.md`.
- How the code is put together, and the rules it follows: `CLAUDE.md`.
- `backend/src/__tests__/architecture.test.ts` enforces the layering and the main conventions.

## License

The code is MIT licensed (see `LICENSE`). The example projects are published separately, under CC BY-NC-ND 4.0: share them with credit, but don't sell or change them.
