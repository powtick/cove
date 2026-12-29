import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { HoverActions } from "../sidebar/Rows";
import { Icon } from "../ui/Icon";

/* What the topics' rows, the dispatch tree's and the automations' share. A row that can take the focus has `data-row`. */

/** A row's end: its state, in a box as wide as the session rows', giving way to “…” under the pointer. */
export const RowEnd = ({ children }: { children: ReactNode }) => <span className="flex min-w-spin shrink-0 items-center justify-center group-hover/row:invisible">{children}</span>;

export const RowActions = () => (
  <span className="absolute right-1 flex">
    <HoverActions />
  </span>
);

/** Rows put away under their name and number, unfolded on a press. */
export function Fold({ icon, name, count, open, onToggle, children }: { icon: LucideIcon; name: string; count: number; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <>
      <button
        type="button"
        data-row=""
        aria-expanded={open}
        onClick={onToggle}
        className="mx-1 flex h-row items-center gap-1 rounded-row px-1 text-base text-text2 outline-none hover:bg-fill focus-visible:inset-ring focus-visible:inset-ring-ring"
      >
        <Icon icon={icon} className="text-text3" />
        <span>{name}</span>
        <span className="text-small text-text3 tabular-nums">{count}</span>
        <Icon icon={ChevronRight} className={`size-icon-sm text-text3 ${open ? "rotate-90" : ""}`} />
      </button>
      {open && children}
    </>
  );
}
