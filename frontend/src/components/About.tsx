import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleHelp, ExternalLink } from 'lucide-react';
import { api } from '../api/client';
import { LINKS } from '../lib/links';
import { KEY_TERMS } from '../lib/terms';
import { Dialog } from './ui';

function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
      {children} <ExternalLink size={12} />
    </a>
  );
}

export function AboutDialog({ onClose }: { onClose: () => void }) {
  const config = useQuery({ queryKey: ['config'], queryFn: api.config });
  return (
    <Dialog title="About SkAIWriter" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>
          A writing studio that runs on your own computer. You and a team of AI agents, led by a Producer, take a written work from idea to publication: a picture book, a novel,
          essays, a screenplay.
        </p>
        <p>
          <Out href={LINKS.circlePondOnAmazon}>Circle Pond</Out>, an illustrated storybook, was made with it from first idea to a book on sale.
        </p>
        <p>Your projects and keys stay on this computer. Text goes to the AI services you add keys for, and to GitHub only when you save there.</p>
        <p className="text-muted">
          Version {config.data?.version ?? '…'}. Free and open source (<Out href={LINKS.licence}>MIT licence</Out>).
        </p>
        <p className="flex gap-4">
          <Out href={LINKS.site}>skaiwriter.com</Out>
          <Out href={LINKS.repo}>SkAIWriter on GitHub</Out>
          <Out href={LINKS.issues}>Report a problem</Out>
        </p>
      </div>
    </Dialog>
  );
}

const STEPS: { title: string; text: string }[] = [
  { title: 'Start a project', text: 'Add a project on the Projects screen, or open an example to see a finished one.' },
  { title: 'Talk to the Producer', text: 'In the chat on the right, say what you want: an idea, a change, a rule to follow. The Producer turns it into changes waiting to be made.' },
  { title: 'Edit directly', text: 'Open any file on the left and edit it. Your edits wait with the rest.' },
  { title: 'Merge your changes', text: 'When you are ready, the team writes and checks the work. You see what it cost, accept or reject each change, and decide what is still open. Each time you save is a new version.' },
  { title: 'Publish', text: 'From the Publish menu, build a print-ready PDF, a cover and an ebook, or download everything in one zip file.' },
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="How SkAIWriter works" onClose={onClose} wide>
      <div className="space-y-4 text-sm">
        <p className="rounded-md bg-sunken px-3 py-2">
          SkAIWriter is an open-source project that does not profit from any activity: it has no fees, ads or commissions. What you pay for AI goes straight to the provider whose key you use.
        </p>
        <ol className="space-y-3">
          {STEPS.map((s, i) => (
            <li key={s.title} className="flex gap-3">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-accent/15 text-xs font-semibold text-accent">{i + 1}</span>
              <span>
                <span className="font-medium">{s.title}.</span> {s.text}
              </span>
            </li>
          ))}
        </ol>
        <p className="text-muted">
          Claude models from Anthropic are preferred, and the only fully tested models for the key agents; other providers are used for niche work. To try SkAIWriter before paying,
          Google offers a free Gemini plan, with limits and terms of its own that SkAIWriter does not vouch for: <Out href={LINKS.geminiFreePlan}>read this first</Out>.
        </p>
        <p className="text-muted">Anything that costs money shows an estimate first and waits for your click. Each project has a spend cap, under the gear icon (project settings).</p>
        <p className="flex gap-4">
          <Out href={LINKS.guide}>The full guide</Out>
          <Out href={LINKS.issues}>Report a problem or ask a question</Out>
        </p>
      </div>
      <h3 className="mb-3 mt-6 border-t border-line pt-4 text-sm font-semibold">Key SkAIWriter Terms</h3>
      <dl className="space-y-3 text-sm">
        {KEY_TERMS.map((t) => (
          <div key={t.word}>
            <dt className="font-medium">{t.word}</dt>
            <dd className="text-muted">{t.meaning}</dd>
          </div>
        ))}
      </dl>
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
  const config = useQuery({ queryKey: ['config'], queryFn: api.config });
  const [open, setOpen] = useState<'about' | 'help' | null>(null);
  const link = 'text-muted hover:text-ink hover:underline';
  return (
    <footer className="mt-10 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-4 text-xs">
      <button type="button" className={link} onClick={() => setOpen('about')}>
        About
      </button>
      <button type="button" className={link} onClick={() => setOpen('help')}>
        Help
      </button>
      <a className={link} href={LINKS.repo} target="_blank" rel="noreferrer">
        GitHub
      </a>
      <a className={link} href={LINKS.issues} target="_blank" rel="noreferrer">
        Report a problem
      </a>
      {config.data && <span className="ml-auto text-muted">Version {config.data.version}</span>}
      {open === 'about' && <AboutDialog onClose={() => setOpen(null)} />}
      {open === 'help' && <HelpDialog onClose={() => setOpen(null)} />}
    </footer>
  );
}
