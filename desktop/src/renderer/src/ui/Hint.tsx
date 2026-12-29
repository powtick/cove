import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactElement, ReactNode, RefObject } from "react";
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

/**
 * What a list row says on a resting pointer anywhere on it, after `delay` (the place hint, components §1): a richer
 * tooltip anchored under `anchor`, in the same surface. The trigger element stays unfocusable; the tree keeps focus.
 */
export function HoverHint({
  delay,
  hint,
  anchor,
  disabled,
  children,
}: {
  delay: number;
  hint: ReactNode;
  anchor: RefObject<Element | null>;
  disabled: boolean;
  children: ReactElement<{ id?: string }>;
}) {
  return (
    <Tooltip.Root
      disabled={disabled}
      onOpenChange={(open, details) => {
        if (open && disabled) details.cancel();
      }}
    >
      {/* Keep the row's rowDomId so Base UI does not overwrite it and break the tree's aria-activedescendant. */}
      <Tooltip.Trigger delay={delay} id={children.props.id} render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner className="z-50" anchor={anchor} side="bottom" align="start" sideOffset={SIZE.tight} collisionPadding={SIZE["menu-gap"]}>
          <Tooltip.Popup data-place-hint="" className="flex max-w-content flex-col gap-tight rounded-item bg-surface px-1 py-tight text-caption wrap-anywhere text-text2 shadow-pop">
            {hint}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

/** What the point under the pointer stands for, over it: the caller says which one, and when. */
export function PointHint({ open, anchor, children }: { open: boolean; anchor: () => Element | null; children: ReactNode }) {
  return (
    <Tooltip.Root open={open}>
      <Tooltip.Portal>
        <Tooltip.Positioner className="pointer-events-none z-50" anchor={anchor} side="top" sideOffset={SIZE.tight} collisionPadding={SIZE["menu-gap"]}>
          <Tooltip.Popup className="point-hint flex flex-col rounded-item bg-surface px-1 py-tight text-caption wrap-anywhere text-text2 shadow-pop">{children}</Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
