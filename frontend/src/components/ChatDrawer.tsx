import { useEffect, useRef, useState } from 'react';
import { NewerOnGitHubReminder } from './GitHub';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { Loader2, PanelRightClose, Paperclip, Send } from 'lucide-react';
import { MODEL_KEY_NEEDED, wordCount, type ChatMessage } from '@skai/shared';
import { ApiError, api } from '../api/client';
import { ConsultationNote, SearchNote } from './Consultation';
import { Badge, Button, Dialog, ErrorNote } from './ui';

const UPLOAD_TYPES = '.txt,.md,.markdown,text/plain,text/markdown';

/** Text another screen hands to the chat for the author to read, change and send; `seq` grows with each hand-off. */
export interface ChatPrefill {
  text: string;
  seq: number;
}

export function ChatDrawer({ pid, prefill, onOpenMerge, onHide, onGetLatest }: { pid: string; prefill?: ChatPrefill | null; onOpenMerge: () => void; onHide: () => void; onGetLatest: () => void }) {
  const qc = useQueryClient();
  const chat = useQuery({ queryKey: ['chat', pid], queryFn: () => api.chat(pid) });
  const [text, setText] = useState('');
  const [upload, setUpload] = useState<{ name: string; content: string } | null>(null);
  const [note, setNote] = useState('');
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const send = useMutation({
    mutationFn: (message: string) => api.sendChat(pid, message),
    onMutate: (message) => {
      // Show the author's message at once.
      qc.setQueryData<ChatMessage[]>(['chat', pid], (old) => [
        ...(old ?? []),
        { role: 'author', text: message, at: new Date().toISOString(), intentIds: [] },
      ]);
      setText('');
    },
    onSettled: async () => {
      await qc.invalidateQueries({ queryKey: ['chat', pid] });
      await qc.invalidateQueries({ queryKey: ['project', pid] });
      await qc.invalidateQueries({ queryKey: ['overview', pid] });
      // The Producer can change agent settings and create or coach agents, and change PDF profiles.
      await qc.invalidateQueries({ queryKey: ['agents', pid] });
      await qc.invalidateQueries({ queryKey: ['pdf-builds', pid] });
    },
    // No model key, and the author chose "Go back": nothing was recorded, so the words go back in the box.
    onError: (err, message) => {
      if (err instanceof ApiError && err.code === MODEL_KEY_NEEDED) setText((t) => t || message);
    },
    onSuccess: (turn) => {
      // Asking the Producer to merge opens "Merge your changes", where the author starts it.
      if (turn.requestMerge) onOpenMerge();
    },
  });

  const sendUpload = useMutation({
    mutationFn: () => {
      if (!upload) throw new Error('No file chosen');
      return api.upload(pid, upload.name, upload.content, note);
    },
    onSuccess: async () => {
      setUpload(null);
      setNote('');
      await qc.invalidateQueries({ queryKey: ['project', pid] });
      await qc.invalidateQueries({ queryKey: ['overview', pid] });
      await qc.invalidateQueries({ queryKey: ['tree', pid] });
    },
  });

  // A hand-off is never sent for the author: it waits in the box for them to read and send.
  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    input.current?.focus();
  }, [prefill]);

  // Open at the latest message at once; glide only for messages that arrive while reading.
  const scrolledOnce = useRef(false);
  useEffect(() => {
    if (!chat.data) return;
    bottom.current?.scrollIntoView({ behavior: scrolledOnce.current ? 'smooth' : 'auto' });
    scrolledOnce.current = true;
  }, [chat.data, chat.data?.length, send.isPending]);

  const submit = () => {
    const t = text.trim();
    if (t && !send.isPending) send.mutate(t);
  };

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    setUpload({ name: f.name, content: await f.text() });
  };

  return (
    <aside className="flex h-full w-full flex-col border-l border-line bg-surface">
      <div className="flex items-start border-b border-line px-4 py-2.5">
        <div className="flex-1">
          <div className="text-sm font-semibold">Producer</div>
          <div className="text-xs text-muted">Talk it through. What you ask for collects as intents.</div>
        </div>
        <Button size="sm" variant="ghost" aria-label="Hide the chat" title="Hide the chat" onClick={onHide}>
          <PanelRightClose size={15} />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {chat.data?.length === 0 && (
          <p className="text-sm text-muted">
            Start anywhere: an idea (“what if every home had a small fusion furnace…”), a paragraph you wrote, or just the genre.
          </p>
        )}
        {chat.data?.map((m, i) => <Bubble key={`${m.at}-${i}`} message={m} onOpenMerge={onOpenMerge} />)}
        {send.isPending && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 size={14} className="animate-spin" /> The Producer is thinking…
          </div>
        )}
        <ErrorNote error={chat.error ?? send.error} />
        <div ref={bottom} />
      </div>

      <div className="border-t border-line p-3">
        <NewerOnGitHubReminder pid={pid} onGetLatest={onGetLatest} />
        <textarea
          ref={input}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          rows={3}
          placeholder="Message the Producer. Shift+Enter for a new line."
          className="w-full resize-none rounded-md border border-line bg-bg p-2.5 text-sm outline-none focus:border-accent"
        />
        <div className="mt-2 flex items-center justify-between">
          <Button size="sm" variant="ghost" onClick={() => fileInput.current?.click()}>
            <Paperclip size={14} /> Upload text
          </Button>
          <input
            ref={fileInput}
            type="file"
            accept={UPLOAD_TYPES}
            className="hidden"
            onChange={(e) => {
              void pickFile(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <Button size="sm" variant="primary" disabled={!text.trim() || send.isPending} onClick={submit}>
            <Send size={14} /> Send
          </Button>
        </div>
      </div>

      {upload && (
        <Dialog
          title={`Upload ${upload.name}`}
          onClose={() => setUpload(null)}
          footer={
            <>
              <Button onClick={() => setUpload(null)}>Cancel</Button>
              <Button variant="primary" disabled={sendUpload.isPending} onClick={() => sendUpload.mutate()}>
                Add as an intent
              </Button>
            </>
          }
        >
          <p className="text-sm text-muted">
            {wordCount(upload.content)} words. The original is kept in author/uploads/, and integrating it
            becomes an intent.
          </p>
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="Optional: where it goes, or what to do with it."
            className="mt-3 w-full rounded-md border border-line bg-bg p-2.5 text-sm outline-none focus:border-accent"
          />
          <ErrorNote error={sendUpload.error} />
        </Dialog>
      )}
    </aside>
  );
}

function Bubble({ message, onOpenMerge }: { message: ChatMessage; onOpenMerge: () => void }) {
  const mine = message.role === 'author';
  return (
    <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[90%] rounded-lg px-3 py-2 text-sm ${mine ? 'bg-accent/10' : 'bg-sunken'}`}>
        {mine ? <p className="whitespace-pre-wrap">{message.text}</p> : <div className="prose-chat"><Markdown>{message.text}</Markdown></div>}
        {!mine && message.searched && <SearchNote searched={message.searched} />}
        {!mine && message.consulted && <ConsultationNote consulted={message.consulted} />}
        {!mine && message.intentIds.length > 0 && (
          <button type="button" className="mt-1.5 block" title="Open Merge your changes" onClick={onOpenMerge}>
            <Badge tone="accent">
              {message.intentIds.length} intent{message.intentIds.length > 1 ? 's' : ''} captured →
            </Badge>
          </button>
        )}
      </div>
    </div>
  );
}
