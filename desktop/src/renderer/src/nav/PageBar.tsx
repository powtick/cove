import { ChevronLeft, Menu } from "lucide-react";
import type { ReactNode } from "react";
import { useT } from "../i18n";
import { useStore } from "../store";
import { IconButton } from "../ui/IconButton";
import { LightsSpacer } from "./lights";

/**
 * A main-area page's top bar: it moves the window; with the sidebar folded the window controls and the
 * fold button run into it (then its content starts after them). One column: back, or with nothing to
 * go back to, the button that calls the rail. The tasks and the settings pages both start with this,
 * so it lives apart from either.
 */
export function PageBar({ children, back }: { children?: ReactNode; back?: (() => void) | undefined }) {
  const t = useT();
  const narrow = useStore((s) => s.tier === "narrow");
  const setRailOpen = useStore((s) => s.setRailOpen);
  return (
    <header className="drag flex h-bar shrink-0 items-center gap-1 px-2">
      <LightsSpacer />
      {back ? <IconButton icon={ChevronLeft} label={t("detail.back")} onClick={back} /> : narrow && <IconButton icon={Menu} label={t("nav.openRail")} onClick={() => setRailOpen(true)} />}
      {children}
    </header>
  );
}
