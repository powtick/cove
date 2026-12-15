import { useEffect, useState } from "react";
import type { Transcript } from "../conversation";
import { live } from "../data/live";
import { useT } from "../i18n";
import { StatusMark } from "../marks/AgentMark";
import { runTimer, workingText } from "../shared";
import { useStore } from "../store";

const SECOND_MS = 1000;

/** Tick just this row in the App. The preview's clock moves with its events. */
export function useClock(running: boolean) {
  const sample = useStore((s) => (live ? undefined : s.snap.now));
  const [now, setNow] = useState(() => sample ?? new Date().toISOString());
  useEffect(() => {
    if (!live || !running) return;
    const tick = window.setInterval(() => setNow(new Date().toISOString()), SECOND_MS);
    return () => window.clearInterval(tick);
  }, [running]);
  return sample ?? now;
}

export function WorkingLine({ work, interrupting = false }: { work: NonNullable<Transcript["working"]>; interrupting?: boolean }) {
  const t = useT();
  const now = useClock(true);
  return (
    <div className="flex h-row items-center gap-1 text-base text-text2" data-working="">
      <StatusMark attention="working" />
      <span className="shimmer min-w-0 truncate">{interrupting ? t("detail.interrupting") : workingText(t, work)}</span>
      <span className="text-text3">·</span>
      <span className="shrink-0 text-text3 tabular-nums">{runTimer(work.since, now)}</span>
    </div>
  );
}
