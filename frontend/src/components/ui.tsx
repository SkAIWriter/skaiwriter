import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Info, X } from 'lucide-react';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-on-accent hover:bg-accent/90 border-transparent',
  secondary: 'bg-surface text-ink border-line hover:bg-sunken',
  ghost: 'bg-transparent text-muted border-transparent hover:bg-sunken hover:text-ink',
  danger: 'bg-surface text-danger border-line hover:bg-danger/10',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md' }) {
  const sizing = size === 'sm' ? 'h-7 px-2.5 text-xs gap-1' : 'h-9 px-3.5 text-sm gap-1.5';
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center rounded-md border font-medium transition-colors disabled:opacity-50 disabled:pointer-events-none ${sizing} ${VARIANTS[variant]} ${className}`}
      {...rest}
    />
  );
}

export function Dialog({
  title,
  onClose,
  children,
  footer,
  wide = false,
  size,
  modal = true,
  keepOnOutsideClick = false,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  /** "huge" is for reading a long text, such as a chapter. */
  size?: 'huge';
  /** A non-modal panel floats in the corner and leaves the page usable, e.g. a player to read along with. */
  modal?: boolean;
  /** For a dialog the user leaves and comes back to (signing in on another site): the click that brings the tab back must not close it. */
  keepOnOutsideClick?: boolean;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const panel = (
    <div
      role="dialog"
      aria-label={title}
      className={`flex max-h-[90vh] w-full flex-col rounded-lg border border-line bg-surface shadow-xl ${size === 'huge' ? 'max-w-5xl' : wide ? 'max-w-2xl' : 'max-w-md'}`}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between border-b border-line px-5 py-3">
        <h2 className="text-base font-semibold">{title}</h2>
        <Button variant="ghost" size="sm" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </Button>
      </div>
      <div className="overflow-y-auto px-5 py-4">{children}</div>
      {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
    </div>
  );
  if (!modal) return <div className="fixed bottom-4 left-[16rem] z-50 flex w-[28rem] max-w-[calc(100vw-17rem)]">{panel}</div>;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/30 p-4" onMouseDown={keepOnOutsideClick ? undefined : onClose}>
      {panel}
    </div>
  );
}

/**
 * An ⓘ that explains the thing beside it. The text shows at once on hover or keyboard focus
 * (the browser's own title tooltip showed only a "?" cursor, and the text late or not at all).
 */
/** The tip's width and its gap from the window edge, in px. */
const TIP_WIDTH = 288;
const TIP_MARGIN = 8;

/**
 * An info icon whose text shows on hover or focus. The tip is drawn on the page body at a fixed
 * position, kept inside the window: drawn inside its panel, it was clipped by the panel or hidden
 * under the file tree (the merge page's pause reason, 2026-12-14).
 */
export function InfoTip({ text }: { text: string }) {
  const icon = useRef<HTMLSpanElement>(null);
  const [at, setAt] = useState<{ left: number; top: number; width: number } | null>(null);
  const show = () => {
    const r = icon.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(TIP_WIDTH, window.innerWidth - 2 * TIP_MARGIN);
    // Centred under the icon, then moved in from whichever window edge it would cross.
    const left = Math.max(TIP_MARGIN, Math.min(r.left + r.width / 2 - width / 2, window.innerWidth - width - TIP_MARGIN));
    setAt({ left, top: r.bottom + 6, width });
  };
  const hide = () => setAt(null);
  return (
    <span className="relative inline-flex align-middle" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      <span ref={icon} tabIndex={0} aria-label={text} role="img" className="inline-flex cursor-help rounded-full text-muted outline-none hover:text-ink focus-visible:text-ink">
        <Info size={14} />
      </span>
      {at &&
        createPortal(
          <span
            role="tooltip"
            style={{ left: at.left, top: at.top, width: at.width }}
            className="pointer-events-none fixed z-[100] whitespace-normal rounded-md border border-line bg-surface px-3 py-2 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-ink shadow-lg"
          >
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
}

/** Asks before anything the author would lose: say what goes, and whether it can come back. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busy = false,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-2 text-sm">{children}</div>
    </Dialog>
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  type = 'text',
  hint,
  hintTone = 'muted',
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  hint?: string;
  hintTone?: 'muted' | 'warn';
  autoFocus?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      <input
        type={type}
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full rounded-md border border-line bg-bg px-3 text-sm outline-none focus:border-accent"
      />
      {hint && <span className={`mt-1 block text-xs ${hintTone === 'warn' ? 'text-warn' : 'text-muted'}`}>{hint}</span>}
    </label>
  );
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  const message = error instanceof Error ? error.message : String(error);
  return <div className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{message}</div>;
}

export function Badge({ children, tone = 'muted' }: { children: ReactNode; tone?: 'muted' | 'accent' | 'warn' | 'danger' | 'ok' }) {
  const tones = {
    muted: 'bg-sunken text-muted',
    accent: 'bg-accent/15 text-accent',
    warn: 'bg-warn/15 text-warn',
    danger: 'bg-danger/15 text-danger',
    ok: 'bg-ok/15 text-ok',
  };
  return <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] font-medium ${tones[tone]}`}>{children}</span>;
}

export function usd(n: number): string {
  return n < 0.01 && n > 0 ? '<$0.01' : `$${n.toFixed(2)}`;
}

/** Shown wherever a paid action would pass the project's spend cap; the action's button is disabled too. */
export function CapWarning({ show }: { show: boolean | undefined }) {
  if (!show) return null;
  return <p className="mt-2 text-sm text-danger">This would pass the project's spend cap. Raise the cap in the project settings to run it.</p>;
}

export interface MenuItem {
  label: string;
  description?: string;
  icon?: ReactNode;
  onSelect: () => void;
  /** When set, the item is shown greyed out with this reason instead of its description. */
  disabledReason?: string | null;
}

/**
 * A button that opens a list of actions. Unavailable actions stay visible and say why,
 * so the author learns what each needs instead of meeting a dead button.
 */
export function Menu({ label, icon, items, align = 'right', title }: { label?: string; icon?: ReactNode; items: (MenuItem | 'divider')[]; align?: 'left' | 'right'; title?: string }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="relative" ref={box}>
      <Button size="sm" variant={open ? 'secondary' : 'ghost'} aria-haspopup="menu" aria-expanded={open} title={title} aria-label={label ? undefined : title} onClick={() => setOpen((o) => !o)}>
        {icon}
        {label}
        {label && <ChevronDown size={13} className="opacity-60" />}
      </Button>
      {open && (
        <div role="menu" className={`absolute top-9 z-40 w-72 rounded-lg border border-line bg-surface p-1 shadow-xl ${align === 'right' ? 'right-0' : 'left-0'}`}>
          {items.map((item, i) =>
            item === 'divider' ? (
              <div key={`d${i}`} className="my-1 border-t border-line" />
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={Boolean(item.disabledReason)}
                className="flex w-full items-start gap-2.5 rounded-md px-3 py-2 text-left text-sm enabled:hover:bg-sunken disabled:cursor-not-allowed"
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                <span className={`mt-0.5 shrink-0 ${item.disabledReason ? 'text-muted/60' : 'text-muted'}`}>{item.icon}</span>
                <span className="min-w-0">
                  <span className={`block font-medium ${item.disabledReason ? 'text-muted' : ''}`}>{item.label}</span>
                  {(item.disabledReason ?? item.description) && <span className="block text-xs text-muted">{item.disabledReason ?? item.description}</span>}
                </span>
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}
