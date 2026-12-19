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

/**
 * The ground of the rail's top cell, under the start of the controls' row. Beside a sidebar (docked, or called
 * over the main area) it is the rail's own `side`, as the sidebar's top is. With no sidebar the row runs on into
 * the main area's bar, so the cell takes the main area's ground (the conversation's `win`, a module page's
 * `canvas`; foundations "Module page backing") and the lights sit on one surface instead of across the rail's edge.
 */
export function useRailTopGround(): string {
  const over = useLightsOverMain();
  const bare = useStore((s) => s.sidebar === "rail" || s.module === "devices");
  const page = useStore((s) => s.module !== "sessions");
  if (!over || !bare) return "";
  return page ? "bg-canvas" : "bg-win";
}

/** The room a main-area bar leaves at its start for the controls' row when they run into it. */
export function LightsSpacer() {
  return useLightsOverMain() ? createElement("span", { className: "w-6 shrink-0", "aria-hidden": "true" }) : null;
}
