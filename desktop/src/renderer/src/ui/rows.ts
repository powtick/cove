import type { KeyboardEvent } from "react";

/** ↑ and ↓ go to the row above and below: what can take the focus in a list has `data-row`. */
export function walkRows(e: KeyboardEvent, area: HTMLElement | null): void {
  if (!(e.target instanceof HTMLElement) || !e.target.matches("[data-row]") || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
  const rows = [...(area?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
  const next = rows[rows.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}
