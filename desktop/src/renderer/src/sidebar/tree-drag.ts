import "@design/interaction/list-drag.css";
import { armListDrag } from "@design/interaction/list-drag.js";
import type { Virtualizer } from "@tanstack/react-virtual";
import { type PointerEvent, type RefObject, useLayoutEffect, useRef } from "react";
import { DURATION, EASE, type Layout, type Navigation, type NavRow, sortableOf, type Translate } from "../shared";
import { useStore } from "../store";
import { useLayout } from "./layout";
import { nameOf, spanOf } from "./tree-keys";

/*
 * Reordering the session list with the pointer (components §1 “Order and pins”, design/interaction/list-drag.js): a
 * pressed row's visible block lifts, its siblings slide aside, the drop moves it in this window's layout; and the
 * slide that settles rows after a drop, a cancel or a keyboard step.
 */

/** How far the pointer travels before a pressed row lifts to be reordered. */
const DRAG_THRESHOLD = 4;

/** The rows a drag lifts and the ones that slide aside (indexes into the rows). */
export interface DragView {
  lift: [number, number];
  shift: { from: number; to: number; by: number } | null;
}

/** Where the rows were before a drop, a cancel or a step; once the list has changed they slide from there. */
export function useSettle(scrollRef: RefObject<HTMLDivElement | null>) {
  const settleFrom = useRef<Map<string, number> | null>(null);
  useLayoutEffect(() => {
    const from = settleFrom.current;
    settleFrom.current = null;
    if (from) settle(scrollRef.current, from);
  });
  return settleFrom;
}

/**
 * A press on a row arms a drag of its block among its siblings (design/interaction/list-drag.js); the drop moves it
 * in this window's layout and says where it went.
 */
export function useListDrag({
  rows,
  nav,
  layout,
  searching,
  virtualizer,
  settleFrom,
  setDrag,
  say,
  t,
}: {
  rows: NavRow[];
  nav: Navigation;
  layout: Layout;
  searching: boolean;
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  settleFrom: RefObject<Map<string, number> | null>;
  setDrag: (drag: DragView | null) => void;
  say: (said: string) => void;
  t: Translate;
}) {
  return (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || searching || useStore.getState().renaming || !(e.target instanceof Element)) return;
    if (e.target.closest("[data-row-actions], input, button:not([tabindex='-1'])")) return;
    const key = e.target.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    const row = key ? rows.find((r) => r.key === key) : undefined;
    const place = row && sortableOf(nav, layout, row, rows);
    if (!row || !place) return;
    const spans = place.visible.map((id) => spanOf(rows, place.key, id));
    if (spans.some((span) => span === null)) return;
    const ranges = spans as [number, number][];
    const start = (i: number) => virtualizer.measurementsCache[i]?.start ?? 0;
    const end = (i: number) => virtualizer.measurementsCache[i]?.end ?? 0;
    const blocks = ranges.map(([a, b]) => ({ top: start(a), size: end(b) - start(a) }));
    const from = place.visible.indexOf(place.id);
    beginBlockDrag(e, {
      blocks,
      ranges,
      from,
      setDrag,
      settleFrom,
      move: (slot) => {
        if (!useLayout.getState().move(place.key, place.all, place.visible, from, slot)) return;
        useStore.getState().setCursor(row.key);
        say(t("sidebar.moved", { name: nameOf(row, t), n: slot + 1, count: place.visible.length }));
      },
    });
  };
}

/** Both sidebars use the same lift, edge scroll, drop and cancellation. A topic block has exactly one row. */
export function beginBlockDrag(
  e: PointerEvent<HTMLDivElement>,
  {
    blocks,
    ranges,
    from,
    setDrag,
    settleFrom,
    move,
  }: {
    blocks: { top: number; size: number }[];
    ranges: [number, number][];
    from: number;
    setDrag: (drag: DragView | null) => void;
    settleFrom: RefObject<Map<string, number> | null>;
    move: (slot: number) => void;
  },
) {
  const scroll = e.currentTarget;
  const lift = ranges[from];
  if (!lift) return;
  const size = blocks[from]?.size ?? 0;
  armListDrag({
    scroll,
    pointerId: e.pointerId,
    startY: e.clientY,
    threshold: DRAG_THRESHOLD,
    blocks,
    from,
    onLift: () => setDrag({ lift, shift: null }),
    onOffset: (px) => scroll.style.setProperty("--lift", `${px}px`),
    onSlot: (slot) => setDrag({ lift, shift: shiftOf(ranges, from, slot, size) }),
    onEnd: (slot) => {
      settleFrom.current = rowTops(scroll);
      scroll.style.removeProperty("--lift");
      setDrag(null);
      if (slot !== from) move(slot);
    },
  });
}

/** The siblings between a lifted block's home and its slot, and how far they slide to open the gap. */
function shiftOf(ranges: [number, number][], from: number, slot: number, size: number): DragView["shift"] {
  const at = ranges[slot];
  if (!at || slot === from) return null;
  if (slot > from) return { from: (ranges[from + 1] as [number, number])[0], to: at[1], by: -size };
  return { from: at[0], to: (ranges[from - 1] as [number, number])[1], by: size };
}

/** Where each drawn row is on screen, by row key; nothing with Reduce Motion, where rows go straight to place. */
export function rowTops(scroll: HTMLElement | null): Map<string, number> | null {
  if (!scroll || matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  const tops = new Map<string, number>();
  for (const el of scroll.querySelectorAll<HTMLElement>("[data-slot]")) tops.set(el.dataset.slot ?? "", el.getBoundingClientRect().top);
  return tops;
}

/**
 * Slides every drawn row that moved from where it was (a dropped or returned block, the siblings of a step). React
 * re-inserts rows whose order changed, which drops a CSS transition, so the slide is its own animation on `translate`.
 */
function settle(scroll: HTMLElement | null, from: Map<string, number>) {
  for (const el of scroll?.querySelectorAll<HTMLElement>("[data-slot]") ?? []) {
    const was = from.get(el.dataset.slot ?? "");
    const by = was === undefined ? 0 : was - el.getBoundingClientRect().top;
    if (Math.abs(by) < 1) continue;
    // motion: Reordering the session list (desktop sidebar)
    el.animate([{ translate: `0 ${by}px` }, { translate: "0 0" }], { duration: DURATION.fast, easing: EASE.out });
  }
}

/** Where a row sits in a lifted block: its only row, its first, its last, one in between, or not lifted. */
export function liftOf(drag: DragView | null, i: number): "only" | "first" | "last" | "mid" | undefined {
  if (!drag || i < drag.lift[0] || i > drag.lift[1]) return undefined;
  if (drag.lift[0] === drag.lift[1]) return "only";
  return i === drag.lift[0] ? "first" : i === drag.lift[1] ? "last" : "mid";
}
