# SkAIWriter

A writing studio that runs on your own computer. You and a team of AI agents take a written work from idea to publication: a picture book, a novel, essays, a screenplay.

You talk to the **Producer**. It turns what you say into changes you want, and when you're ready it runs a **merge**:
- **Continuity** keeps the story's facts (the "sauce") straight.
- Several **drafters** on different models each write a version of a new chapter.
- A **composer** writes the final chapter from all of them.
- **Critics** check voice, audience and facts.
- You approve or send it back.

Every version is kept, with a record of which words came from you and which came from a model, what went into each version, and what it cost.

Beyond the draft, it can:
- design a print-ready PDF and a wraparound cover;
- export an EPUB ebook;
- make pictures;
- read the book aloud;
- let you listen to a chapter and talk back to it with your voice.

**Example:** *Circle Pond*, an illustrated read-aloud storybook, was made with SkAIWriter from first idea to a book on sale on Amazon. Its whole history, from the first chat message to the final PDF, will be published as an example project you can open and look through.

> **Status:** macOS + Anthropic tested. Other models used for secondary roles. All other combinations at your own risk.

## What you need

- **macOS**, with Node.js 24 or newer (`nvm install 24`, or from nodejs.org).
- **An Anthropic API key** (console.anthropic.com). That's enough to run everything; agents set to another provider fall back to Anthropic when that provider has no key.
- **Optional keys**, each adding something:

| Key | What it adds |
|---|---|
| OpenAI | The Voice critic, a GPT drafter, pictures, read-aloud, and listen-and-edit (talking to your book) |
| Google Gemini | The Audience critic, a Gemini drafter, pictures, web search for fact-checking |
| xAI | The Maverick (the Producer's creative partner) and a Grok drafter |
| Brave Search | Web search for fact-checking and format research |
| ElevenLabs | Read-aloud voices (otherwise OpenAI's) |

**This spends real money on your API accounts.** Anything that costs money shows an estimate and waits for your click, and each project has a spend cap. A merge on a short picture book costs a few dollars; on a novel it can cost tens of dollars.

## Try it with no keys and no cost

```sh
git clone https://github.com/SkAIWriter/skaiwriter.git
cd skaiwriter
npm install
npm run dev:fake
```

Open http://127.0.0.1:5190. Every model answer comes from a canned local server, so you can click through the whole app for free. The answers are placeholders, not writing. Its projects are kept in `.fake-projects/`.

## Run it for real

```sh
npm run dev
```

Open http://127.0.0.1:5190 and enter your keys on the **Config** screen (top right). They're saved in `.env` in the repo folder, which git ignores. You can also copy `.env.example` to `.env` and fill it in.

Your projects are kept in `~/SkAIWriter/projects` (set `SKAIWRITER_PROJECTS_DIR` to change that). Keys never go into a project folder.

## Privacy and safety

- Everything runs on your computer. The app listens only on 127.0.0.1 and refuses requests from other websites.
- Your text goes to the AI providers whose keys you enter, and nowhere else.
- A project folder holds everything about the project: your chat messages, uploads, every version, and the record of model calls and costs. Think before sharing one.

## For developers

```sh
npm test            # all tests: no network, no keys, no cost
npm run build       # typecheck everything and build the UI
```

- What the product does and why: `SkAIWriter Requirements Specification.md`.
- How the code is put together, and the rules it follows: `CLAUDE.md`.
- `backend/src/__tests__/architecture.test.ts` enforces the layering and the main conventions.

## License

The code is MIT licensed (see `LICENSE`). The example projects are published separately, under their own license.
