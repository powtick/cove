import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { useT } from "../i18n";
import { IconButton } from "../ui/IconButton";
import { InlineError } from "../ui/InlineError";
import { failureText } from "./text";

/** How many rows a page of events has. */
export const PAGE = 10;

/** The cursors that led to a page, its own last. */
export type Trail = readonly (string | undefined)[];

interface Read {
  readonly items: readonly unknown[];
  readonly next?: string | undefined;
}
export type Shown<T> = T & { readonly trail: Trail };

/**
 * A list read a page at a time. A page stands until the next one is here, and the last press counts. Every page is read
 * by its own cursor, so an older one stays where it is while newer rows arrive. `first`: the page it was left at.
 */
export function usePages<T extends Read>(read: (after: string | undefined) => Promise<T>, start: Trail, first?: Shown<T>) {
  const [page, setPage] = useState(first);
  const [error, setError] = useState<unknown>();
  const wanted = useRef(first?.trail ?? start);
  const asked = useRef(0);
  const turn = useCallback(
    (to?: Trail, fetchPage = read) => {
      const ticket = ++asked.current;
      if (to) wanted.current = to;
      const trail = wanted.current;
      runDetached(
        "plugins.events",
        fetchPage(trail.at(-1)).then(
          (result) => {
            if (ticket !== asked.current) return;
            setError(undefined);
            setPage({ ...result, trail });
          },
          (failed: unknown) => {
            if (ticket !== asked.current) return;
            // What nobody asked for fails unseen: the page is still there.
            setPage((before) => {
              if (to || !before) setError(failed);
              if (before) wanted.current = before.trail;
              return before;
            });
          },
        ),
      );
    },
    [read],
  );
  return { page, error, turn };
}

const single = ({ trail, next }: Shown<Read>) => trail.length === 1 && next === undefined;

/** On the list of a page: it stays as high as a full one where there are more. */
export const paged = (page: Shown<Read>) => ({ "data-paged": single(page) ? undefined : "" });

/** Which rows of how many are shown, and the pages before and after; nothing where one page holds them all. */
export function Pager<T extends Read>({ page, total, error, turn }: { page: Shown<T>; total: number | undefined; error: unknown; turn: (to: Trail) => void }) {
  const t = useT();
  const { trail, items, next } = page;
  if (single(page)) return error === undefined ? null : <InlineError {...failureText(t, error, "inbox.readFailed")} />;
  const offset = (trail.length - 1) * PAGE;
  return (
    <div className="-mr-1 flex items-center gap-1 text-small text-text3 tabular-nums">
      <div className="min-w-0 flex-1">{error !== undefined && <InlineError {...failureText(t, error, "inbox.readFailed")} />}</div>
      {total !== undefined && <span className="shrink-0">{t("eventsUI.position", { start: offset + 1, end: offset + items.length, total })}</span>}
      <IconButton icon={ChevronLeft} label={t("plugins.previous")} ended={trail.length === 1} onClick={() => turn(trail.slice(0, -1))} />
      <IconButton icon={ChevronRight} label={t("plugins.next")} ended={next === undefined} onClick={() => turn([...trail, next])} />
    </div>
  );
}
