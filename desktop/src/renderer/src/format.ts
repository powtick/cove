import { useCallback } from "react";
import { useT } from "./i18n";
import { type Session, shortTime } from "./shared";
import { useStore } from "./store";

/** The short time at a row's end: since the session entered its state (archived: since it closed). */
export function useRowTime(): (s: Session, archived?: boolean) => string {
  const now = useStore((s) => s.snap.now);
  const zone = useStore((s) => s.snap.time_zone);
  const lang = useStore((s) => s.lang);
  const t = useT();
  return useCallback((s, archived = false) => shortTime(archived ? (s.closed_at ?? s.since) : s.since, now, lang, t, zone), [now, zone, lang, t]);
}
