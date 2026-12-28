// Which sessions the window shows now. What acts on “the session on screen” (a shortcut, what counts as being looked
// at, whose files are watched) asks here rather than reading the page's own state.

import type { State } from "./state";

/** A place in the window that shows a session. A session is in one of them at most, so its id says which. */
export interface Pane {
  readonly id: string;
  readonly face: "chat" | "terminal";
}

type View = Pick<State, "module" | "tier" | "page" | "detail">;

/** The sessions the pages hold, whether their page is the one showing or not: they stay subscribed, so coming back to them is instant. */
export function heldPanes(s: Pick<State, "detail">): readonly Pane[] {
  return s.detail.kind === "session" ? [s.detail] : [];
}

/** The sessions on screen, the main one first (in the narrow tier only while the session page shows). */
export function panesOf(s: View): readonly Pane[] {
  return s.module === "sessions" && (s.tier !== "narrow" || s.page === "detail") ? heldPanes(s) : [];
}

export const isShown = (s: View, id: string): boolean => panesOf(s).some((pane) => pane.id === id);

/** The pane the keyboard works on. */
export const currentPane = (s: View): Pane | undefined => panesOf(s)[0];
