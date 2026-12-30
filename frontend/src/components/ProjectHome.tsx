import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, FileArchive, GitPullRequestArrow, MessageSquare } from 'lucide-react';
import { versionName, type MergeRecord, type ProjectState } from '@skai/shared';
import { api } from '../api/client';
import { ago } from '../lib/time';
import { STATE_WORDS } from './merge/mergeWords';
import { Button, ErrorNote, usd } from './ui';
import { useOutputs } from './ProjectActions';

/**
 * The project's home page (spec §10): the work's numbers, then only what can be done now: merge,
 * publish, or, when neither is possible, start with the Producer. What it says about the merge
 * comes from the merge record alone: counting intents itself, it once offered to start a merge
 * for changes a finished merge already held.
 */
export function ProjectHome({
  pid,
  project,
  chatOpen,
  onOpenChat,
  onOpenMerge,
  onOpenFile,
  onAskProducer,
}: {
  pid: string;
  project: ProjectState;
  chatOpen: boolean;
  onOpenChat: () => void;
  onOpenMerge: () => void;
  onOpenFile: (path: string) => void;
  onAskProducer: (text: string) => void;
}) {
  const outputs = useOutputs({ pid, project, onOpenFile, onAskProducer });
  const overview = useQuery({ queryKey: ['overview', pid, project.latestVersion], queryFn: () => api.overview(pid), refetchInterval: 30_000 });
  const o = overview.data;
  const name = project.id.split('/').pop() ?? '';
  const fields = project.meta.fields;
  const workingTitle = fields.workingTitle?.trim() ?? '';
  const showTitle = workingTitle !== '' && workingTitle.toLowerCase() !== name.trim().toLowerCase();
  const cost = project.cost;
  const merge = project.merge;
  const inMerge = merge.includedIntentIds.length;
  const waiting = merge.waitingIntentIds.length;
  const canMerge = merge.state !== 'not_merging';
  const canPublish = project.latestVersion > 0;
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

      <section className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Words in publication" value={o ? o.words.toLocaleString() : '…'} note={fields.targetLength ? `Target: ${fields.targetLength}` : undefined} />
        <Stat label="Chapters" value={o ? String(o.chapters) : '…'} note={o && o.pictures > 0 ? `${o.pictures} picture${o.pictures === 1 ? '' : 's'}` : undefined} />
        <Stat label="Unmerged changes" value={String(inMerge + waiting)} note={inMerge ? `${inMerge} in the merge${waiting ? `, ${waiting} for the next` : ''}` : undefined} />
        <Stat label="Spent on AI" value={usd(cost.totalUsd)} note={`of a ${usd(cost.capUsd)} cap`}>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken">
            <div className={`h-full rounded-full ${cost.overCap ? 'bg-danger' : cost.overAlert ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${spentShare * 100}%` }} />
          </div>
        </Stat>
      </section>

      {canMerge && <MergeBlock merge={merge} onOpenMerge={onOpenMerge} />}
      {!canMerge && !canPublish && <GetStarted follows={project.meta.sequel?.of ?? null} chatOpen={chatOpen} onOpenChat={onOpenChat} />}

      {canPublish && o && (
        <section className="mt-8 rounded-lg border border-line bg-surface p-5">
          <div className="flex items-start gap-3">
            <div className="flex-1">
              <h2 className="font-semibold">Ready to publish</h2>
              <p className="mt-1 text-xs text-muted">For {versionName(project.latestVersion)}. These are also in the Publish menu at the top.</p>
            </div>
            <Button size="sm" onClick={() => outputs.open('zip')} title="The draft and everything made from this version, in one file. Free.">
              <FileArchive size={14} /> Download everything (zip)
            </Button>
          </div>
          <ul className="mt-4 divide-y divide-line text-sm">
            <Output label="Print-ready PDF" done={o.outputs.pdfs.length > 0} onOpen={() => outputs.open('pdf')}>
              {o.outputs.pdfs.length ? o.outputs.pdfs.map((p) => `${p.name}, ${p.pages} pages`).join('; ') : o.outputs.pdfsOutdated ? 'Out of date: the files included in publication changed. Update it.' : 'Not built yet'}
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

/** The merge, in the merge page's own words, and the one button that opens it. */
function MergeBlock({ merge, onOpenMerge }: { merge: MergeRecord; onOpenMerge: () => void }) {
  const words = STATE_WORDS[merge.state](merge);
  const now = merge.progress?.label ?? merge.reason?.text;
  return (
    <section className={`mt-8 flex items-center gap-5 rounded-lg border p-5 ${merge.needsAuthor ? 'border-warn/40 bg-warn/10' : 'border-line bg-surface'}`}>
      <div className="flex-1">
        <h2 className="font-semibold">{words.title}</h2>
        {now && <p className="mt-1 text-sm">{now}</p>}
        <p className="mt-1 text-sm text-muted">{words.headline}</p>
      </div>
      <Button variant="primary" className="shrink-0" onClick={onOpenMerge}>
        <GitPullRequestArrow size={15} /> Review and merge changes
      </Button>
    </section>
  );
}

/** Nothing to merge and nothing to publish: the work starts in the chat. */
function GetStarted({ follows, chatOpen, onOpenChat }: { follows: string | null; chatOpen: boolean; onOpenChat: () => void }) {
  return (
    <section className="mt-8 rounded-lg border border-line bg-surface px-6 py-10 text-center">
      <MessageSquare size={28} className="mx-auto text-accent" />
      <h2 className="mt-4 text-lg font-semibold">Chat with the Producer to get started</h2>
      <p className="mx-auto mt-3 max-w-lg text-sm text-muted">
        {follows ? `It knows how ${follows} ended. Tell it where the story goes from there.` : 'Tell it your idea, who it is for, and anything you already have.'} As it understands what you want, it captures the changes to make. Then you can merge them into a first draft here.
      </p>
      {!chatOpen && (
        <Button variant="primary" className="mt-6" onClick={onOpenChat}>
          <MessageSquare size={15} /> Open the Producer
        </Button>
      )}
    </section>
  );
}

function Stat({ label, value, note, children }: { label: string; value: string; note?: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-line bg-surface p-4">
      <div className="text-xs font-medium text-muted">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums">{value}</div>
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
