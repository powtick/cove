import { createContext, type ReactNode, useCallback, useLayoutEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import { asyncKey, useAsyncState } from "../data/async-replies";
import { NO_HUB } from "../data/hub";
import { live } from "../data/live";
import { useNoticeCard } from "../data/notice-open";
import { readOlder, useSessionFeed } from "../data/page";
import { unscoped } from "../data/view";
import { moveQuestion, useInbox } from "../inbox/store";
import type { Matter, Session } from "../shared";
import { asyncQuestion, settled, showQuestion } from "../shared";

interface Scope {
  enabled: boolean;
  target: string | undefined;
  visible(item: string): boolean;
  open(item: string): void;
  close(item: string, to: "done" | "later"): void;
}

export const Questions = createContext<Scope>({ enabled: false, target: undefined, visible: () => true, open: () => undefined, close: () => undefined });

// A manual open belongs to this visit and this version of the entry. It never restores the row on other devices.
interface Selection {
  item: string;
  state: Matter["state"] | undefined;
  version: number | undefined;
}

export function QuestionScope({ session, children }: { session: Session; children: ReactNode }) {
  const id = session.id;
  const hub = unscoped(id)?.hub;
  const enabled = useStore(live?.store ?? NO_HUB, (s) => {
    const domain = hub ? s.domains[hub] : undefined;
    return domain?.hello?.modules.includes("inbox") ?? domain?.data.cursors.inbox !== undefined;
  });
  const synced = useStore(live?.store ?? NO_HUB, (s) => !!hub && s.domains[hub]?.synced.inbox === "live");
  const ready = useStore(live?.store ?? NO_HUB, (s) => !!hub && s.domains[hub]?.ready === true);
  const entries = useInbox((s) => s.entries);
  const moves = useInbox((s) => s.moves);
  const byItem = useMemo(
    () =>
      new Map(
        settled(entries, moves)
          .filter((e) => e.session === id && asyncQuestion(e))
          .map((e) => [e.request, e]),
      ),
    [entries, moves, id],
  );
  const dismissed = useAsyncState((s) => s.dismissed);
  const [picked, pick] = useState<Selection>();
  const [hidden, hide] = useState<ReadonlySet<string>>(new Set());
  const entry = picked && byItem.get(picked.item);
  const target = picked && picked.state === entry?.state && picked.version === entry?.version ? picked.item : undefined;

  useLayoutEffect(() => {
    if (picked && !target) pick(undefined);
  }, [picked, target]);

  const open = useCallback(
    (item: string) => {
      const current = byItem.get(item);
      pick({ item, state: current?.state, version: current?.version });
      hide((old) => {
        const next = new Set(old);
        next.delete(item);
        return next;
      });
      const state = useAsyncState.getState();
      state.closeReply(id);
      state.reopenQuestion(id, item);
    },
    [id, byItem],
  );

  const notice = useNoticeCard((s) => (s.card?.session === id && s.card.question ? s.card : null));
  const { snapshot, older, phase } = useSessionFeed(session);
  useLayoutEffect(() => {
    if (!notice || !snapshot || phase !== "live") return;
    if (snapshot.items.some((item) => item.id === notice.interaction)) open(notice.interaction);
    else if (snapshot.has_more_before && older !== "failed") {
      if (!older) readOlder(id);
      return;
    }
    useNoticeCard.setState({ card: null });
  }, [id, notice, snapshot, older, phase, open]);

  function visible(item: string) {
    if (target === item) return true;
    return !hidden.has(item) && showQuestion(enabled, synced, byItem.get(item)?.state, Boolean(dismissed[asyncKey(id, item)]));
  }
  function close(item: string, to: "done" | "later") {
    pick(undefined);
    if (!enabled) return useAsyncState.getState().dismissQuestion(id, item);
    if (!ready || !synced) return hide((old) => new Set([...old, item]));
    const current = byItem.get(item);
    if (!current || current.state === to) return;
    moveQuestion(current, to, () => pick((now) => now ?? picked));
  }
  return <Questions value={{ enabled, target, visible, open, close }}>{children}</Questions>;
}
