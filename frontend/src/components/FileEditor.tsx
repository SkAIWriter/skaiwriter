import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import CodeMirror, { type ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import { EditorView } from '@codemirror/view';
import { api } from '../api/client';
import { Badge, Button, ErrorNote } from './ui';
import { readUnsaved, writeUnsaved } from '../lib/drafts';
import { locate, type FindTarget } from '../lib/findText';
import { AudioPlayer } from './AudioPlayer';
import { ReadAloud, SpeedPicker, useRememberedSpeed } from './ReadAloud';
import { ListenEdit } from './ListenEdit';
import { PictureDialog, StoryMarkdown, usePictureThumbnails } from './Pictures';
import { GitCompare, ImageIcon } from 'lucide-react';
import { imageLine, versionName, type CanvasFile } from '@skai/shared';
import { BringForward } from './BringForward';

const MODE_TEXT = {
  intent: 'Saving adds this edit as an intent. The file changes when you accept a merge.',
  direct: 'Saved directly. This file configures the project; it is not part of sauce or the draft.',
  'read-only': 'Read-only. This folder is an audit trail or is managed by SkAIWriter.',
} as const;

const extensions = [markdown(), EditorView.lineWrapping];

/** A PDF in a version folder: a build round, or an earlier build. */
const PDF_PATH = /^output\/v(\d{4,})\/.+\.pdf$/;
const AUDIO_PATH = /^assistant\/audio\/[^/]+\.mp3$/;

/** A chapter of a committed draft: these can be listened to and talked back to, and take pictures. */
const DRAFT_FILE = /^output\/v(\d{4,})\/draft\/.+\.(md|txt)$/;
/** A picture attempt, or a version's copy of a picture (spec §10.2). */
const ATTEMPT_PATH = /^assistant\/images\/([a-z0-9-]+)\/a(\d+)\.(png|jpg|webp)$/;
const VERSION_PICTURE = /^output\/v(\d{4,})\/images\/([a-z0-9-]+)\.(png|jpg|webp)$/;

interface EditorProps {
  pid: string;
  path: string;
  /** For a document of an older version: the same document in the current one, when it is still there. */
  current: string | null;
  /** Words to show, chosen in a search. */
  find?: FindTarget;
  onOpenMerge: () => void;
  onOpenFile: (path: string) => void;
}

/** The version a draft file belongs to, e.g. v0016. */
const versionOf = (path: string) => versionName(Number(DRAFT_FILE.exec(path)?.[1] ?? 0));

export function FileEditor(props: EditorProps) {
  const { pid, path } = props;
  const pdf = PDF_PATH.exec(path);
  if (pdf) {
    return (
      <div className="p-6 text-sm">
        <code className="font-mono text-xs text-muted">{path}</code>
        <p className="mt-3">
          <a className="text-accent hover:underline" href={api.pdfFileUrl(pid, path)} target="_blank" rel="noopener">
            Open this PDF of version {Number(pdf[1])}
          </a>
        </p>
      </div>
    );
  }
  if (AUDIO_PATH.test(path)) return <AudioFileView pid={pid} path={path} />;
  const attempt = ATTEMPT_PATH.exec(path);
  const committed = VERSION_PICTURE.exec(path);
  if (attempt?.[1] || committed?.[2]) {
    const src = attempt?.[1] ? api.attemptUrl(pid, attempt[1], Number(attempt[2])) : api.pictureUrl(pid, committed?.[2] ?? '', Number(committed?.[1]));
    return (
      <div className="space-y-3 p-6">
        <code className="block font-mono text-xs text-muted">{path}</code>
        <img src={src} alt="" className="max-h-[75vh] rounded-md border border-line" />
      </div>
    );
  }
  return <TextFileEditor {...props} />;
}

/** Saved read-aloud audio plays here; it costs nothing to replay. */
function AudioFileView({ pid, path }: { pid: string; path: string }) {
  const url = api.audioUrl(pid, path);
  const [speed, setSpeed] = useRememberedSpeed();
  const fileName = path.split('/').pop() ?? 'audio.mp3';
  return (
    <div className="max-w-2xl space-y-4 p-6 text-sm">
      <code className="block font-mono text-xs text-muted">{path}</code>
      <AudioPlayer src={url} speed={speed} />
      <SpeedPicker speed={speed} onChange={setSpeed} />
      <div className="flex gap-4">
        <a className="text-accent hover:underline" href={url} target="_blank" rel="noopener">
          Open in a new tab
        </a>
        <a className="text-accent hover:underline" href={url} download={fileName}>
          Download MP3
        </a>
      </div>
    </div>
  );
}

function TextFileEditor({ pid, path, current, find, onOpenMerge, onOpenFile }: EditorProps) {
  const [comparing, setComparing] = useState(false);
  const qc = useQueryClient();
  const file = useQuery({ queryKey: ['file', pid, path], queryFn: () => api.file(pid, path) });
  // Unsaved text survives moving to another file: it is kept per file until saved or reverted.
  const [text, setTextState] = useState<string | null>(() => readUnsaved(pid, path));
  const [added, setAdded] = useState(false);
  const isMarkdown = /\.(md|markdown)$/.test(path);
  // Markdown reads formatted; files the author can edit open for editing, others for reading.
  const [reading, setReading] = useState<boolean | null>(null);
  const editor = useRef<ReactCodeMirrorRef>(null);
  const [view, setView] = useState<EditorView | null>(null);
  const shown = useRef(0);
  const [picture, setPicture] = useState<{ id?: string } | null>(null);
  const openPicture = useCallback((id: string) => setPicture({ id }), []);
  const thumbnails = usePictureThumbnails(pid, openPicture);
  const editorExtensions = useMemo(() => [...extensions, thumbnails], [thumbnails]);
  const draftVersion = Number(DRAFT_FILE.exec(path)?.[1] ?? 0) || undefined;
  const setText = (v: string | null) => {
    setTextState(v);
    writeUnsaved(pid, path, v);
  };

  useEffect(() => {
    setTextState(readUnsaved(pid, path));
    setAdded(false);
    setReading(null);
    setComparing(false);
  }, [pid, path]);

  // A search result opens the text itself, not the formatted page, so the words can be selected.
  const loaded = file.data !== undefined;
  useEffect(() => {
    if (!find || !loaded || shown.current === find.seq) return;
    setReading(false);
    if (!view?.dom.isConnected) return;
    shown.current = find.seq;
    const from = locate(view.state.doc.toString(), find);
    if (from === null) return;
    view.dispatch({ selection: { anchor: from, head: from + find.text.length }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
    view.focus();
  }, [find, loaded, view]);

  const base = file.data ? (file.data.pendingEdit ?? file.data.content) : '';
  const value = text ?? base;
  const dirty = text !== null && text !== base;

  const save = useMutation({
    mutationFn: () => api.saveFile(pid, path, value),
    onSuccess: async () => {
      // Reset only after the refetch, so the editor never flashes the old text.
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['file', pid, path] }),
        qc.invalidateQueries({ queryKey: ['project', pid] }),
        qc.invalidateQueries({ queryKey: ['tree', pid] }),
      ]);
      setText(null);
      setAdded(true);
    },
  });

  const publish = useMutation({
    mutationFn: (included: boolean) => api.setInPublication(pid, path, included),
    onSuccess: (_ok, included) => {
      // Set here, not only refetched: between the two the box showed its old value for a moment.
      qc.setQueryData<CanvasFile>(['file', pid, path], (f) => f && { ...f, inPublication: included });
      // Everything that says what is published or already made follows: the project, the outputs.
      void qc.invalidateQueries();
    },
  });

  /** Put a picture line after the paragraph the cursor is in, as its own paragraph. */
  const place = (id: string, caption: string) => {
    const view = editor.current?.view;
    const line = imageLine(id, caption);
    if (!view) {
      setText(`${value.trimEnd()}\n\n${line}\n`);
    } else {
      const doc = view.state.doc;
      let n = doc.lineAt(view.state.selection.main.head).number;
      while (n < doc.lines && doc.line(n + 1).text.trim()) n++;
      const at = doc.line(n).to;
      view.dispatch({ changes: { from: at, insert: `\n\n${line}${n < doc.lines ? '' : '\n'}` } });
    }
    setPicture(null);
    setReading(false);
  };

  if (file.error) return <div className="p-4"><ErrorNote error={file.error} /></div>;
  if (!file.data) return <div className="p-4 text-sm text-muted">Loading…</div>;
  const mode = file.data.editMode;
  // The click shows at once; the server's answer replaces it.
  const included = publish.isPending ? publish.variables : file.data.inPublication;
  const showFormatted = isMarkdown && (reading ?? mode === 'read-only');

  return (
    <div className="flex h-full flex-col">
      {/* Wraps, so Save / Add as an intent never slides out of sight behind the badges and tools. */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2">
        <FileLabel path={path} />
        {included !== null && (
          <label className="flex items-center gap-1.5 whitespace-nowrap text-xs">
            <input type="checkbox" checked={included} disabled={publish.isPending} onChange={(e) => publish.mutate(e.target.checked)} />
            Included in Publication
          </label>
        )}
        {dirty && <Badge tone="warn">unsaved</Badge>}
        {file.data.pendingEdit !== null && (
          <button type="button" onClick={onOpenMerge} title="This edit is an intent waiting to merge. Open Merge your changes to run it.">
            <Badge tone="accent">pending edit · merge it</Badge>
          </button>
        )}
        {mode === 'read-only' && <Badge>read-only</Badge>}
        <div className="ml-auto flex items-center gap-2">
          {isMarkdown && (
            <div className="flex rounded-md border border-line p-0.5 text-xs" role="group" aria-label="View">
              {(['Read', mode === 'read-only' ? 'Source' : 'Edit'] as const).map((label, i) => {
                const on = (i === 0) === showFormatted;
                return (
                  <button key={label} type="button" aria-pressed={on} onClick={() => setReading(i === 0)} className={`rounded px-2 py-0.5 ${on ? 'bg-sunken font-medium text-ink' : 'text-muted hover:text-ink'}`}>
                    {label}
                  </button>
                );
              })}
            </div>
          )}
          {current && (
            <Button size="sm" title={`See how this differs from ${versionOf(current)}, and take what you want into it`} onClick={() => setComparing(true)}>
              <GitCompare size={14} /> Compare with {versionOf(current)}
            </Button>
          )}
          {/\.(md|txt)$/.test(path) && <ReadAloud pid={pid} text={value} name={path.split('/').pop()} />}
          {DRAFT_FILE.test(path) && <ListenEdit pid={pid} path={path} onOpenMerge={onOpenMerge} />}
          {DRAFT_FILE.test(path) && mode === 'intent' && (
            <Button size="sm" title="Make a picture and place it after the paragraph the cursor is in" onClick={() => setPicture({})}>
              <ImageIcon size={14} /> Add picture
            </Button>
          )}
          {mode !== 'read-only' && dirty && (
            <>
              <Button size="sm" onClick={() => setText(null)}>
                Revert
              </Button>
              <Button size="sm" variant="primary" disabled={save.isPending} onClick={() => save.mutate()}>
                {mode === 'intent' ? 'Add as an intent' : 'Save'}
              </Button>
            </>
          )}
        </div>
      </div>
      {included === false && (
        <h2 role="alert" className="border-b border-warn/40 bg-warn/10 px-4 py-2 text-sm font-semibold text-warn">
          NOT INCLUDED IN PUBLICATION
        </h2>
      )}
      {!showFormatted && <p className="border-b border-line bg-sunken px-4 py-1.5 text-xs text-muted">{MODE_TEXT[mode]}</p>}
      <ErrorNote error={save.error ?? publish.error} />
      {added && mode === 'intent' && (
        <div className="flex items-center gap-3 border-b border-line bg-accent/10 px-4 py-2 text-sm">
          Added as an intent. Nothing changes until you merge it and accept the result.
          <Button size="sm" variant="primary" className="ml-auto" onClick={onOpenMerge}>
            Merge your changes
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto bg-surface">
        {showFormatted ? (
          <div className="prose-read">
            <StoryMarkdown pid={pid} version={file.data.pendingEdit === null && text === null ? draftVersion : undefined}>
              {value}
            </StoryMarkdown>
          </div>
        ) : (
        <CodeMirror
          ref={editor}
          onCreateEditor={setView}
          value={value}
          height="100%"
          extensions={editorExtensions}
          editable={mode !== 'read-only'}
          basicSetup={{ lineNumbers: false, foldGutter: false, highlightActiveLine: false }}
          onChange={(v) => setText(v === base ? null : v)}
          theme={window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'}
        />
        )}
      </div>
      {comparing && current && <BringForward pid={pid} from={versionOf(path)} saved={file.data.content} text={value} to={versionOf(current)} current={current} onClose={() => setComparing(false)} onOpenFile={onOpenFile} />}
      {picture && <PictureDialog pid={pid} id={picture.id} onClose={() => setPicture(null)} onPlace={picture.id ? undefined : place} />}
    </div>
  );
}

/** Where a file sits, in the author's terms: "Draft · chapter-01.md · v0005" rather than its folder path. */
function FileLabel({ path }: { path: string }) {
  const draft = /^output\/v(\d{4,})\/draft\/(.+)$/.exec(path);
  const sauce = /^assistant\/sauce\/(.+)$/.exec(path);
  const [kind, name, version] = draft ? ['Draft', draft[2], draft[1]] : sauce ? ['Sauce', sauce[1], null] : [null, path, null];
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-sm" title={path}>
      {kind && <span className="text-muted">{kind} ·</span>}
      <span className={`truncate ${kind ? 'font-medium' : 'font-mono text-xs text-muted'}`}>{name}</span>
      {version && <Badge>v{version}</Badge>}
    </span>
  );
}
