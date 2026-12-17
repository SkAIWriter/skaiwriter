import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, ExternalLink, Image as ImageIcon, Loader2 } from 'lucide-react';
import {
  convertCoverSize,
  COVER_DPI,
  COVER_UNITS,
  coverGeometry,
  coverLength,
  coverSizeProblem,
  CUSTOM_PAPER,
  PAPER_PRESETS,
  paperThickness,
  type CoverArtChoice,
  type CoverGeometry,
  type CoverRect,
  type CoverSettings,
  type CoverSize,
  type CoverStudio,
  type CoverUnit,
  type CoverVersion,
  type CoverWords,
} from '@skai/shared';
import { api } from '../api/client';
import { Badge, Button, CapWarning, Dialog, ErrorNote, TextField, usd } from './ui';

const POLL_MS = 2000;
const tag = (n: number) => `c${String(n).padStart(4, '0')}`;
const LINK_BUTTON = 'inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 text-xs font-medium text-accent hover:bg-bg';
const INPUT = 'h-9 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent';

/** Publish › Cover: make a wraparound cover, see it with its guides, and make the next one from it (spec §10.5). */
export function CoverDialog({ pid, onClose }: { pid: string; onClose: () => void }) {
  const state = useQuery({
    queryKey: ['covers', pid],
    queryFn: () => api.coverStudio(pid),
    refetchInterval: (q) => (q.state.data?.run?.status === 'running' ? POLL_MS : false),
  });
  const s = state.data;
  return (
    <Dialog title="Cover" onClose={onClose} size="huge">
      {!s ? state.error ? <ErrorNote error={state.error} /> : <Loader2 size={16} className="animate-spin text-accent" /> : <CoverStudioView pid={pid} studio={s} />}
    </Dialog>
  );
}

function CoverStudioView({ pid, studio }: { pid: string; studio: CoverStudio }) {
  const qc = useQueryClient();
  const [shown, setShown] = useState<number | null>(null);
  const [from, setFrom] = useState<number | null>(null);
  const version = studio.versions.find((v) => v.n === (shown ?? studio.current)) ?? studio.versions[0] ?? null;
  const fromVersion = studio.versions.find((v) => v.n === from) ?? null;
  const running = studio.run?.status === 'running';

  const choose = useMutation({
    mutationFn: (n: number) => api.chooseCover(pid, n),
    onSuccess: (next) => qc.setQueryData(['covers', pid], next),
  });

  // A finished run shows its new cover.
  const newest = studio.versions[0]?.n ?? null;
  useEffect(() => {
    setShown(null);
  }, [newest]);

  return (
    <div className="space-y-5 text-sm">
      <p className="text-muted">
        The full wraparound cover: back on the left, the spine, front on the right. An image model paints the art with no words; the designer sets your words over it, and you get a {COVER_DPI} DPI PNG and a PDF at the exact size for your printer.
      </p>

      {running && (
        <p className="flex items-center gap-2 rounded-md bg-sunken px-3 py-2">
          <Loader2 size={14} className="animate-spin text-accent" /> Making the cover. This takes a few minutes; details are in Tasks.
        </p>
      )}
      {studio.run?.status === 'failed' && (
        <p className="rounded-md bg-sunken px-3 py-2 text-danger">
          {studio.run.error}
          {studio.run.hasArt && <span className="block text-ink">The art was painted before it stopped. Choose “Keep the art already painted” below to use it at no cost.</span>}
        </p>
      )}

      {version && (
        <section className="space-y-3">
          <CoverPreview pid={pid} version={version} />
          <VersionFacts pid={pid} version={version} current={studio.current === version.n} onUse={() => choose.mutate(version.n)} onIterate={() => setFrom(version.n)} busy={choose.isPending || running} />
          <ErrorNote error={choose.error} />
          {studio.versions.length > 1 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {studio.versions.map((v) => (
                <button key={v.n} type="button" onClick={() => setShown(v.n)} aria-pressed={v.n === version.n} className={`shrink-0 rounded-md border p-1 text-left text-[11px] ${v.n === version.n ? 'border-accent' : 'border-line opacity-70 hover:opacity-100'}`}>
                  <img src={api.coverUrl(pid, v.n, 'png')} alt={`Cover ${tag(v.n)}`} className="h-16 rounded" />
                  <span className="mt-0.5 flex items-center gap-1">
                    {tag(v.n)} {v.n === studio.current && <Badge tone="accent">in use</Badge>}
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <CoverForm key={`${from ?? 'new'}-${newest ?? 0}`} pid={pid} studio={studio} from={fromVersion} onStartOver={() => setFrom(null)} disabled={running} />
    </div>
  );
}

/** The cover with optional guides: the trim, the spine's folds, the words' safe areas and the barcode box. */
function CoverPreview({ pid, version }: { pid: string; version: CoverVersion }) {
  const [guides, setGuides] = useState(true);
  const g = version.geometry;
  const box = (r: CoverRect, cls: string, key: string) => <rect key={key} x={r.x} y={r.y} width={r.width} height={r.height} className={cls} vectorEffect="non-scaling-stroke" />;
  return (
    <div>
      <div className="relative">
        <img src={api.coverUrl(pid, version.n, 'png')} alt={`Cover ${tag(version.n)}`} className="w-full rounded-md border border-line" />
        {guides && (
          <svg viewBox={`0 0 ${g.fullWidth} ${g.fullHeight}`} preserveAspectRatio="none" className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
            {box(g.trim, 'fill-none stroke-danger [stroke-dasharray:6_4] [stroke-width:1.5]', 'trim')}
            <line x1={g.trim.x + (g.trim.width - g.spine) / 2} x2={g.trim.x + (g.trim.width - g.spine) / 2} y1={0} y2={g.fullHeight} className="stroke-danger [stroke-width:1.5]" vectorEffect="non-scaling-stroke" />
            <line x1={g.trim.x + (g.trim.width + g.spine) / 2} x2={g.trim.x + (g.trim.width + g.spine) / 2} y1={0} y2={g.fullHeight} className="stroke-danger [stroke-width:1.5]" vectorEffect="non-scaling-stroke" />
            {(['back', 'spine', 'front'] as const).map((k) => box(g.panels[k], 'fill-none stroke-accent [stroke-dasharray:3_3] [stroke-width:1]', k))}
            {g.barcode && box(g.barcode, 'fill-accent/20 stroke-accent [stroke-width:1]', 'barcode')}
          </svg>
        )}
      </div>
      <label className="mt-1.5 flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={guides} onChange={(e) => setGuides(e.target.checked)} />
        Show guides: <span className="text-danger">trim and spine folds</span>, <span className="text-accent">where words may go</span>{g.barcode ? ', the barcode box' : ''}
      </label>
    </div>
  );
}

function VersionFacts({ pid, version, current, onUse, onIterate, busy }: { pid: string; version: CoverVersion; current: boolean; onUse: () => void; onIterate: () => void; busy: boolean }) {
  const g = version.geometry;
  const last = version.rounds.at(-1);
  const forAuthor = version.rounds.flatMap((r) => r.forAuthor);
  return (
    <div className="rounded-md bg-sunken p-3">
      <h3 className="flex flex-wrap items-center gap-2 font-semibold">
        Cover {tag(version.n)}
        {current && <Badge tone="accent">In use</Badge>}
        {last?.matches && <Badge tone="ok">The designer is happy with the type</Badge>}
      </h3>
      <p className="mt-0.5 text-xs text-muted">
        {coverLength(g.unit, g.fullWidth)} × {coverLength(g.unit, g.fullHeight)} with a {coverLength(g.unit, g.spine)} spine · {g.px.width} × {g.px.height} px · art at {version.artDpi} DPI · {version.rounds.length} round{version.rounds.length === 1 ? '' : 's'} of type
        {version.from ? ` · made from ${tag(version.from)}` : ''}
      </p>
      {version.note && <p className="mt-1 text-xs">Your note: {version.note}</p>}
      {version.artDpi < COVER_DPI && (
        <p className="mt-1 text-xs text-warn">
          The art is {version.artDpi} DPI at this size; printers ask for {COVER_DPI}. It may print soft. Nano Banana Pro paints covers at 4K, which is enough for most sizes.
        </p>
      )}
      {forAuthor.length > 0 && (
        <div className="mt-2 text-xs">
          <span className="font-medium">For you to decide:</span>
          <ul className="ml-4 list-disc">
            {forAuthor.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ul>
        </div>
      )}
      {last && !last.matches && <p className="mt-1 text-xs text-warn">Still not right after {version.rounds.length} rounds: {last.problems.join(' ')}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <a className={LINK_BUTTON} href={api.coverUrl(pid, version.n, 'png')} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={13} /> Full size
        </a>
        <a className={LINK_BUTTON} href={api.coverUrl(pid, version.n, 'png', true)} download>
          <Download size={13} /> PNG
        </a>
        <a className={LINK_BUTTON} href={api.coverUrl(pid, version.n, 'pdf', true)} download>
          <Download size={13} /> PDF for the printer
        </a>
        <a className={LINK_BUTTON} href={api.coverUrl(pid, version.n, 'art', true)} download>
          <Download size={13} /> The art alone
        </a>
        {!current && (
          <Button size="sm" disabled={busy} onClick={onUse}>
            Use this cover
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={busy} onClick={onIterate}>
          Make another from this one
        </Button>
      </div>
    </div>
  );
}

/** Numbers are typed as text, so a half-typed "0." stays on screen. */
function NumberField({ label, value, onChange, hint, step }: { label: string; value: string; onChange: (v: string) => void; hint?: string; step?: string }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <input type="number" inputMode="decimal" min="0" step={step ?? 'any'} value={value} onChange={(e) => onChange(e.target.value)} className={INPUT} />
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

type SizeText = Record<'trimWidth' | 'trimHeight' | 'pageCount' | 'paperPerPage' | 'bleed' | 'spine' | 'safeMargin', string>;
const asText = (s: CoverSize): SizeText => ({
  trimWidth: String(s.trimWidth),
  trimHeight: String(s.trimHeight),
  pageCount: String(s.pageCount),
  paperPerPage: String(s.paperPerPage),
  bleed: String(s.bleed),
  spine: s.spine === null ? '' : String(s.spine),
  safeMargin: String(s.safeMargin),
});

function CoverForm({ pid, studio, from, onStartOver, disabled }: { pid: string; studio: CoverStudio; from: CoverVersion | null; onStartOver: () => void; disabled: boolean }) {
  const qc = useQueryClient();
  const start: CoverSettings = from ? { ...studio.settings, size: from.size, words: from.words, design: from.design } : studio.settings;
  const [unit, setUnit] = useState<CoverUnit>(start.size.unit);
  const [paper, setPaper] = useState(start.size.paper);
  const [text, setText] = useState<SizeText>(asText(start.size));
  const [ownSpine, setOwnSpine] = useState(start.size.spine !== null);
  const [barcode, setBarcode] = useState(start.size.barcode);
  const [words, setWords] = useState<CoverWords>(start.words.title || !studio.workingTitle ? start.words : { ...start.words, title: studio.workingTitle, spine: studio.workingTitle });
  const [design, setDesign] = useState(start.design);
  const [model, setModel] = useState(start.model ?? studio.defaultModel ?? '');
  const [references, setReferences] = useState(start.references);
  const [useStyle, setUseStyle] = useState(start.useStyle);
  const canKeep = Boolean(from) || Boolean(studio.run?.status === 'failed' && studio.run.hasArt);
  const [art, setArt] = useState<CoverArtChoice>(canKeep ? 'keep' : 'new');
  const [note, setNote] = useState('');

  const size: CoverSize = {
    unit,
    paper,
    trimWidth: Number(text.trimWidth),
    trimHeight: Number(text.trimHeight),
    pageCount: Math.round(Number(text.pageCount)),
    paperPerPage: Number(text.paperPerPage),
    bleed: Number(text.bleed),
    spine: ownSpine && text.spine ? Number(text.spine) : null,
    safeMargin: Number(text.safeMargin),
    barcode,
  };
  const problem = coverSizeProblem(size);
  const g: CoverGeometry | null = useMemo(() => (problem ? null : coverGeometry(size)), [JSON.stringify(size), problem]);

  const switchUnit = (next: CoverUnit) => {
    if (next === unit || problem) return setUnit(next);
    setText(asText(convertCoverSize(size, next)));
    setUnit(next);
  };
  const pickPaper = (id: string) => {
    setPaper(id);
    const t = paperThickness(id, unit);
    if (t !== null) setText({ ...text, paperPerPage: String(t) });
  };
  const set = (k: keyof SizeText) => (v: string) => {
    setText({ ...text, [k]: v });
    if (k === 'paperPerPage') setPaper(CUSTOM_PAPER);
  };

  const chosenModel = studio.models.find((m) => m.id === model) ?? studio.models[0];
  const estimate = art === 'keep' ? studio.estimates.keep : chosenModel ? studio.estimates.new[chosenModel.id] : undefined;
  const pictures = studio.pictures.filter((p) => p.chosen !== null);
  const maxRefs = Math.max(0, (chosenModel?.maxReferences ?? 0) - (from && art === 'new' && note.trim() ? 1 : 0));

  const make = useMutation({
    mutationFn: () => api.makeCover(pid, { size, words, design, model: chosenModel?.id ?? null, references, useStyle, art, from: from?.n ?? null, note }),
    onSuccess: async (next) => {
      qc.setQueryData(['covers', pid], next);
      await qc.invalidateQueries({ queryKey: ['jobs', pid] });
    },
  });
  const ready = !problem && (art === 'keep' || (chosenModel && (design.trim() || note.trim())));

  return (
    <section className="space-y-4 rounded-md border border-line p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{from ? `Make another cover from ${tag(from.n)}` : studio.versions.length ? 'Make a new cover' : 'Make the cover'}</h3>
        {from && (
          <Button size="sm" variant="ghost" onClick={onStartOver}>
            Start from scratch instead
          </Button>
        )}
      </div>

      {canKeep && (
        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium text-muted">The art</legend>
          <label className="flex items-center gap-2">
            <input type="radio" checked={art === 'keep'} onChange={() => setArt('keep')} />
            {from ? `Keep the art of ${tag(from.n)}: change only the words, the type or the size (no picture to pay for)` : 'Keep the art already painted (no picture to pay for)'}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" checked={art === 'new'} onChange={() => setArt('new')} />
            {from ? `Paint the art again${note.trim() ? `, changing ${tag(from.n)}'s art as the note asks` : ''}` : 'Paint new art'}
          </label>
        </fieldset>
      )}
      {from && (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">What to change (goes to the designer{art === 'new' ? ' and the image model' : ''})</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} placeholder="A bigger title, and a darker sky behind it" className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
        </label>
      )}

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Size</h4>
          <div className="flex rounded-md border border-line p-0.5 text-xs" role="group" aria-label="Unit">
            {COVER_UNITS.map((u) => (
              <button key={u} type="button" aria-pressed={unit === u} onClick={() => switchUnit(u)} className={`rounded px-2 py-1 ${unit === u ? 'bg-sunken font-medium text-ink' : 'text-muted hover:text-ink'}`}>
                {u === 'in' ? 'inches' : 'millimetres'}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <NumberField label={`Trim width (${unit})`} value={text.trimWidth} onChange={set('trimWidth')} hint="One cover, not the spread" />
          <NumberField label={`Trim height (${unit})`} value={text.trimHeight} onChange={set('trimHeight')} />
          <NumberField label="Page count" value={text.pageCount} onChange={set('pageCount')} step="1" />
          <NumberField label={`Bleed (${unit})`} value={text.bleed} onChange={set('bleed')} hint="On every outer edge" />
        </div>
        {studio.pageCounts.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            Page count from a PDF build:
            {studio.pageCounts.map((c) => (
              <Button key={c.label} size="sm" variant="ghost" onClick={() => set('pageCount')(String(c.pages))}>
                {c.pages} ({c.label})
              </Button>
            ))}
          </div>
        )}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[2fr_1fr]">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">Paper</span>
            <select value={paper} onChange={(e) => pickPaper(e.target.value)} className={INPUT}>
              {PAPER_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
              <option value={CUSTOM_PAPER}>Another paper: type its thickness</option>
            </select>
          </label>
          <NumberField label={`Thickness per page (${unit})`} value={text.paperPerPage} onChange={set('paperPerPage')} hint="Pages per inch (PPI)? Use 1 ÷ PPI" />
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={ownSpine} onChange={(e) => setOwnSpine(e.target.checked)} />
              My printer gives a different spine width
            </label>
            {ownSpine && <NumberField label={`Spine width (${unit})`} value={text.spine} onChange={set('spine')} />}
          </div>
          <div className="space-y-2">
            <NumberField label={`Safe margin (${unit})`} value={text.safeMargin} onChange={set('safeMargin')} hint="Words stay this far inside the trim" />
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={barcode} onChange={(e) => setBarcode(e.target.checked)} />
              Keep the barcode box clear on the back (bottom right, 2 × 1.2 in)
            </label>
          </div>
        </div>
        {problem ? (
          <p className="text-warn">{problem}</p>
        ) : (
          g && (
            <p className="rounded-md bg-sunken px-3 py-2">
              Spine {coverLength(unit, g.spine)}
              {size.spine !== null ? ` (the pages give ${coverLength(unit, g.spineFromPages)})` : ''} · full cover{' '}
              <strong>
                {coverLength(unit, g.fullWidth)} × {coverLength(unit, g.fullHeight)}
              </strong>{' '}
              · {g.px.width} × {g.px.height} px at {COVER_DPI} DPI{g.spineText ? '' : ' · the spine is too thin for words'}
            </p>
          )
        )}
      </div>

      <div className="space-y-3">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Words</h4>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <TextField label="Title" value={words.title} onChange={(v) => setWords({ ...words, title: v })} />
          <TextField label="Subtitle" value={words.subtitle} onChange={(v) => setWords({ ...words, subtitle: v })} />
          <TextField label="Author" value={words.author} onChange={(v) => setWords({ ...words, author: v })} />
          <TextField label="Spine" value={words.spine} onChange={(v) => setWords({ ...words, spine: v })} hint={g && !g.spineText ? 'Left off: the spine is too thin' : 'Usually the title and the author'} />
        </div>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-muted">Back cover (a blank line starts a new paragraph)</span>
          <textarea value={words.back} onChange={(e) => setWords({ ...words, back: e.target.value })} rows={4} className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
        </label>
      </div>

      {art === 'new' && (
        <div className="space-y-3">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-muted">Design</h4>
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-muted">The picture, the mood, where things go (the image model paints it with no words)</span>
            <textarea value={design} onChange={(e) => setDesign(e.target.value)} rows={4} placeholder="A girl at the edge of a misty pond at dawn on the front; the pond's far shore wraps round to the back. Muted greens, soft light." className="w-full rounded-md border border-line bg-bg px-3 py-2 text-sm outline-none focus:border-accent" />
          </label>
          <div className="flex flex-wrap items-end gap-4">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-muted">Image model</span>
              <select value={chosenModel?.id ?? ''} onChange={(e) => setModel(e.target.value)} className="h-9 rounded-md border border-line bg-bg px-2 text-sm">
                {studio.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} {m.estimateUsd !== null ? `(about ${usd(m.estimateUsd)})` : '(unpriced)'}
                  </option>
                ))}
              </select>
              {chosenModel && <span className="mt-1 block text-xs text-muted">{chosenModel.note}</span>}
            </label>
            {studio.hasStyle && (
              <label className="flex items-center gap-2 pb-2 text-xs">
                <input type="checkbox" checked={useStyle} onChange={(e) => setUseStyle(e.target.checked)} />
                Use the book’s art style
              </label>
            )}
          </div>
          {pictures.length > 0 && maxRefs > 0 && (
            <div>
              <span className="mb-1 block text-xs font-medium text-muted">Pictures from the book to match (sent as references)</span>
              <div className="flex flex-wrap gap-2">
                {pictures.map((o) => {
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
          {!studio.models.length && <p className="text-warn">Painting cover art needs a Gemini or OpenAI key, set with the key icon (top right).</p>}
        </div>
      )}

      <CapWarning show={estimate?.exceedsCap} />
      <ErrorNote error={make.error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={!ready || disabled || make.isPending || estimate?.exceedsCap} onClick={() => make.mutate()}>
          {make.isPending ? <Loader2 size={14} className="animate-spin" /> : <ImageIcon size={14} />}
          Make the cover {estimate && `(about ${usd(estimate.likelyUsd ?? estimate.usd)}, at most ${usd(estimate.usd)})`}
        </Button>
        {disabled && <span className="text-xs text-muted">A cover is being made.</span>}
      </div>
    </section>
  );
}
