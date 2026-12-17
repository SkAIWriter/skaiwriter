import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Markdown from 'react-markdown';
import { Decoration, EditorView, StateField, WidgetType, type EditorState, type Extension, type Range } from '@uiw/react-codemirror';
import { ExternalLink, ImageIcon, Loader2 } from 'lucide-react';
import { IMAGE_SHAPES, imagesIn, type ImageRecord, type ImageShape } from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, CapWarning, Dialog, ErrorNote, TextField, usd } from './ui';

/** A picture's Markdown source: images/<id> (spec §10.2). */
const PICTURE_SRC = /^images\/([a-z0-9][a-z0-9-]*)$/;

const SHAPE_LABEL: Record<ImageShape, string> = { portrait: 'Portrait', square: 'Square', landscape: 'Landscape' };

/**
 * Which attempt each picture shows now, so a picture's URL changes when the author chooses
 * another; undefined until known. A placed id with no entry is planned and not made yet.
 */
function useChosen(pid: string): Map<string, number | null> | undefined {
  const studio = useQuery({ queryKey: ['images', pid], queryFn: () => api.imageStudio(pid) });
  return useMemo(() => (studio.data ? new Map(studio.data.images.filter((i) => i.attempts > 0).map((i) => [i.id, i.chosen])) : undefined), [studio.data]);
}

/** A picture a merge planned: shown by its caption until it is made, when the proposal is accepted. */
function PlannedPicture({ caption }: { caption: string }) {
  return (
    <span className="mx-auto my-4 flex max-w-sm flex-col items-center gap-1 rounded-md border border-dashed border-line bg-surface px-4 py-6 text-center text-sm text-muted">
      <ImageIcon size={20} />
      <span>{caption}</span>
      <span className="text-xs">Planned picture: made when you accept the proposal</span>
    </span>
  );
}

/**
 * Markdown of the story, with its pictures shown in place. A click opens the picture.
 * `version` shows a committed version's own pictures; without it, pictures as they stand now.
 */
export function StoryMarkdown({ pid, version, children }: { pid: string; version?: number; children: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const chosen = useChosen(pid);
  return (
    <>
      <Markdown
        components={{
          img: ({ src, alt }) => {
            const id = PICTURE_SRC.exec(src ?? '')?.[1];
            if (!id) return <img src={src} alt={alt ?? ''} />;
            if (chosen && !chosen.has(id) && !version) return <PlannedPicture caption={alt ?? ''} />;
            return (
              <button type="button" className="mx-auto my-4 block" title="Open the picture" onClick={() => setOpen(id)}>
                <img src={api.pictureUrl(pid, id, version, chosen?.get(id) ?? undefined)} alt={alt ?? ''} className="max-h-[28rem] rounded-md border border-line" />
              </button>
            );
          },
        }}
      >
        {children}
      </Markdown>
      {open && <PictureDialog pid={pid} id={open} version={version} onClose={() => setOpen(null)} />}
    </>
  );
}

class PictureWidget extends WidgetType {
  constructor(
    readonly id: string,
    readonly url: string,
    readonly onOpen: (id: string) => void,
  ) {
    super();
  }

  override eq(other: PictureWidget): boolean {
    return other.id === this.id && other.url === this.url;
  }

  toDOM(): HTMLElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'my-1 block rounded-md border border-line';
    button.title = 'Open the picture';
    const img = document.createElement('img');
    img.src = this.url;
    img.alt = '';
    img.className = 'max-h-40 rounded-md';
    button.append(img);
    button.addEventListener('mousedown', (e) => e.preventDefault());
    button.addEventListener('click', () => this.onOpen(this.id));
    return button;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

/** In the Edit view, a thumbnail under each picture line (none while it is only planned); a click opens the picture. */
export function pictureThumbnails(urlFor: (id: string) => string | null, onOpen: (id: string) => void): Extension {
  const build = (state: EditorState) => {
    const ranges: Range<Decoration>[] = [];
    for (let n = 1; n <= state.doc.lines; n++) {
      const line = state.doc.line(n);
      const [placed] = imagesIn(line.text);
      const url = placed && urlFor(placed.id);
      if (placed && url) ranges.push(Decoration.widget({ widget: new PictureWidget(placed.id, url, onOpen), block: true, side: 1 }).range(line.to));
    }
    return Decoration.set(ranges);
  };
  return StateField.define({
    create: build,
    update: (value, tr) => (tr.docChanged ? build(tr.state) : value),
    provide: (f) => EditorView.decorations.from(f),
  });
}

/** Thumbnails in the Edit view for this project, opening pictures through `onOpen`. */
export function usePictureThumbnails(pid: string, onOpen: (id: string) => void): Extension {
  const chosen = useChosen(pid);
  return useMemo(() => pictureThumbnails((id) => (chosen && !chosen.has(id) ? null : api.pictureUrl(pid, id, undefined, chosen?.get(id) ?? undefined)), onOpen), [pid, chosen, onOpen]);
}

/**
 * Look at a picture, and work on it: the prompt, the model, the shape, earlier pictures to
 * keep it consistent with, every attempt so far, and which one to use. With no `id` it
 * makes a new picture; `onPlace` then puts it in the text.
 */
export function PictureDialog({
  pid,
  id: initialId,
  version,
  onClose,
  onPlace,
}: {
  pid: string;
  id?: string;
  version?: number;
  onClose: () => void;
  onPlace?: (id: string, caption: string) => void;
}) {
  const qc = useQueryClient();
  const [id, setId] = useState<string | undefined>(initialId);
  const [working, setWorking] = useState(!initialId);
  const studio = useQuery({ queryKey: ['images', pid], queryFn: () => api.imageStudio(pid) });
  const record = useQuery({ queryKey: ['image', pid, id], queryFn: () => api.image(pid, id ?? ''), enabled: Boolean(id) });
  const r = record.data;
  const last = r?.attempts.at(-1);

  const [caption, setCaption] = useState('');
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState('');
  const [shape, setShape] = useState<ImageShape>('portrait');
  const [references, setReferences] = useState<string[]>([]);
  const [style, setStyle] = useState<string | null>(null);
  /** The attempt the author picked, applied when they save. */
  const [picked, setPicked] = useState<number | null>(null);

  // Start from the last attempt, so trying again is one small change to the prompt. Keyed on
  // the attempt, not the record object, so a background refetch never wipes what is typed.
  const lastKey = last ? `${r?.id}#${last.n}` : '';
  useEffect(() => {
    if (!last) return;
    setPrompt(last.prompt);
    setShape(last.shape);
    setReferences(last.references);
    setModel(last.model);
  }, [lastKey]);

  const s = studio.data;
  const chosenModel = s?.models.find((m) => m.id === (model || s.defaultModel)) ?? s?.models[0];
  const estimate = chosenModel?.estimateUsd ?? null;
  const overCap = s ? s.spentUsd + (estimate ?? 0) > s.capUsd : false;
  const styleText = style ?? s?.style ?? '';

  const refresh = async (rec: ImageRecord) => {
    qc.setQueryData(['image', pid, rec.id], rec);
    await qc.invalidateQueries({ queryKey: ['images', pid] });
    await qc.invalidateQueries({ queryKey: ['project', pid] });
  };

  const saveStyle = useMutation({
    mutationFn: () => api.saveImageStyle(pid, styleText),
    onSuccess: async () => {
      setStyle(null);
      await qc.invalidateQueries({ queryKey: ['images', pid] });
    },
  });

  const generate = useMutation({
    mutationFn: async () => {
      if (style !== null && style !== s?.style) await saveStyle.mutateAsync();
      return api.generateImage(pid, { id, caption: id ? undefined : caption, prompt, model: chosenModel?.id ?? '', shape, references });
    },
    onSuccess: async (rec) => {
      setId(rec.id);
      await refresh(rec);
    },
  });

  const choose = useMutation({
    mutationFn: (n: number) => api.chooseImage(pid, id ?? '', n),
    onSuccess: async (choice) => {
      setPicked(null);
      await refresh(choice.record);
      await qc.invalidateQueries({ queryKey: ['changeset', pid] });
      await qc.invalidateQueries({ queryKey: ['tree', pid] });
    },
  });

  // What closing would lose: a different attempt picked, or the art style edited.
  const pickChanged = picked !== null && picked !== r?.chosen;
  const styleChanged = style !== null && style !== s?.style;
  const changed = pickChanged || styleChanged;
  const inUse = picked ?? r?.chosen ?? null;
  const save = useMutation({
    mutationFn: async () => {
      if (styleChanged) await saveStyle.mutateAsync();
      if (pickChanged && picked !== null) await choose.mutateAsync(picked);
    },
  });
  const cancelChanges = () => {
    setPicked(null);
    setStyle(null);
  };

  const title = r ? `Picture: ${r.caption}` : 'New picture';

  if (!working && id) {
    return (
      <Dialog title={title} wide onClose={onClose} footer={
        <>
          <Button onClick={() => setWorking(true)}>Work on this picture</Button>
          <Button variant="primary" onClick={onClose}>Close</Button>
        </>
      }>
        <img src={api.pictureUrl(pid, id, version, r?.chosen ?? undefined)} alt={r?.caption ?? ''} className="mx-auto max-h-[70vh] rounded-md" />
        {r && <p className="mt-3 text-center text-sm text-muted">{r.caption}{version ? ` · as in v${version}` : ''}</p>}
      </Dialog>
    );
  }

  const others = (s?.images ?? []).filter((i) => i.chosen !== null);
  const maxRefs = chosenModel?.maxReferences ?? 0;

  return (
    <Dialog
      title={title}
      wide
      onClose={onClose}
      footer={
        <>
          {changed ? (
            <>
              <Button disabled={save.isPending} onClick={cancelChanges}>
                Cancel changes
              </Button>
              {!onPlace && (
                <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: onClose })}>
                  Save and close
                </Button>
              )}
            </>
          ) : (
            <Button onClick={onClose}>{onPlace ? 'Cancel' : 'Close'}</Button>
          )}
          {onPlace && r && inUse !== null && (
            <Button variant="primary" disabled={save.isPending} onClick={() => save.mutate(undefined, { onSuccess: () => onPlace(r.id, r.caption) })}>
              {changed ? 'Save and place in the text' : 'Place in the text'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4 text-sm">
        {r && r.attempts.length > 0 && (
          <div>
            <h3 className="mb-2 text-xs font-medium text-muted">Attempts</h3>
            <div className="grid grid-cols-3 gap-3">
              {[...r.attempts].reverse().map((a) => (
                <figure key={a.n} className={`flex flex-col rounded-md border p-1.5 ${a.n === inUse ? 'border-accent' : 'border-line'}`}>
                  <img src={api.attemptUrl(pid, r.id, a.n)} alt={`Attempt ${a.n}`} className="aspect-square w-full rounded object-contain" />
                  <figcaption className="mt-1.5 flex flex-col gap-1 text-xs">
                    <span className="flex items-center gap-1 text-muted">
                      #{a.n}
                      {a.n === inUse && <Badge tone="accent">{a.n === r.chosen ? 'in use' : 'will be used'}</Badge>}
                    </span>
                    <a
                      href={api.attemptUrl(pid, r.id, a.n)}
                      target="_blank"
                      rel="noopener"
                      className="inline-flex h-7 items-center justify-center gap-1 rounded-md border border-line bg-surface px-2 font-medium text-ink hover:bg-bg"
                    >
                      <ExternalLink size={12} /> Open full size
                    </a>
                    <Button size="sm" variant={a.n === inUse ? 'secondary' : 'primary'} disabled={a.n === inUse} onClick={() => setPicked(a.n)}>
                      {a.n === inUse ? 'Using this one' : 'Use this one'}
                    </Button>
                  </figcaption>
                  <p className="mt-0.5 line-clamp-2 text-[11px] text-muted" title={`${a.prompt}\n\n${a.model}${a.note ? `\n\n${a.note}` : ''}`}>
                    {a.prompt}
                  </p>
                </figure>
              ))}
            </div>
          </div>
        )}
        {changed && <p className="rounded-md bg-accent/10 px-3 py-2 text-xs">Not saved yet: {[pickChanged && `using attempt #${picked}`, styleChanged && 'the art style'].filter(Boolean).join(' and ')}. A picture already in the draft goes in the change-set, and merging it calls no model.</p>}
        <ErrorNote error={choose.error ?? save.error} />

        {!id && onPlace && others.length > 0 && (
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Place a picture you made before</span>
            <select value="" onChange={(e) => e.target.value && setId(e.target.value)} className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm">
              <option value="">Choose one, or make a new picture below</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.caption}
                </option>
              ))}
            </select>
          </label>
        )}

        {!id && <TextField label="Caption" value={caption} onChange={setCaption} placeholder="Mia at the pond" hint="Short. It describes the picture to the writers and to screen readers." autoFocus />}

        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">What the picture shows</span>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            placeholder="Mia kneels at the edge of the pond at dusk, reaching toward a small green frog on a lily pad."
            className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">Art style for the whole book (added to every prompt)</span>
          <textarea
            value={styleText}
            onChange={(e) => setStyle(e.target.value)}
            rows={2}
            placeholder="Soft watercolor, warm palette, gentle ink outlines"
            className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent"
          />
        </label>

        <div className="flex flex-wrap gap-4">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Model</span>
            <select value={chosenModel?.id ?? ''} onChange={(e) => setModel(e.target.value)} className="h-9 rounded-md border border-line bg-bg px-2 text-sm">
              {(s?.models ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} {m.estimateUsd !== null ? `(about ${usd(m.estimateUsd)})` : '(unpriced)'}
                </option>
              ))}
            </select>
            {chosenModel && <span className="mt-1 block text-xs text-muted">{chosenModel.note}</span>}
          </label>
          <div>
            <span className="mb-1 block text-xs font-medium text-muted">Shape</span>
            <div className="flex rounded-md border border-line p-0.5 text-xs" role="group" aria-label="Shape">
              {IMAGE_SHAPES.map((sh) => (
                <button key={sh} type="button" aria-pressed={shape === sh} onClick={() => setShape(sh)} className={`rounded px-2 py-1 ${shape === sh ? 'bg-sunken font-medium text-ink' : 'text-muted hover:text-ink'}`}>
                  {SHAPE_LABEL[sh]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {others.length > 0 && maxRefs > 0 && (
          <div>
            <span className="mb-1 block text-xs font-medium text-muted">Keep it consistent with (sent as references, up to {maxRefs})</span>
            <div className="flex flex-wrap gap-2">
              {others.map((o) => {
                const on = references.includes(o.id);
                return (
                  <button
                    key={o.id}
                    type="button"
                    aria-pressed={on}
                    title={o.caption}
                    disabled={!on && references.length >= maxRefs}
                    onClick={() => setReferences(on ? references.filter((x) => x !== o.id) : [...references, o.id])}
                    className={`w-20 rounded-md border p-1 text-left text-[11px] ${on ? 'border-accent bg-accent/10' : 'border-line opacity-70 hover:opacity-100'}`}
                  >
                    <img src={api.pictureUrl(pid, o.id, undefined, o.chosen ?? undefined)} alt="" className="aspect-square w-full rounded object-cover" />
                    <span className="line-clamp-1">{o.caption}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {s && !s.models.length && <p className="text-sm text-warn">Pictures need a Gemini or OpenAI key, set with the key icon (top right).</p>}
        <CapWarning show={overCap} />
        <ErrorNote error={generate.error ?? saveStyle.error} />
        <div className="flex items-center gap-3">
          <Button variant="primary" disabled={!chosenModel || !prompt.trim() || (!id && !caption.trim()) || overCap || generate.isPending} onClick={() => generate.mutate()}>
            {generate.isPending ? <Loader2 size={14} className="animate-spin" /> : <ImageIcon size={14} />}
            {r?.attempts.length ? 'Draw it again' : 'Make the picture'} {estimate !== null && `(about ${usd(estimate)})`}
          </Button>
          {generate.isPending && <span className="text-xs text-muted">Making the picture. This can take up to a minute.</span>}
        </div>
      </div>
    </Dialog>
  );
}
