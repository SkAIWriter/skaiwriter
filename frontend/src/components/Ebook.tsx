import { useQuery } from '@tanstack/react-query';
import { Download, Loader2 } from 'lucide-react';
import { api } from '../api/client';
import { Button, Dialog, ErrorNote } from './ui';

/** The ebook (spec §10.6): what the EPUB will hold, and the download. Made on request, free. */
export function EbookDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const info = useQuery({ queryKey: ['ebook', pid], queryFn: () => api.ebookInfo(pid) });
  const e = info.data;
  return (
    <Dialog
      title="Ebook (EPUB)"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          {e && !e.problem && (
            <a href={api.ebookUrl(pid)} download={e.fileName} className="inline-flex h-9 items-center gap-1.5 rounded-md border border-transparent bg-accent px-3.5 text-sm font-medium text-on-accent hover:bg-accent/90">
              <Download size={15} /> Download the EPUB
            </a>
          )}
        </>
      }
    >
      {info.isPending && <Loader2 size={16} className="animate-spin text-accent" aria-label="Loading" />}
      {info.error && <ErrorNote error={info.error} />}
      {e && (
        <div className="space-y-3 text-sm">
          <p className="text-muted">
            A reflowable EPUB 3 of the latest version: the reader's device sets the type size and the pages. Amazon KDP takes it as it is, and so do Apple Books, Kobo and Google Play. Made fresh each time, for nothing.
          </p>
          {e.problem ? (
            <p className="text-warn">{e.problem}</p>
          ) : (
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
              <dt className="text-muted">Version</dt>
              <dd>v{String(e.version).padStart(4, '0')}</dd>
              <dt className="text-muted">Title</dt>
              <dd>{e.title}</dd>
              <dt className="text-muted">Author</dt>
              <dd>{e.author || <span className="text-muted">None yet: it comes from the author line in Publish › Cover.</span>}</dd>
              <dt className="text-muted">Cover</dt>
              <dd>{e.cover ? `The front of cover c${String(e.cover).padStart(4, '0')}, cut at the trim` : <span className="text-muted">None: make one in Publish › Cover, or upload your own to KDP.</span>}</dd>
              <dt className="text-muted">Contents</dt>
              <dd>
                {e.chapters.length} section{e.chapters.length === 1 ? '' : 's'}
                {e.pictures ? `, ${e.pictures} picture${e.pictures === 1 ? '' : 's'}` : ''}
              </dd>
              <dt className="text-muted">Language</dt>
              <dd>{e.language}</dd>
            </dl>
          )}
        </div>
      )}
    </Dialog>
  );
}
