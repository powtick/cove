// Zoom for the whole window: the desktop app's stand-in for the system text size, which Electron cannot
// follow (design/foundations.md §Type). The “View” menu steps through these factors with ⌘+ / ⌘− and ⌘0
// goes back to 1; the main process keeps the factor across launches. Pure, so the steps can be tested.

/** The factors the menu steps through, as in Chromium's own page zoom. */
export const ZOOM_STEPS = [0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2] as const;

export type ZoomMove = "in" | "out" | "reset";

/** The nearest step to a stored factor; anything unreadable is 1. */
export function clampZoom(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  let best: number = ZOOM_STEPS[0];
  for (const step of ZOOM_STEPS) if (Math.abs(step - value) < Math.abs(best - value)) best = step;
  return best;
}

/** One step in or out from the current factor, stopping at either end; reset is 1. */
export function stepZoom(current: number, move: ZoomMove): number {
  if (move === "reset") return 1;
  const at = clampZoom(current);
  const i = ZOOM_STEPS.indexOf(at as (typeof ZOOM_STEPS)[number]);
  const next = move === "in" ? Math.min(i + 1, ZOOM_STEPS.length - 1) : Math.max(i - 1, 0);
  return ZOOM_STEPS[next] ?? 1;
}
