import { createElement } from "react";
import { usePlatform } from "../platform";
import { sidebarOf } from "../room";
import { hasSidebar, useStore } from "../store";

/**
 * With the sidebar folded away (only the rail is left), or in a module without one, the window
 * controls' row (the OS's traffic lights, then the fold button; App.tsx) is wider than the rail and runs
 * into the main area's bar. Where the OS draws no controls the fold button fits inside the rail's top cell.
 */
export function useLightsOverMain(): boolean {
  const platform = usePlatform();
  const folded = useStore((s) => s.tier !== "narrow" && (sidebarOf(s) !== "docked" || !hasSidebar(s.module)));
  return platform.capabilities.insetWindowControls && folded;
}

/**
 * The icon rail's ground. Beside a sidebar (docked, or called over the main area) it is `side`, one column with the
 * sidebar. With no sidebar beside it (folded away, or a module without one) the controls' row runs on into the main
 * area's bar, and the rail takes the main area's own ground (the conversation's `win`, a module page's `canvas`;
 * foundations "Module page backing"), parted from it only by its hairline: the lights sit on one surface, and no
 * grey block hangs under the row. The rail called over a narrow window stays `side`.
 */
export function useRailGround(): string {
  const bare = useStore((s) => s.tier !== "narrow" && (sidebarOf(s) === "rail" || !hasSidebar(s.module)));
  const page = useStore((s) => s.module !== "sessions" && s.module !== "topics");
  if (!bare) return "side-panel";
  return page ? "bg-canvas" : "bg-win";
}

/** The room a main-area bar leaves at its start for the controls' row when they run into it. */
export function LightsSpacer() {
  return useLightsOverMain() ? createElement("span", { className: "w-6 shrink-0", "aria-hidden": "true" }) : null;
}
