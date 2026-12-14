import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactNode } from "react";
import { SIZE } from "../shared";

/**
 * Words in a line that tell more on hover or keyboard focus (a tooltip under them, `surface` with the pop
 * shadow, `caption` `text2`). Not a button: it does nothing when clicked. A long path wraps rather than
 * being cut.
 */
export function Hint({ hint, className = "", children }: { hint: string; className?: string; children: ReactNode }) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={<span />} tabIndex={0} data-hint="" className={`outline-none focus-visible:ring-2 focus-visible:ring-ring ${className}`}>
        {children}
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Positioner className="z-50" side="bottom" sideOffset={SIZE["menu-gap"]} collisionPadding={SIZE["menu-gap"]}>
          <Tooltip.Popup className="max-w-content rounded-item bg-surface px-1 py-tight text-caption wrap-anywhere text-text2 shadow-pop">{hint}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
