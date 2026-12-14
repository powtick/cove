import { type Drawer, useStore } from "../store";

/*
 * Leaving the drawer a layer at a time (modules §4“desktop”, flows “Key handling”): Esc, ⌘[ and the “‹” take a
 * second layer back to the first, the first closes it; the focus goes back to what opened that layer.
 */

/** Where the focus lands when `drawer` closes: its card, or the button that opened it. */
function openerOf(drawer: Drawer): string {
  if (drawer.kind === "card") return `[data-card="${drawer.role}:${drawer.id}"]`;
  if (drawer.kind === "addNode") return "[data-column-add='node'] button";
  if (drawer.kind === "pairClient") return "[data-column-add='client'] button";
  // Join Domain is on the page with one domain and in the rail's domain mark menu with several: whichever is there.
  return "[data-join-domain] button, button:has([data-domain-mark='rail'])";
}

const focusSoon = (selector: string) => requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus());

/** One layer back; false when the device module has no drawer open. */
export function drawerBack(): boolean {
  const s = useStore.getState();
  const d = s.drawer;
  if (s.module !== "devices" || !d) return false;
  if (d.kind === "card" && d.page) {
    s.openDrawer({ kind: "card", role: d.role, id: d.id });
    focusSoon(`[data-category="${d.page}"]`);
    return true;
  }
  s.openDrawer(null);
  focusSoon(openerOf(d));
  return true;
}
