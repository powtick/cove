import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { TAIL_TURNS } from "../data/feed";
import { live } from "../data/live";
import { readOlder, useHasOlder, useSessionFeed } from "../data/page";
import { useT } from "../i18n";
import type { Session } from "../shared";
import type { Turn } from "../transcript";
import { Button } from "../ui/Form";
import { useLate } from "./Loading";
import { readingPlaces, turnKey } from "./reading";

/** Measure only the rows prepended above the old first row. Output arriving below it is unrelated. */
function useReadingPlace(first: string | number | undefined, marker: string, keep: (delta: number) => void) {
  const column = useRef<HTMLDivElement>(null);
  const previous = useRef<{ row: Element; offset: number } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a page or its loading and error rows can shift the first visible turn.
  useLayoutEffect(() => {
    const el = column.current;
    const row = el?.querySelector("[data-turn]");
    if (!row || !el) return;
    const offset = (r: Element) => r.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const before = previous.current;
    if (before && el.contains(before.row)) keep(offset(before.row) - before.offset);
    previous.current = { row, offset: offset(row) };
  }, [first, marker, keep]);
  return column;
}

/** The browser sample pages its own turns at the same boundary as a subscription. */
export function useHistory(session: Session, turns: readonly Turn[], keep: (delta: number) => void) {
  const [start, setStart] = useState(() => {
    if (live) return 0;
    const saved = readingPlaces.get(session.id);
    const at = saved && !saved.follow ? turns.findIndex((t, i) => turnKey(t, i) === saved.first) : -1;
    const tail = Math.max(0, turns.length - TAIL_TURNS);
    return at < 0 || at >= tail ? tail : Math.max(0, tail - Math.ceil((tail - at) / TAIL_TURNS) * TAIL_TURNS);
  });
  const from = start < turns.length ? start : 0;
  const first = turns[from]?.key ?? from;
  const t = useT();
  const more = useHasOlder(session) || from > 0;
  const { older } = useSessionFeed(session);
  const late = useLate(older === true);
  const marker = more && older === "failed" ? "failed" : more && older === true && late ? "loading" : "";
  const column = useReadingPlace(first, marker, keep);
  useEffect(() => {
    const root = column.current?.closest<HTMLElement>('[data-scroll="conversation"]');
    if (!more || !root || older) return;
    let previous = root.scrollTop;
    const load = () => {
      if (live) readOlder(session.id);
      else setStart(Math.max(0, from - TAIL_TURNS));
    };
    const scroll = () => {
      const y = root.scrollTop;
      if (y < previous && y <= root.clientHeight) load();
      previous = y;
    };
    // Short pages may not scroll at all. Still let a deliberate upward gesture fetch a page.
    const wheel = (e: WheelEvent) => {
      if (e.deltaY < 0 && root.scrollTop <= 0) load();
    };
    root.addEventListener("scroll", scroll, { passive: true });
    root.addEventListener("wheel", wheel, { passive: true });
    return () => {
      root.removeEventListener("scroll", scroll);
      root.removeEventListener("wheel", wheel);
    };
  }, [session.id, column, more, older, from]);
  return {
    column,
    from,
    marker:
      marker === "failed" ? (
        <div role="status" className="flex items-center gap-1 text-base text-text2">
          {t("detail.historyFailed")}
          <Button onClick={() => readOlder(session.id)}>{t("conn.retry")}</Button>
        </div>
      ) : marker === "loading" ? (
        <div role="status" aria-label={t("detail.readingSession")} className="flex flex-col gap-1" data-history-loading="">
          <span className="chat-line block w-3/5 rounded-item bg-fill" />
          <span className="chat-line block w-17/20 rounded-item bg-fill" />
          <span className="chat-line block w-2/5 rounded-item bg-fill" />
        </div>
      ) : null,
  };
}
