import { useEffect, useState } from "react";
import { runDetached } from "../../../shared/detached";
import { DELAY } from "../shared";

/**
 * A copy button's state (states.md §8): after copying its icon is a check for `delay.copied`, then
 * back; nothing says “Copied”.
 */
export function useCopied(what: string): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const back = window.setTimeout(() => setCopied(false), DELAY.copied);
    return () => window.clearTimeout(back);
  }, [copied]);
  return [
    copied,
    (text) => {
      runDetached(what, navigator.clipboard?.writeText(text));
      setCopied(true);
    },
  ];
}
