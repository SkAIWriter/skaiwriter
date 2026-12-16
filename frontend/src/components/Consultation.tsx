import Markdown from 'react-markdown';
import type { ChatMessage, Consultation } from '@skai/shared';

/** What the Producer asked its creative partner, and what the partner offered. The Producer decided. */
export function ConsultationNote({ consulted }: { consulted: Consultation }) {
  return (
    <details className="mt-1.5 rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs">
      <summary className="cursor-pointer select-none text-muted hover:text-ink">
        The Producer asked {consulted.agent} ({consulted.model}) for ideas first
      </summary>
      <p className="mt-1.5 italic text-muted">“{consulted.question}”</p>
      <div className="prose-chat mt-1.5">
        <Markdown>{consulted.ideas}</Markdown>
      </div>
      <p className="mt-1 text-muted">Suggestions only: the Producer decided what to use.</p>
    </details>
  );
}

/** What the Producer searched the web for before replying, and the pages it got back. */
export function SearchNote({ searched }: { searched: NonNullable<ChatMessage['searched']> }) {
  return (
    <details className="mt-1.5 rounded-md border border-line bg-bg px-2.5 py-1.5 text-xs">
      <summary className="cursor-pointer select-none text-muted hover:text-ink">
        The Producer searched the web first ({searched.sources.length} page{searched.sources.length === 1 ? '' : 's'})
      </summary>
      {searched.queries.map((q) => (
        <div key={q} className="mt-1.5">
          <p className="italic text-muted">“{q}”</p>
          <ul className="ml-4 list-disc">
            {searched.sources
              .filter((s) => s.query === q)
              .map((s) => (
                <li key={s.url}>
                  <a href={s.url} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                    {s.title || s.url}
                  </a>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </details>
  );
}
