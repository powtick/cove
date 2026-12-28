import { ArrowDown } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { FeedState } from "../data/feed";
import { readOlder } from "../data/page";
import { useT } from "../i18n";
import { SIZE } from "../shared";
import { Icon } from "../ui/Icon";
import { Presence } from "../ui/Presence";
import { answerOf, readingPlace, readingPlaces, readingTarget } from "./reading";
import { edgeFades } from "./scroll";

/*
 * How the conversation scrolls (components §6 Rules): it opens at the start of a final answer not shown here
 * yet, else where it was left, else at its end. At the end it stays there while it grows or the bottom area
 * under it changes height; scrolled up to read, it stays where it is, and a round
 * button over the bottom area takes it back down (a dot on it once something new has arrived). It also
 * tells the title bar whether it has left its top (the bar's two states) and marks its edges for the fades.
 */

export interface ConversationScroll {
  ref: (el: HTMLDivElement | null) => (() => void) | undefined;
  /** Scrolled up away from the end. */
  away: boolean;
  /** Something arrived below while scrolled up. */
  fresh: boolean;
  toEnd: () => void;
  /** Older turns went in above (a page read as it scrolled up): what was being read stays where it was, and that is not news. */
  keepPlace: (delta: number) => void;
  /** Scrolls so that `row` is `top` below the top of the view (back where it was read, flows §10). */
  place: (row: Element, top: number) => void;
}

export function useConversationScroll(id: string, feed: FeedState): ConversationScroll {
  const [away, setAway] = useState(false);
  const [fresh, setFresh] = useState(false);
  const view = useRef<ReturnType<typeof bindConversation> | null>(null);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      const content = node?.firstElementChild;
      if (!node || !(content instanceof HTMLElement)) return;
      const active = bindConversation(id, node, content, setAway, setFresh);
      view.current = active;
      return () => {
        active.detach();
        view.current = null;
      };
    },
    [id],
  );

  useLayoutEffect(() => view.current?.restore(feed));

  const toEnd = useCallback(() => view.current?.toEnd(), []);
  const keepPlace = useCallback((delta: number) => view.current?.keep(delta), []);
  const place = useCallback((row: Element, top: number) => view.current?.place(row, top), []);
  return { ref, away, fresh, toEnd, keepPlace, place };
}

/** The wrapper lives through loading, history prepends and streaming output. Rebind only on a new viewport. */
function bindConversation(id: string, node: HTMLElement, content: HTMLElement, setAway: (away: boolean) => void, setFresh: (fresh: boolean) => void) {
  const pane = node.closest("[data-pane]");
  let saved = readingPlaces.get(id);
  // Where it opens is settled once, with the first turns there.
  let opening = true;
  // The finished answer already on screen: laying it out, or opening its turn's steps, is not news.
  let finished: string | null = null;
  let hasNew = false;
  let atEnd = true;
  let height = node.scrollHeight;
  let pinned = -1;
  const latest = () => Array.from(content.querySelectorAll("[data-turn]")).at(-1) ?? null;
  const offset = (row: Element) => row.getBoundingClientRect().top - content.getBoundingClientRect().top;
  // A disclosure can remove more than the space under the pointer. Give the scroller a floor
  // before React starts collapsing it. Release spare space progressively as the user scrolls up.
  const floor = (top: number) => {
    node.style.setProperty("--disclosure-floor", top > 0 ? `${top + node.clientHeight - SIZE.bar}px` : "");
  };
  const release = () => node.style.removeProperty("--disclosure-floor");
  const isNews = () => {
    const last = latest();
    const key = last && answerOf(last) ? last.getAttribute("data-turn-key") : null;
    const known = key !== null && key === finished;
    finished = key;
    return !known;
  };
  const nearEnd = () => node.scrollHeight - node.scrollTop - node.clientHeight < 8;
  const update = (news = hasNew) => {
    const away = !nearEnd();
    hasNew = news && away;
    setAway(away);
    setFresh(hasNew);
    pane?.toggleAttribute("data-scrolled", node.scrollTop > 0);
  };
  const move = (top: number, news = hasNew) => {
    node.scrollTop = top;
    pinned = node.scrollTop;
    height = node.scrollHeight;
    update(news);
  };
  const finishRestore = () => {
    if (opening) isNews();
    opening = false;
    saved = undefined;
    content.style.visibility = "";
  };
  const keep = (delta: number) => {
    if (saved) return;
    move(node.scrollTop + delta);
  };
  const place = (row: Element, top: number) => {
    finishRestore();
    move(node.scrollTop + row.getBoundingClientRect().top - node.getBoundingClientRect().top - top);
    atEnd = nearEnd();
  };
  const followEnd = () => {
    release();
    atEnd = true;
    move(node.scrollHeight);
  };
  const toEnd = () => {
    finishRestore();
    followEnd();
  };
  const restore = (feed: FeedState) => {
    if (!opening) return;
    const last = latest();
    if (!last) return;
    const key = last.getAttribute("data-turn-key");
    const answer = answerOf(last);
    if (answer && !(saved?.answered && saved.last === key)) {
      move(offset(answer) - SIZE.fade, false);
      atEnd = nearEnd();
      finishRestore();
      return;
    }
    if (!saved) return toEnd();
    const target = readingTarget(content, saved, feed);
    if (target === "older") {
      content.style.visibility = "hidden";
      if (!feed.older && feed.phase === "live") readOlder(id);
      return;
    }
    const sameLast = key === saved.last;
    atEnd = !target;
    if (target) move(offset(target) - saved.top, saved.fresh || !sameLast);
    else toEnd();
    finishRestore();
  };
  const onScroll = () => {
    if (node.scrollTop === pinned) return;
    pinned = -1;
    if (node.style.getPropertyValue("--disclosure-floor")) {
      if (node.scrollTop + node.clientHeight - SIZE.bar < Number.parseFloat(node.style.getPropertyValue("--disclosure-floor"))) floor(node.scrollTop);
      else if (!nearEnd()) release();
    }
    atEnd = nearEnd();
    update();
  };
  const onToggle = (e: Event) => {
    if (!(e.target instanceof Element)) return;
    if (e.target.closest("[aria-expanded], [data-detail]")) atEnd = false;
    if (e.target.closest(":is([data-step],[data-took])[aria-expanded=true]")) floor(node.scrollTop);
  };
  if (!saved) followEnd();
  const watch = new ResizeObserver(() => {
    if (saved) return;
    const grew = isNews() && node.scrollHeight > height;
    height = node.scrollHeight;
    if (atEnd) followEnd();
    else update(grew || hasNew);
  });
  watch.observe(node);
  watch.observe(content);
  const fades = edgeFades(node);
  node.addEventListener("scroll", onScroll, { passive: true });
  node.addEventListener("click", onToggle, { capture: true });
  const detach = () => {
    if (!opening) {
      const place = readingPlace(node, atEnd, hasNew);
      if (place) readingPlaces.set(id, place);
    }
    release();
    watch.disconnect();
    fades?.();
    pane?.removeAttribute("data-scrolled");
    node.removeEventListener("scroll", onScroll);
    node.removeEventListener("click", onToggle, { capture: true });
  };
  return { detach, restore, keep, place, toEnd };
}

/** The round button back to the end (`jump`, `surface`, `pop`), centered over the bottom area; a `text` dot when something new arrived. */
export function JumpToEnd({ scroll }: { scroll: ConversationScroll }) {
  const t = useT();
  return (
    <Presence className="jump-fade absolute bottom-full left-1/2 mb-1 -translate-x-1/2">
      {scroll.away && (
        <button
          type="button"
          aria-label={t("detail.jumpToBottom")}
          title={t("detail.jumpToBottom")}
          data-jump=""
          onClick={scroll.toEnd}
          className="relative flex size-jump items-center justify-center rounded-pill bg-surface text-text2 shadow-pop outline-none hover:text-text focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Icon icon={ArrowDown} />
          {scroll.fresh && <span className="dot absolute top-0 right-0 bg-text" data-fresh="" aria-hidden="true" />}
        </button>
      )}
    </Presence>
  );
}
