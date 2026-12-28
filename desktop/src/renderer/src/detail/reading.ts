import type { Turn } from "../conversation";
import type { FeedState } from "../data/feed";
import { scoped } from "../data/view";
import { SIZE } from "../shared";

/** Chat only. The terminal has its own viewport. Never keep a DOM node or a transcript after leaving. */
export interface ReadingPlace {
  first: string;
  top: number;
  last: string;
  /** The last turn's final answer was there on leaving. */
  answered: boolean;
  follow: boolean;
  fresh: boolean;
}

export const readingPlaces = new Map<string, ReadingPlace>();

export function dropReadingPlaces(hubId: string) {
  const prefix = scoped(hubId, "");
  for (const id of readingPlaces.keys()) if (id.startsWith(prefix)) readingPlaces.delete(id);
}

/** Live messages have a stable item or input id. Sample indices refer to the full fixture, before paging. */
export const turnKey = (turn: Turn, index: number) => turn.key ?? String(index);

/** Where a finished turn's final answer starts (`Conversation.tsx`); none while it runs or when it failed or was stopped. */
export const answerOf = (turn: Element) => turn.querySelector("[data-answer]");

export function readingPlace(view: HTMLElement, follow: boolean, fresh: boolean): ReadingPlace | undefined {
  const turns = view.querySelectorAll<HTMLElement>("[data-turn-key]");
  const last = turns[turns.length - 1];
  if (!last || !view.clientHeight) return;
  const edge = view.getBoundingClientRect().top + SIZE.bar;
  const row = Array.from(turns).find((r) => r.getBoundingClientRect().bottom > edge) ?? last;
  return {
    first: row.dataset.turnKey ?? "",
    top: row.getBoundingClientRect().top - edge,
    last: last.dataset.turnKey ?? "",
    answered: answerOf(last) !== null,
    follow,
    fresh,
  };
}

/** A fresh subscription starts at the tail. Keep an earlier page out of sight until its saved row
 * is present. A failed history read must still leave its retry control accessible. */
export function readingTarget(content: HTMLElement, saved: ReadingPlace, feed: FeedState) {
  if (saved.follow) return null;
  const row = content.querySelector(`[data-turn-key="${CSS.escape(saved.first)}"]`);
  if (row) return row;
  if (feed.phase === "loading" || (feed.phase === "live" && feed.snapshot?.has_more_before && feed.older !== "failed")) return "older";
  return null;
}
