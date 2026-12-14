import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Icon } from "../ui/Icon";

/**
 * A navigation row at the top of the sidebar (New Session, Scheduled Tasks) and in the settings navigation: the
 * session rows' height and type, but an icon in place of a logo and no time at the end, so it reads
 * as a place to go rather than a session. The page on screen has the selected fill.
 */
export function NavRow({ icon, label, selected, onClick, end }: { icon: LucideIcon; label: string; selected: boolean; onClick: () => void; end?: ReactNode }) {
  return (
    <button
      type="button"
      aria-current={selected ? "page" : undefined}
      onClick={onClick}
      className={`no-drag pressable mx-1 flex h-row items-center gap-1 rounded-row px-1 text-base text-text outline-none focus-visible:inset-ring focus-visible:inset-ring-ring ${selected ? "bg-sel" : "hover:bg-fill"}`}
    >
      <Icon icon={icon} className="text-text2" />
      <span className="min-w-0 flex-1 truncate text-left">{label}</span>
      {end}
    </button>
  );
}
