import { useRef } from "react";

const STEP = 8;

/**
 * A panel's draggable edge (the sidebar's right one, the right panel's left one): drag it, double-click it
 * back to the default, ← → with the keyboard. The line itself stays a hairline; the hit area is `resize` wide
 * and turns `lineStrong` under the pointer. `onWidth` clamps.
 */
export function ResizeHandle({
  label,
  side,
  width,
  min,
  max,
  reset,
  onWidth,
}: {
  label: string;
  side: "left" | "right";
  width: number;
  min: number;
  max: number;
  reset: number;
  onWidth: (width: number) => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  // Dragged leftwards the left edge widens its panel.
  const sign = side === "right" ? 1 : -1;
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
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, width };
      }}
      onPointerMove={(e) => {
        if (drag.current) onWidth(drag.current.width + sign * (e.clientX - drag.current.x));
      }}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      onDoubleClick={() => onWidth(reset)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          onWidth(width + sign * (e.key === "ArrowRight" ? STEP : -STEP));
        }
      }}
      className={`resize-handle no-drag absolute inset-y-0 z-10 w-resize cursor-col-resize outline-none ${side === "right" ? "-right-1" : "-left-1"}`}
    />
  );
}
