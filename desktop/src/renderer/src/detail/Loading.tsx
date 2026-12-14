import { useEffect, useState } from "react";
import { DELAY } from "../shared";

/** True once `delay.load` has passed: what comes sooner is never drawn as loading (states.md §3). */
export function useLate(active = true): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!active) {
      setLate(false);
      return;
    }
    const timer = window.setTimeout(() => setLate(true), DELAY.load);
    return () => window.clearTimeout(timer);
  }, [active]);
  return late;
}

/**
 * The conversation still loading (states.md §3): after `delay.load`, three `fill` bars of 60 %, 85 % and
 * 40 % at the `chat` line height where the text will be. They stand still: no spinner, no pulse.
 */
export function Loading({ label }: { label: string }) {
  const late = useLate();
  return (
    <div role="status" aria-label={label} aria-busy="true" className="flex flex-col gap-1 pt-3" data-loading="">
      {late && ["w-3/5", "w-17/20", "w-2/5"].map((w) => <span key={w} className={`chat-line block rounded-item bg-fill ${w}`} />)}
    </div>
  );
}
