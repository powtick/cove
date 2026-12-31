import { ChevronRight } from "lucide-react";
import { Icon } from "../ui/Icon";

/** The whole row presses; what else is on it sits above. */
export function DisclosureButton({ label, open, onClick }: { label: string; open: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-label={label} aria-expanded={open} onClick={onClick} className="absolute inset-0 rounded-row outline-none focus-visible:inset-ring focus-visible:inset-ring-ring" />
  );
}

export function Chevron({ open }: { open: boolean }) {
  return <Icon icon={ChevronRight} className={`pointer-events-none size-icon-sm shrink-0 text-text3 ${open ? "rotate-90" : ""}`} />;
}
