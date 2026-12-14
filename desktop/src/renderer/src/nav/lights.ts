import { createElement } from "react";
import { usePlatform } from "../platform";
import { useStore } from "../store";

/**
 * With the sidebar folded away (only the rail is left), or in the device module (no sidebar), the window
 * controls' row (the OS's traffic lights, then the fold button; App.tsx) is wider than the rail and runs
 * into the main area's bar. Where the OS draws no controls the fold button fits inside the rail's top cell.
 */
export function useLightsOverMain(): boolean {
  const platform = usePlatform();
  const folded = useStore((s) => s.tier !== "narrow" && (s.sidebar !== "docked" || s.module === "devices"));
  return platform.capabilities.insetWindowControls && folded;
}

/** The room a main-area bar leaves at its start for the controls' row when they run into it. */
export function LightsSpacer() {
  return useLightsOverMain() ? createElement("span", { className: "w-6 shrink-0", "aria-hidden": "true" }) : null;
}
