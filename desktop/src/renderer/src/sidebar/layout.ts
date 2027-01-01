import { create } from "zustand";
import { emptyLayout, LAYOUT_STORE, type Layout, moveItem, parseLayout, togglePin } from "../shared";

/*
 * This window's topic and session list order and pins (components §1 “Order and pins”). Kept in the renderer's
 * `localStorage` only: never sent to a hub, never shared between devices or domains.
 */

function read(): Layout {
  try {
    const raw = localStorage.getItem(LAYOUT_STORE);
    return raw ? parseLayout(JSON.parse(raw)) : emptyLayout();
  } catch {
    return emptyLayout();
  }
}

function write(layout: Layout): void {
  try {
    localStorage.setItem(LAYOUT_STORE, JSON.stringify(layout));
  } catch {
    // A full or unavailable storage keeps this run's order in memory only.
  }
}

interface LayoutStore {
  layout: Layout;
  /** Moves one item among its visible siblings (`sortableOf`); nothing when it would not move. */
  move(key: string, all: readonly string[], visible: readonly string[], from: number, to: number): boolean;
  togglePin(group: string): void;
}

export const useLayout = create<LayoutStore>()((set, get) => ({
  layout: read(),
  move: (key, all, visible, from, to) => {
    const next = moveItem(get().layout, key, all, visible, from, to);
    if (!next) return false;
    write(next);
    set({ layout: next });
    return true;
  },
  togglePin: (group) => {
    const next = togglePin(get().layout, group);
    write(next);
    set({ layout: next });
  },
}));

// Another window of this app changed the order: follow it.
window.addEventListener("storage", (e) => {
  if (e.key === LAYOUT_STORE) useLayout.setState({ layout: read() });
});
