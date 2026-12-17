import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { BookOpen, CheckCircle2, Circle, FileArchive, FileDown, GitPullRequestArrow, MessageSquare, PenLine } from 'lucide-react';
import { versionName, type ProjectOverview, type ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { ago } from '../lib/time';
import { Button, ErrorNote, usd } from './ui';
import { downloadPublished, useOutputs } from './ProjectActions';

/** The project's home page: where the work stands, what has been made from it, and what it has cost. */
export function ProjectHome({
  pid,
  project,
  chatOpen,
  onOpenChat,
  onOpenMerge,
  onOpenDraft,
  onOpenFile,
  onAskProducer,
}: {
  pid: string;
  project: ProjectState;
  chatOpen: boolean;
  onOpenChat: () => void;
  onOpenMerge: () => void;
  onOpenDraft: (() => void) | null;
  onOpenFile: (path: string) => void;
  onAskProducer: (text: string) => void;
}) {
  const outputs = useOutputs({ pid, project, onOpenFile, onAskProducer });
  // A new version, or new intents, change what this page shows.
  const overview = useQuery({ queryKey: ['overview', pid, project.latestVersion, project.merge.waitingIntentIds.length], queryFn: () => api.overview(pid), refetchInterval: 30_000 });
  const o = overview.data;
  const name = project.id.split('/').pop() ?? '';
  const fields = project.meta.fields;
  const workingTitle = fields.workingTitle?.trim() ?? '';
  const showTitle = workingTitle !== '' && workingTitle.toLowerCase() !== name.trim().toLowerCase();
  const cost = project.cost;
  const spentShare = cost.capUsd > 0 ? Math.min(1, cost.totalUsd / cost.capUsd) : 0;

  return (
    <div className="mx-auto max-w-4xl px-6 py-8">
      <header>
        <h1 className="font-serif text-3xl tracking-tight">{name}</h1>
        {showTitle && <p className="mt-1 text-sm italic text-muted">Working title: {workingTitle}</p>}
        <p className="mt-2 text-sm text-muted">
          {[fields.targetFormat, project.latestVersion ? `Version ${project.latestVersion}` : 'No version yet', o?.lastWorkedAt ? `last worked on ${ago(o.lastWorkedAt)}` : '']
            .filter(Boolean)
            .join(' · ')}
        </p>
      </header>

      {project.merge.state === 'running' && (
        <Banner tone="accent" action={<Button size="sm" onClick={onOpenMerge}>Watch it</Button>}>
          A merge is running.
        </Banner>
      )}
      {project.merge.needsAuthor && (
        <Banner tone="warn" action={<Button size="sm" variant="primary" onClick={onOpenMerge}>Open the merge</Button>}>
          A merge needs you.
        </Banner>
      )}

      {o && (
        <NextStep
          step={o.nextStep}
          waiting={o.pendingIntents}
          hasDraft={project.latestVersion > 0}
          chatOpen={chatOpen}
          onOpenChat={onOpenChat}
          onOpenMerge={onOpenMerge}
          onOpenDraft={onOpenDraft}
          onSeeOutputs={() => document.getElementById(OUTPUTS_ID)?.scrollIntoView({ behavior: 'smooth' })}
        />
      )}

      <section className={`mt-8 grid grid-cols-2 gap-3 ${project.latestVersion ? 'lg:grid-cols-4' : ''}`}>
        {project.latestVersion > 0 && (
          <>
            <Stat label="Words" value={o ? o.words.toLocaleString() : '…'} note={fields.targetLength ? `Target: ${fields.targetLength}` : undefined} />
            <Stat label="Chapters" value={o ? String(o.chapters) : '…'} note={o && o.pictures > 0 ? `${o.pictures} picture${o.pictures === 1 ? '' : 's'}` : undefined} />
          </>
        )}
        <Stat
          label="Changes waiting"
          value={o ? String(o.pendingIntents) : '…'}
          note={o && o.pendingIntents > 0 ? undefined : 'Nothing waiting'}
          action={o && o.pendingIntents > 0 ? <Button size="sm" onClick={onOpenMerge}><GitPullRequestArrow size={14} /> Merge</Button> : undefined}
        />
        <Stat label="Spent on AI" value={usd(cost.totalUsd)} note={`of a ${usd(cost.capUsd)} cap`}>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken">
            <div className={`h-full rounded-full ${cost.overCap ? 'bg-danger' : cost.overAlert ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${spentShare * 100}%` }} />
          </div>
        </Stat>
      </section>

      {onOpenDraft && o?.nextStep !== 'edit-or-publish' && (
        <div className="mt-4">
          <Button variant="primary" onClick={onOpenDraft}>
            <BookOpen size={15} /> Open the draft
          </Button>
        </div>
      )}

      {project.latestVersion > 0 && o && (
        <section id={OUTPUTS_ID} className="mt-8 rounded-lg border border-line bg-surface p-5">
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <h2 className="font-semibold">Ready to publish</h2>
              <p className="mt-1 text-xs text-muted">For {versionName(project.latestVersion)}. These are also in the Publish menu at the top.</p>
            </div>
            <Button size="sm" onClick={() => downloadPublished(pid)} title="The draft and everything made from this version, in one file. Free.">
              <FileArchive size={14} /> Download everything (zip)
            </Button>
          </div>
          <ul className="mt-4 divide-y divide-line text-sm">
            <Output label="Print-ready PDF" done={o.outputs.pdfs.length > 0} onOpen={() => outputs.open('pdf')}>
              {o.outputs.pdfs.length ? o.outputs.pdfs.map((p) => `${p.name}, ${p.pages} pages`).join('; ') : 'Not built yet'}
            </Output>
            <Output label="Cover" done={o.outputs.covers > 0} onOpen={() => outputs.open('cover')}>
              {o.outputs.covers ? `${o.outputs.covers} version${o.outputs.covers === 1 ? '' : 's'}${o.outputs.currentCover ? `, c${String(o.outputs.currentCover).padStart(4, '0')} in use` : ''}` : 'Not made yet'}
            </Output>
            <Output label="Ebook (EPUB)" done={o.outputs.ebookProblem === null} onOpen={() => outputs.open('ebook')}>
              {o.outputs.ebookProblem ?? 'Ready to download'}
            </Output>
            <Output label="Audiobook" done={o.outputs.audio} onOpen={() => outputs.open('book-audio')}>
              {o.outputs.audio ? 'The whole book has been read aloud' : 'Not made yet'}
            </Output>
            <Output label="Authorship report" done onOpen={() => outputs.open('authorship')}>
              Ready: which words came from you and which from AI
            </Output>
          </ul>
        </section>
      )}
      <ErrorNote error={overview.error} />
      {outputs.windows}
    </div>
  );
}

const OUTPUTS_ID = 'project-outputs';

/** What to do next, from nothing at all to a draft ready to publish. */
function NextStep({
  step,
  waiting,
  hasDraft,
  chatOpen,
  onOpenChat,
  onOpenMerge,
  onOpenDraft,
  onSeeOutputs,
}: {
  step: ProjectOverview['nextStep'];
  waiting: number;
  hasDraft: boolean;
  chatOpen: boolean;
  onOpenChat: () => void;
  onOpenMerge: () => void;
  onOpenDraft: (() => void) | null;
  onSeeOutputs: () => void;
}) {
  const chat = !chatOpen && (
    <Button onClick={onOpenChat}>
      <MessageSquare size={15} /> Open the Producer
    </Button>
  );
  if (step === 'edit-or-publish') {
    return (
      <section className="mt-8">
        <h2 className="text-lg font-semibold">Your draft is ready. What next?</h2>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Choice icon={<PenLine size={20} />} title="Make more edits" text="Tell the Producer what to change, or edit the draft yourself. Your edits wait as changes until you merge them into the next version.">
            {onOpenDraft && (
              <Button variant="primary" onClick={onOpenDraft}>
                <BookOpen size={15} /> Open the draft
              </Button>
            )}
            {chat}
          </Choice>
          <Choice icon={<FileDown size={20} />} title="Publish" text="Make what you publish from this version: a print-ready PDF, a cover, an ebook, an audiobook.">
            <Button variant="primary" onClick={onSeeOutputs}>
              <FileDown size={15} /> Publish
            </Button>
          </Choice>
        </div>
      </section>
    );
  }
  const s = {
    start: { title: 'Start by talking to the Producer about what you want to work on.', text: 'Tell it your idea, who it is for, and anything you already have.' },
    'keep-talking': {
      title: 'Keep talking to the Producer about what you want to write.',
      text: 'As it understands what you want, it captures it as intents: the changes a merge will make. Then you can merge them into a draft.',
    },
    merge: {
      title: 'Next step: merge your changes into a draft.',
      text: `${waiting === 1 ? '1 change is' : `${waiting} changes are`} waiting. Merge your changes turns them into ${hasDraft ? 'the next version of the draft' : 'a first draft'}. You can keep talking first; anything new joins the waiting changes.`,
    },
  }[step];
  return (
    <section className="mt-8 rounded-lg border border-line bg-surface px-6 py-10 text-center">
      {step === 'merge' ? <GitPullRequestArrow size={28} className="mx-auto text-accent" /> : <MessageSquare size={28} className="mx-auto text-accent" />}
      <h2 className="mt-4 text-lg font-semibold">{s.title}</h2>
      <p className="mx-auto mt-3 max-w-lg text-sm text-muted">{s.text}</p>
      <div className="mt-6 flex justify-center gap-2">
        {step === 'merge' && (
          <Button variant="primary" onClick={onOpenMerge}>
            <GitPullRequestArrow size={15} /> Merge your changes
          </Button>
        )}
        {chat}
      </div>
    </section>
  );
}

function Choice({ icon, title, text, children }: { icon: ReactNode; title: string; text: string; children: ReactNode }) {
  return (
    <div className="flex flex-col rounded-lg border border-line bg-surface p-5">
      <div className="flex items-center gap-2 text-accent">
        {icon}
        <h3 className="font-semibold text-ink">{title}</h3>
      </div>
      <p className="mt-2 flex-1 text-sm text-muted">{text}</p>
      <div className="mt-4 flex flex-wrap gap-2">{children}</div>
    </div>
  );
}

function Banner({ tone, action, children }: { tone: 'accent' | 'warn'; action: ReactNode; children: ReactNode }) {
  return (
    <div className={`mt-6 flex items-center gap-3 rounded-lg border px-4 py-3 text-sm ${tone === 'warn' ? 'border-warn/40 bg-warn/10' : 'border-accent/40 bg-accent/10'}`}>
      <span className="flex-1 font-medium">{children}</span>
      {action}
    </div>
  );
}

function Stat({ label, value, note, action, children }: { label: string; value: string; note?: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className="mt-1 flex items-center justify-between gap-2">
        <span className="text-2xl font-semibold tabular-nums">{value}</span>
        {action}
      </div>
      {note && <div className="mt-1 line-clamp-3 text-xs text-muted">{note}</div>}
      {children}
    </div>
  );
}

function Output({ label, done, onOpen, children }: { label: string; done: boolean; onOpen: () => void; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2.5">
      {done ? <CheckCircle2 size={16} className="shrink-0 text-ok" /> : <Circle size={16} className="shrink-0 text-muted" />}
      <span className="w-40 shrink-0 font-medium">{label}</span>
      <span className={`flex-1 ${done ? '' : 'text-muted'}`}>{children}</span>
      <Button size="sm" onClick={onOpen}>
        Open
      </Button>
    </li>
  );
}
