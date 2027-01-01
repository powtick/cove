import { type RefObject, useEffect, useLayoutEffect } from "react";
import { takeNoticePanel, useNoticeCard } from "../data/notice-open";
import type { Timeline } from "../data/timeline";
import { closePanel } from "../files/store";
import { useStore } from "../store";

/** Apply a notification's panel selection before looking for its card receipt. */
export function useNoticePanel(session: string, timeline: Timeline | undefined, page: RefObject<HTMLElement | null>) {
  const panelTarget = useNoticeCard((s) => (s.panel?.session === session ? s.panel : null));
  useLayoutEffect(() => {
    if (!panelTarget) return;
    const agent = takeNoticePanel(session, timeline);
    if (agent === undefined) return;
    const ui = useStore.getState();
    if (agent) ui.openReader({ kind: "agent", id: session, agent });
    else {
      ui.closeReader(session);
      closePanel(session);
    }
  }, [panelTarget, session, timeline]);

  // Opened from a notification about a card settled since: the conversation goes to that card's receipt
  // (components §13). Looked for once, when the turns are in; a card still waiting has none and is in the bottom area.
  const noticeCard = useNoticeCard((s) => (s.card?.session === session && !s.card.question ? s.card.interaction : null));
  const turnsIn = timeline !== undefined;
  useEffect(() => {
    if (!noticeCard || !turnsIn) return;
    useNoticeCard.setState({ card: null });
    page.current?.querySelector(`[data-receipt="${CSS.escape(noticeCard)}"]`)?.scrollIntoView({ block: "center" });
  }, [noticeCard, turnsIn, page]);
}
