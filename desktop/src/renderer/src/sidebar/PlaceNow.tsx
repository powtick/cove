import type { Virtualizer } from "@tanstack/react-virtual";
import { type RefObject, useCallback, useSyncExternalStore } from "react";
import { useT } from "../i18n";
import { type NavRow, SIZE } from "../shared";
import { PlaceName } from "./Rows";

/** How high the line is. */
export const PLACE_HEIGHT = SIZE.hit;
/** The least a list has to show, in lines, for one of them to be the device's name. */
const ROOM = 4;

/**
 * Which device the rows at the top of a scrolled list belong to (components §1): its domain and name stay over them
 * while its own row is scrolled away, and the next device's row pushes them out. Pressing it goes back to that row.
 * For the pointer alone: the rows say it all to a screen reader. `label`: the height of a device's own row at the
 * bottom of its slot.
 */
export function PlaceNow({
  rows,
  virtualizer,
  scrollRef,
  label,
}: {
  rows: readonly NavRow[];
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollRef: RefObject<HTMLDivElement | null>;
  label: number;
}) {
  const t = useT();
  const offset = useScrollTop(scrollRef);
  /** Where the name of the row at `i` starts, below the list's visible top. */
  const topOf = (i: number) => (virtualizer.measurementsCache[i]?.end ?? Number.POSITIVE_INFINITY) - label - offset;
  const at = rows.findLastIndex((row, i) => row.level === 1 && topOf(i) < 0);
  const row = rows[at];
  if (!row || row.kind === "archive" || (virtualizer.scrollRect?.height ?? 0) < ROOM * PLACE_HEIGHT) return null;
  const next = rows.findIndex((r, i) => i > at && r.level === 1);
  const pushed = next < 0 ? 0 : Math.min(0, topOf(next) - PLACE_HEIGHT);
  return (
    <div className="place-now">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        data-place-now={row.key}
        onClick={() => virtualizer.scrollToIndex(at, { align: "start" })}
        style={pushed ? { transform: `translateY(${pushed}px)` } : undefined}
      >
        {row.kind === "device" ? <PlaceName device={row.node} /> : <span className="min-w-0 truncate">{t(row.kind === "topics" ? "sidebar.inTopics" : "sidebar.pinned")}</span>}
      </button>
    </div>
  );
}

/** How far the list is scrolled, on every scroll: the virtualizer only reports when other rows come into view. */
function useScrollTop(ref: RefObject<HTMLElement | null>): number {
  const subscribe = useCallback(
    (changed: () => void) => {
      const el = ref.current;
      el?.addEventListener("scroll", changed, { passive: true });
      return () => el?.removeEventListener("scroll", changed);
    },
    [ref],
  );
  return useSyncExternalStore(subscribe, () => ref.current?.scrollTop ?? 0);
}
