import { ContextMenu as Base } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import { Check, ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { SIZE } from "../shared";
import { Icon } from "./Icon";

/** Menus keep `menu-gap` away from the window's edges and flip to the other side when they do not fit (states.md §7). */
const EDGE = SIZE["menu-gap"];
/** A submenu sits on its row: its first item level with the row, its edge a padding's width over the menu's. */
const SUB_OFFSET = SIZE["menu-pad"];

export interface MenuActions {
  close(): void;
}

/**
 * Right-click (and long-press) menu drawn by us, not the OS (the look is in app.css `.menu-popup`).
 * One menu serves a whole area; `canOpen` gets the element under the pointer and decides whether
 * there is anything there to show a menu for.
 */
export function ContextMenu({
  children,
  menu,
  canOpen,
  onOpenChange,
  onClosed,
  actions,
  className = "",
}: {
  children: ReactNode;
  menu: ReactNode;
  canOpen: (target: Element | null) => boolean;
  onOpenChange?: (open: boolean) => void;
  /** After the menu has finished closing (and handed the focus back). */
  onClosed?: () => void;
  actions?: RefObject<MenuActions | null>;
  className?: string;
}) {
  return (
    <Base.Root
      actionsRef={actions as RefObject<{ close(): void; unmount(): void } | null> | undefined}
      onOpenChange={(open, details) => {
        if (open) {
          const target = details.event?.target;
          if (!canOpen(target instanceof Element ? target : null)) {
            details.cancel();
            return;
          }
        }
        onOpenChange?.(open);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) onClosed?.();
      }}
    >
      <Base.Trigger className={className}>{children}</Base.Trigger>
      <Base.Portal>
        <Base.Positioner className="z-50 outline-none" collisionPadding={EDGE}>
          <Base.Popup className={POPUP}>
            <div className="menu-scroll">{menu}</div>
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

/**
 * One menu item: a faint 14 px line icon (or an agent logo), the label, a check for the current
 * choice, its shortcut at the right end in `text3` as system menus show it (not a key cap). Highlight
 * (pointer or keyboard) is a rounded block inside the menu's padding; the text and icon brighten in
 * it. `danger` (close, delete) goes last, after a separator, in the error color.
 */
export function MenuItem({
  children,
  icon,
  mark,
  end,
  danger = false,
  checked,
  shortcut,
  disabled,
  closeOnClick = true,
  onClick,
}: {
  /** The keys that do the same, at the right end (“⌘W”). */
  shortcut?: string | undefined;
  children: ReactNode;
  icon?: LucideIcon | ReactNode;
  /** In the icon's place, a picture that keeps its own size and colors (a domain's logo). */
  mark?: ReactNode;
  /** Before the check: a status dot. */
  end?: ReactNode;
  danger?: boolean;
  /** A check at the end: the current choice. */
  checked?: boolean;
  disabled?: boolean;
  closeOnClick?: boolean;
  onClick?: () => void;
}) {
  const tone = danger ? "text-err" : "text-text";
  const lead = isIcon(icon) ? <Icon icon={icon} /> : icon;
  return (
    <Base.Item
      disabled={disabled}
      closeOnClick={closeOnClick}
      onClick={onClick}
      className={`group/item flex items-center gap-1 rounded-item px-1 outline-none select-none data-disabled:opacity-40 data-highlighted:bg-sel h-menu-item ${tone}`}
    >
      {lead && <span className={`flex size-icon shrink-0 items-center justify-center ${danger ? "" : "text-text3 group-data-highlighted/item:text-text"}`}>{lead}</span>}
      {mark}
      <span className="min-w-0 flex-1 truncate pr-1">{children}</span>
      {end}
      {shortcut && (
        <span className="shrink-0 pl-2 text-text3" data-shortcut="">
          {shortcut}
        </span>
      )}
      {checked && <Icon icon={Check} className="shrink-0 text-text2" />}
    </Base.Item>
  );
}

function isIcon(icon: unknown): icon is LucideIcon {
  return typeof icon === "function" || (typeof icon === "object" && icon !== null && "render" in icon);
}

/**
 * A row that opens a menu of its own beside it (a model's thinking efforts): the pointer resting on it or →
 * opens it, ← and Esc close it. It looks like an item, with a check when its choice is the current one and a
 * chevron at the end.
 */
export function SubMenu({
  openOnHover = true,
  label,
  icon,
  mark,
  checked,
  menu,
  onClick,
  finalFocus,
}: {
  openOnHover?: boolean;
  label: ReactNode;
  icon?: LucideIcon;
  /** In the icon's place, a picture that keeps its own size and colors. */
  mark?: ReactNode;
  checked?: boolean;
  menu: ReactNode;
  /** Clicking the row itself also chooses something (a project: its main checkout); the caller closes the menu. */
  onClick?: () => void;
  /** Where the focus goes when a pick in it shuts the menus (as `DropMenu`'s); nothing: back to its row. */
  finalFocus?: () => HTMLElement | false | null | undefined;
}) {
  return (
    <Menu.SubmenuRoot>
      <Menu.SubmenuTrigger
        openOnHover={openOnHover}
        onClick={onClick}
        className="group/item flex h-menu-item items-center gap-1 rounded-item px-1 text-text outline-none select-none data-highlighted:bg-sel data-popup-open:bg-sel"
      >
        {icon && (
          <span className="flex size-icon shrink-0 items-center justify-center text-text3 group-data-highlighted/item:text-text">
            <Icon icon={icon} />
          </span>
        )}
        {mark}
        <span className="min-w-0 flex-1 truncate pr-1">{label}</span>
        {checked && <Icon icon={Check} className="shrink-0 text-text2" />}
        <Icon icon={ChevronRight} className="shrink-0 text-text3" />
      </Menu.SubmenuTrigger>
      <Menu.Portal>
        <Menu.Positioner className="z-50 outline-none" alignOffset={-SUB_OFFSET} sideOffset={SUB_OFFSET} collisionPadding={EDGE}>
          <Menu.Popup className={POPUP} {...(finalFocus ? { finalFocus: () => finalFocus() ?? true } : {})}>
            <div className="menu-scroll">{menu}</div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.SubmenuRoot>
  );
}

export function MenuSeparator() {
  return <Base.Separator className="mx-1 my-tight h-px bg-hair" />;
}

/** Items under a small heading in `text3` (a branch list's “Remote”). */
/** Items under a caption; `mark`: a picture before it (a domain's logo). */
export function MenuGroup({ label, mark, children }: { label: string; mark?: ReactNode; children: ReactNode }) {
  return (
    <Menu.Group>
      <Menu.GroupLabel className="flex h-menu-item items-center gap-1 px-1 text-caption text-text3 select-none">
        {mark}
        <span className="min-w-0 truncate">{label}</span>
      </Menu.GroupLabel>
      {children}
    </Menu.Group>
  );
}

/** The one popup surface for context menus, title menus and every other popover. */
export const POPUP = "menu-popup flex min-w-menu flex-col rounded-menu p-menu-pad text-small text-text outline-none";

/**
 * A menu that drops from a button (title menu, new-session target chips). Same surface and items as
 * the context menu; opens below the button and flips when there is no room. Every menu is at most `min(menu-max, 50vh)` tall and scrolls inside past that.
 */
export function DropMenu({
  trigger,
  triggerRef,
  label,
  title,
  menu,
  side = "bottom",
  align = "start",
  className = "",
  disabled = false,
  actions,
  onClosed,
  onOpen,
  finalFocus,
  at,
}: {
  /** None for a menu another one leads to: it opens and closes with `at`. */
  trigger?: ReactNode;
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  label: string;
  title?: string;
  menu: ReactNode;
  side?: "bottom" | "right" | "top";
  align?: "start" | "end";
  className?: string;
  /** Out of reach (the new-session page's project while its device is offline): seen, not opened. */
  disabled?: boolean;
  /** To close it from outside (an item that is a submenu's row too). */
  actions?: RefObject<MenuActions | null>;
  /** The owner can keep focus off the trigger if closing opens an editor, or send it elsewhere (the prompt); nothing: the trigger. */
  finalFocus?: () => HTMLElement | false | null | undefined;
  /** After the menu has finished closing (and handed the focus back): start things that take the focus here. */
  onClosed?: () => void;
  /** As it opens. */
  onOpen?: () => void;
  /** Without a trigger: whether it is open, what it stands at, and what shuts it. */
  at?: { readonly open: boolean; readonly anchor: RefObject<HTMLElement | null>; readonly close: () => void };
}) {
  return (
    <Menu.Root
      {...(at && { open: at.open })}
      onOpenChange={(open) => {
        if (open) onOpen?.();
        else at?.close();
      }}
      actionsRef={actions as RefObject<{ close(): void; unmount(): void } | null> | undefined}
      onOpenChangeComplete={(open) => {
        if (!open) onClosed?.();
      }}
    >
      {trigger !== undefined && (
        <Menu.Trigger ref={triggerRef} aria-label={label} title={title} disabled={disabled} className={`no-drag outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${className}`}>
          {trigger}
        </Menu.Trigger>
      )}
      <Menu.Portal>
        <Menu.Positioner className="z-50 outline-none" side={side} align={align} sideOffset={4} collisionPadding={EDGE} anchor={at?.anchor}>
          <Menu.Popup className={POPUP} {...(at && { "aria-label": label })} {...(finalFocus ? { finalFocus: () => finalFocus() ?? true } : {})}>
            <div className="menu-scroll">{menu}</div>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
