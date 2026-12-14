import { useLayoutEffect, useRef } from "react";
import { runDetached } from "../../../shared/detached";

/** Record the natural size before changing modes. Measure again with the draft and files restored.
 * A new change mid-transition starts at the rendered height, not the previous destination. */
export function useStripHeight(disabled: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const height = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    let active = true;
    const natural = () => {
      el.removeAttribute("data-resizing");
      el.style.height = "";
      height.current = el.getBoundingClientRect().height;
    };
    const from = height.current;
    natural();
    const to = height.current;
    if (from && from !== to && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.style.height = `${from}px`;
      el.setAttribute("data-resizing", disabled ? "shrink" : "grow");
      el.getBoundingClientRect();
      el.style.height = `${to}px`;
      runDetached(
        "composer.resize",
        Promise.allSettled(el.getAnimations().map((a) => a.finished)).then(() => {
          if (active) natural();
        }),
      );
    }
    const observer = new ResizeObserver(() => {
      if (!el.hasAttribute("data-resizing")) height.current = el.getBoundingClientRect().height;
    });
    observer.observe(el);
    return () => {
      active = false;
      if (el.hasAttribute("data-resizing")) height.current = el.getBoundingClientRect().height;
      observer.disconnect();
    };
  }, [disabled]);
  return ref;
}
