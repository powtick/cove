import { Popover } from "@base-ui/react/popover";
import { type KeyboardEvent, type ReactElement, type ReactNode, type RefObject, useRef } from "react";
import { SIZE } from "../shared";
import { POPUP } from "./ContextMenu";

/** Menu surface with a scrollable drill-in detail. Escape backs up one level first. */
export function DetailPopover({
  popup,
  trigger,
  open,
  label,
  onOpen,
  close,
  back,
  onKeyDown,
  restoreFocus,
  initialFocus,
  children,
}: {
  popup: RefObject<HTMLDivElement | null>;
  trigger: ReactElement | null;
  open: boolean;
  label: string;
  onOpen: () => void;
  close: () => void;
  back: (() => void) | undefined;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  restoreFocus: () => boolean;
  initialFocus: () => HTMLElement | boolean;
  children: ReactNode;
}) {
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next, event) => {
        if (next) onOpen();
        else if (event.reason === "escape-key" && back) {
          event.cancel();
          back();
        } else close();
      }}
    >
      {trigger ? <Popover.Trigger render={trigger} /> : <span ref={anchor} aria-hidden="true" />}
      <Popover.Portal>
        <Popover.Positioner anchor={trigger ? undefined : anchor} className="z-50 outline-none" align="start" side="top" sideOffset={SIZE["menu-gap"]} collisionPadding={SIZE["menu-gap"]}>
          <Popover.Popup ref={popup} data-bg-pop="" aria-label={label} className={`${POPUP} work-popup w-reader`} initialFocus={initialFocus} finalFocus={restoreFocus} onKeyDown={onKeyDown}>
            {children}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
