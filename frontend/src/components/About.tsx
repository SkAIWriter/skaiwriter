import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { CircleHelp, ExternalLink } from "lucide-react";
import { api } from "../api/client";
import { LINKS } from "../lib/links";
import { Dialog } from "./ui";

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-accent hover:underline"
    >
      {children} <ExternalLink size={12} />
    </a>
  );
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const config = useQuery({ queryKey: ["config"], queryFn: api.config });
  return (
    <Dialog title="About SkAIWriter" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>
          A writing studio that runs on your own computer. You and a team of AI
          agents, led by a Producer, take a written work from idea to
          publication: a picture book, a novel, essays, a screenplay.
        </p>
        <p>
          <Out href={LINKS.circlePondOnAmazon}>Circle Pond</Out>, an illustrated
          storybook, was made with it from first idea to a book on sale.
        </p>
        <p>
          Your projects and keys stay on this computer. Text goes to the AI
          services you add keys for, and to GitHub only when you save there.
        </p>
        <p className="text-muted">
          Version {config.data?.version ?? "…"}. Free and open source (
          <Out href={LINKS.licence}>MIT licence</Out>).
        </p>
        <p className="flex gap-4">
          <Out href={LINKS.repo}>SkAIWriter on GitHub</Out>
          <Out href={LINKS.issues}>Report a problem</Out>
        </p>
      </div>
    </Dialog>
  );
}

const STEPS: { title: string; text: string }[] = [
  {
    title: "Start a project",
    text: "Add a project on the Projects screen, or open an example to see a finished one.",
  },
  {
    title: "Talk to the Producer",
    text: "In the chat on the right, say what you want: an idea, a change, a rule to follow. The Producer turns it into changes waiting to be made.",
  },
  {
    title: "Edit directly",
    text: "Open any file on the left and edit it. Your edits wait with the rest.",
  },
  {
    title: "Merge your changes",
    text: "When you are ready, the team writes and checks the work. You see what changed and what it cost, then approve it or send it back. Each approval is a new version.",
  },
  {
    title: "Publish",
    text: "From the Output menu, build a print-ready PDF, a cover and an ebook.",
  },
];

/** The words SkAIWriter uses, in the order a newcomer meets them. */
const WORDS: { word: string; meaning: string }[] = [
  {
    word: "Producer",
    meaning:
      "Your main contact, in the chat on the right. It talks things through with you, turns what you ask for into intents, and runs the team of agents.",
  },
  {
    word: "Intent",
    meaning:
      "One change you want, captured from a chat message, an edit you make, a file you upload or a note you speak. Intents wait for a merge; you can drop any of them first.",
  },
  {
    word: "Merge",
    meaning:
      "Merge your changes is where the team turns the waiting intents into the next version: it plans, updates the sauce, writes, reviews its own work, and shows you the result to approve or send back.",
  },
  {
    word: "Version",
    meaning:
      "One approved state of the whole work (v0001, v0002…). Every version is kept, with a record of what went into it and what it cost.",
  },
  {
    word: "Draft",
    meaning:
      "The text of the work itself, chapter by chapter. What you read and edit is the latest version’s draft.",
  },
  {
    word: "Sauce",
    meaning:
      "The facts and plan behind the work, kept apart from the prose: characters, places, timeline, style and the like. The agents write from it and check the draft against it.",
  },
  {
    word: "Agents",
    meaning:
      "The AI team. Drafters write, the composer combines several drafts into one, Continuity keeps the sauce and story straight, critics check voice and audience, the fact-checker checks real-world claims, the designer lays out PDFs, and the Maverick offers bold ideas. Agents, on the left, shows each one’s model and lets you coach it.",
  },
  {
    word: "Ask a character",
    meaning:
      "Interview a character from their own point of view: they know only what they would know at that point in the story.",
  },
  {
    word: "Output",
    meaning:
      "What you publish: a print-ready PDF, a cover, an ebook, audio, and the authorship report, which says which words came from you and which from AI.",
  },
  {
    word: "Spend cap",
    meaning:
      "The most a project may spend on AI. At the cap every model call stops until you raise it. It is under the gear icon.",
  },
  {
    word: "Snapshot",
    meaning:
      "A copy of the whole project, kept on this computer, that you can go back to. Under the save icon.",
  },
  {
    word: "Clone",
    meaning:
      "A separate copy of the project, to try another direction without touching the original. Under the save icon.",
  },
  {
    word: "Git and GitHub",
    meaning:
      "GitHub is a website that keeps copies of files; git is the tool it uses to record each saved state. Save to GitHub backs a project up and lets you work on it from another computer; Get the latest brings in a save made on another computer.",
  },
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<"how" | "words">("how");
  const tabClass = (t: "how" | "words") =>
    `rounded-md px-3 py-1.5 text-sm font-medium ${tab === t ? "bg-accent/15 text-ink" : "text-muted hover:bg-sunken hover:text-ink"}`;
  return (
    <Dialog title="How SkAIWriter works" onClose={onClose} wide>
      <div className="mb-4 flex gap-1" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "how"}
          className={tabClass("how")}
          onClick={() => setTab("how")}
        >
          How it works
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "words"}
          className={tabClass("words")}
          onClick={() => setTab("words")}
        >
          Words it uses
        </button>
      </div>
      {tab === "how" ? (
        <div className="space-y-4 text-sm">
          <p className="rounded-md bg-sunken px-3 py-2">
            SkAIWriter is an open-source project that does not profit from any
            activity: it has no fees, ads or commissions. What you pay for AI
            goes straight to the provider whose key you use.
          </p>
          <ol className="space-y-3">
            {STEPS.map((s, i) => (
              <li key={s.title} className="flex gap-3">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-semibold text-accent">
                  {i + 1}
                </span>
                <span>
                  <span className="font-medium">{s.title}.</span> {s.text}
                </span>
              </li>
            ))}
          </ol>
          <p className="text-muted">
            Claude models from Anthropic are preferred, and the only fully
            tested models for the key agents; other providers are used for niche
            work. To try SkAIWriter before paying, Google offers a free Gemini
            plan, with limits and terms of its own that SkAIWriter does not
            vouch for: <Out href={LINKS.geminiFreePlan}>read this first</Out>.
          </p>
          <p className="text-muted">
            Anything that costs money shows an estimate first and waits for your
            click. Each project has a spend cap, under the gear icon (project
            settings).
          </p>
          <p className="flex gap-4">
            <Out href={LINKS.guide}>The full guide</Out>
            <Out href={LINKS.issues}>Report a problem or ask a question</Out>
          </p>
        </div>
      ) : (
        <dl className="space-y-3 text-sm">
          {WORDS.map((w) => (
            <div key={w.word}>
              <dt className="font-medium">{w.word}</dt>
              <dd className="text-muted">{w.meaning}</dd>
            </div>
          ))}
        </dl>
      )}
    </Dialog>
  );
}

/** Help, in the top bar of every screen. */
export function HelpButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="How SkAIWriter works"
        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium text-muted hover:bg-sunken hover:text-ink"
      >
        <CircleHelp size={14} /> Help
      </button>
      {open && <HelpDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/** The home page's footer: About, Help, GitHub, and the version. */
export function HomeFooter() {
  const config = useQuery({ queryKey: ["config"], queryFn: api.config });
  const [open, setOpen] = useState<"about" | "help" | null>(null);
  const link = "text-muted hover:text-ink hover:underline";
  return (
    <footer className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-4 text-xs">
      <button type="button" className={link} onClick={() => setOpen("about")}>
        About
      </button>
      <button type="button" className={link} onClick={() => setOpen("help")}>
        Help
      </button>
      <a className={link} href={LINKS.repo} target="_blank" rel="noreferrer">
        GitHub
      </a>
      <a className={link} href={LINKS.issues} target="_blank" rel="noreferrer">
        Report a problem
      </a>
      {config.data && (
        <span className="ml-auto text-muted">
          Version {config.data.version}
        </span>
      )}
      {open === "about" && <AboutDialog onClose={() => setOpen(null)} />}
      {open === "help" && <HelpDialog onClose={() => setOpen(null)} />}
    </footer>
  );
}
