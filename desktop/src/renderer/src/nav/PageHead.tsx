import { Menu } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";

/** The page's name on the column's own edge, clear of the window controls, and what is done from here. */
export function PageHead({ title, children }: { title: string; children: ReactNode }) {
  const t = useT();
  const narrow = useStore((s) => s.tier === "narrow");
  return (
    <header className="page-head drag flex h-bar shrink-0 items-center gap-1">
      {narrow && <IconButton icon={Menu} label={t("nav.openRail")} onClick={() => useStore.getState().setRailOpen(true)} />}
      <div className="page-column flex min-w-0 items-center gap-1">
        <h1 className="m-0 min-w-0 flex-1 truncate px-1 text-title text-text">{title}</h1>
        {children}
      </div>
    </header>
  );
}
