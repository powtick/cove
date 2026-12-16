import { useLayoutEffect, useRef } from "react";
import { installSpinSync as install, syncSpinElement } from "../../../shared/spin-sync";

export { syncSpinElement };

export function installSpinSync(): void {
  install(document);
}

/** Sync a spinner element before paint when it mounts or transitions into the spinning state. */
export function useSpinSync(spinning: boolean) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (spinning) syncSpinElement(ref.current);
  }, [spinning]);
  return ref;
}
