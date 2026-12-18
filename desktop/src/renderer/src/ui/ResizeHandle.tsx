import { useRef } from "react";

const STEP = 8;

/**
 * A panel's draggable edge (the sidebar's right one, the right panel's left one): drag it, double-click it
 * back to the default, ← → with the keyboard. The line itself stays a hairline; the hit area is `resize` wide
 * and turns `lineStrong` under the pointer. `onWidth` clamps; `onReset` (default: `onWidth(reset)`) takes the
 * double-click. Against a limit the cursor points only the way the edge can still go. While it is dragged it says
 * so (`data-dragging`), so a frame under the pointer lets the drag go on over it (app.css).
 */
export function ResizeHandle({
  label,
  side,
  width,
  min,
  max,
  reset,
  onWidth,
  onReset,
}: {
  label: string;
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
  reset: number;
  onWidth: (width: number) => void;
  onReset?: () => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  // Dragged leftwards the left edge widens its panel.
  const sign = side === "right" ? 1 : -1;
  const end = (e: { currentTarget: HTMLElement }) => {
    drag.current = null;
    delete e.currentTarget.dataset.dragging;
  };
  // At its widest the edge only moves back towards its panel, at its narrowest only away.
  const grows = side === "right" ? "cursor-e-resize" : "cursor-w-resize";
  const shrinks = side === "right" ? "cursor-w-resize" : "cursor-e-resize";
  const cursor = width >= max ? shrinks : width <= min ? grows : "cursor-col-resize";
  return (
    // biome-ignore lint/a11y/useSemanticElements: an <hr> cannot take focus or be dragged; this is the ARIA window splitter pattern.
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-resize-edge={side}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
        e.currentTarget.dataset.dragging = "";
      }}
      onPointerMove={(e) => {
        if (drag.current) onWidth(drag.current.width + sign * (e.clientX - drag.current.x));
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => (onReset ? onReset() : onWidth(reset))}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          onWidth(width + sign * (e.key === "ArrowRight" ? STEP : -STEP));
        }
      }}
      className={`resize-handle no-drag absolute inset-y-0 z-10 w-resize outline-none ${cursor} ${side === "right" ? "-right-1" : "-left-1"}`}
    />
  );
}
