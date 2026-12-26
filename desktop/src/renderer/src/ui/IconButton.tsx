import type { LucideIcon } from "lucide-react";
import { Icon } from "./Icon";

/**
 * A square icon-only button (28 on desktop, 44 in the one-column layout); the tooltip is its name. `small`: the
 * actions under a message. `pressed`: a toggle, `sel` underneath while it is on (the title bar's “Files”).
 */
export function IconButton({
  icon,
  label,
  small = false,
  disabled,
  pressed,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  small?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  onClick: () => void;
}) {
  const tone = pressed ? "bg-sel text-text" : `${small ? "text-text3" : "text-text2"} enabled:hover:bg-fill enabled:hover:text-text`;
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      title={label}
      onClick={onClick}
      className={`no-drag pressable flex ${small ? "size-act" : "size-hit"} ${tone} shrink-0 items-center justify-center rounded-item outline-none focus-visible:inset-ring focus-visible:inset-ring-ring disabled:opacity-40`}
    >
      <Icon icon={icon} className={small ? "size-icon-sm" : ""} />
    </button>
  );
}
