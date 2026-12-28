import { useMemo, useState } from 'react';
import { diffLines, diffWordsWithSpace } from 'diff';
import Markdown from 'react-markdown';
import type { MergePassage } from '@skai/shared';
import { StoryMarkdown } from './Pictures';

/** Unchanged runs longer than this many lines fold, keeping a little context either side. */
const FOLD_LINES = 8;
const CONTEXT_LINES = 2;

type Segment =
  | { kind: 'same'; text: string }
  | { kind: 'change'; parts: { value: string; added?: boolean; removed?: boolean }[] };

function buildSegments(before: string, after: string): Segment[] {
  const segments: Segment[] = [];
  const lines = diffLines(before, after);
  for (let i = 0; i < lines.length; i++) {
    const part = lines[i];
    if (!part) continue;
    if (!part.added && !part.removed) {
      segments.push({ kind: 'same', text: part.value });
      continue;
    }
    // Pair a removal with the addition that follows it, then diff the pair word by word.
    const next = lines[i + 1];
    if (part.removed && next?.added) {
      segments.push({ kind: 'change', parts: diffWordsWithSpace(part.value, next.value) });
      i++;
    } else {
      segments.push({ kind: 'change', parts: [{ value: part.value, added: part.added, removed: part.removed }] });
    }
  }
  return segments;
}

function Same({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const lines = text.split('\n');
  if (open || lines.length <= FOLD_LINES) return <span className="text-muted">{text}</span>;
  return (
    <span className="text-muted">
      {lines.slice(0, CONTEXT_LINES).join('\n')}
      {'\n'}
      <button type="button" className="my-1 rounded bg-sunken px-2 py-0.5 font-sans text-xs text-muted hover:text-ink" onClick={() => setOpen(true)}>
        {lines.length - CONTEXT_LINES * 2} unchanged lines
      </button>
      {'\n'}
      {lines.slice(-CONTEXT_LINES).join('\n')}
    </span>
  );
}

/** One changed passage as highlighted markup, word by word. */
export function DiffPassage({ before, after }: { before: string; after: string }) {
  return <Parts parts={useMemo(() => diffWordsWithSpace(before, after), [before, after])} />;
}

/** How much of the unchanged text either side shows with a passage. */
const CONTEXT_CHARS = 400;

/** The passage at `at`, marked up, with the unchanged text around it. */
export function PassageInContext({ passages, at, context = CONTEXT_CHARS }: { passages: MergePassage[]; at: number; context?: number }) {
  const passage = passages[at];
  if (passage?.kind !== 'change') return null;
  const same = (p: MergePassage | undefined) => (p?.kind === 'same' ? p.text : '');
  const lead = same(passages[at - 1]);
  const tail = same(passages[at + 1]);
  return (
    <div className="whitespace-pre-wrap break-words font-serif text-[15px] leading-relaxed">
      <span className="text-muted">
        {lead.length > context && '…'}
        {lead.slice(-context)}
      </span>
      <DiffPassage before={passage.before} after={passage.after} />
      <span className="text-muted">
        {tail.slice(0, context)}
        {tail.length > context && '…'}
      </span>
    </div>
  );
}

function Parts({ parts }: { parts: { value: string; added?: boolean; removed?: boolean }[] }) {
  return (
    <span>
      {parts.map((p, j) =>
        p.added ? (
          <ins key={j} className="bg-added no-underline">
            {p.value}
          </ins>
        ) : p.removed ? (
          <del key={j} className="bg-removed text-ink/70">
            {p.value}
          </del>
        ) : (
          <span key={j}>{p.value}</span>
        ),
      )}
    </span>
  );
}

/** The proposed change as highlighted markup: additions green, removals struck through in red. */
/** With `pid`, pictures in a new file show as they stand now. */
export function DiffView({ before, after, pid }: { before: string | null; after: string; pid?: string }) {
  const segments = useMemo(() => buildSegments(before ?? '', after), [before, after]);
  if (after === '' && before) return <p className="text-sm text-danger">This file is deleted.</p>;
  // A new file is all addition; it reads better formatted than as one block of highlight.
  if (before === null) {
    return (
      <div className="prose-read !max-w-none !p-0">
        {pid ? <StoryMarkdown pid={pid}>{after}</StoryMarkdown> : <Markdown>{after}</Markdown>}
      </div>
    );
  }
  return (
    <div className="whitespace-pre-wrap break-words font-serif text-[15px] leading-relaxed">
      {segments.map((s, i) => (s.kind === 'same' ? <Same key={i} text={s.text} /> : <Parts key={i} parts={s.parts} />))}
    </div>
  );
}
