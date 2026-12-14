import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { runDetached } from "../../../shared/detached";

/**
 * Keep the same element through an exit. CSS can reverse a transition in flight. Only wait for this
 * element's transitions, never a child's activity indicator. Zero-duration styles leave synchronously.
 */
export function Presence({ className, exitClassName, children }: { className: string; exitClassName?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<ReactNode>(null);
  const open = !!children;
  // A disclosure already open on first render restores its layout without a new entrance.
  const [mounted, setMounted] = useState<"initial" | "entered" | null>(open ? "initial" : null);
  if (open && !mounted) setMounted("entered");
  useLayoutEffect(() => {
    if (open) last.current = children;
  });
  useLayoutEffect(() => {
    if (open || !mounted) return;
    const transitions = ref.current?.getAnimations() ?? [];
    const finish = () => {
      last.current = null;
      setMounted(null);
    };
    if (!transitions.length) {
      finish();
      return;
    }
    let closing = true;
    runDetached(
      "presence.exit",
      Promise.allSettled(transitions.map((a) => a.finished)).then(() => {
        if (closing) finish();
      }),
    );
    return () => {
      closing = false;
    };
  }, [open, mounted]);
  return mounted ? (
    <div ref={ref} className={!open && exitClassName ? exitClassName : className} inert={!open} data-initial={mounted === "initial" ? "" : undefined}>
      {open ? children : last.current}
    </div>
  ) : null;
}
