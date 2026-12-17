import { useRef } from 'react';

const DOUBLE_CLICK_MS = 400;

/**
 * A handle on a panel's left edge: drag it to widen or narrow the panel (it grows leftward). Arrow
 * keys move it too; a double click goes back to the default width.
 */
export function ResizeHandle({ width, onWidth, min, max, initial, label }: { width: number; onWidth: (w: number) => void; min: number; max: () => number; initial: number; label: string }) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  // Two presses close together: a double click (the drag's pointer capture keeps the browser's own from arriving).
  const lastPress = useRef(0);
  const clamp = (w: number) => Math.round(Math.min(Math.max(w, min), Math.max(min, max())));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      tabIndex={0}
      title={`${label}: drag to resize, double-click to reset`}
      className="w-1.5 shrink-0 cursor-col-resize bg-surface transition-colors hover:bg-accent/30 focus:bg-accent/30 focus:outline-none"
      onPointerDown={(e) => {
        e.preventDefault();
        if (e.timeStamp - lastPress.current < DOUBLE_CLICK_MS) {
          lastPress.current = 0;
          onWidth(clamp(initial));
          return;
        }
        lastPress.current = e.timeStamp;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (drag.current) onWidth(clamp(drag.current.width + drag.current.x - e.clientX));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') onWidth(clamp(width + 20));
        if (e.key === 'ArrowRight') onWidth(clamp(width - 20));
      }}
    />
  );
}
