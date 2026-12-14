import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";

/** How a sidebar is shown: beside the main area, called over it, or as the whole window's page. */
export type SidebarVariant = "docked" | "overlay" | "page";

/**
 * A sidebar's first row: its title on the left, its own control on the right. In the one-column layout
 * it is the page's top bar, and starts with the button that calls the rail. Every module's sidebar
 * (sessions, tasks, settings) begins with this, so it lives apart from any one of them.
 */
export function SidebarHead({ variant, children }: { variant: SidebarVariant; children: ReactNode }) {
  const t = useT();
  const setRailOpen = useStore((s) => s.setRailOpen);
  const page = variant === "page";
  return (
    <div className={`flex shrink-0 items-center gap-1 px-1 ${page ? "drag h-bar" : "pb-1"}`}>
      {page && <IconButton icon={Menu} label={t("nav.openRail")} onClick={() => setRailOpen(true)} />}
      {children}
    </div>
  );
}
