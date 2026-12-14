import type { LucideIcon } from "lucide-react";
import { ICON_STROKE } from "../shared";

/** Line icons: one stroke width, size-icon unless the class gives another size, colored by the text color. */
export function Icon({ icon: Glyph, className = "" }: { icon: LucideIcon; className?: string }) {
  return <Glyph className={`${className.includes("size-") ? "" : "size-icon"} shrink-0 ${className}`} strokeWidth={ICON_STROKE} aria-hidden="true" />;
}
