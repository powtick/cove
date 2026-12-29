// How the window's width is shared out: the rail, the sidebar, a session with its right panel, or a page with a session next to it.

import { besideOf, panesOf } from "./panes";
import { SIZE } from "./shared";
import { hasSidebar, type SidebarMode, type State } from "./state";

type Panes = Parameters<typeof panesOf>[0];
export type Layout = Panes & Pick<State, "frameWidth" | "sidebar" | "sidebarWidth" | "sidebarCalled" | "besideWidth">;

/** The least width of a session next to another. */
const LEAST = SIZE["content-drag-min"];
/** The least the relation graph keeps next to a session. */
const LEAST_GRAPH = SIZE["graph-min"];
/** And the least an automation does: its form keeps its lines, so nothing in it moves down as the drawer opens. */
const LEAST_TASK = SIZE["content-min"];

/** A session is in the drawer of the topics or the automations page. */
export const hasBeside = (s: Panes): boolean => besideOf(s) !== undefined && panesOf(s).length > 0;

/** What the drawer leaves the page under it at least. */
const leastUnder = (s: Panes) => (s.module === "tasks" ? LEAST_TASK : s.module === "topics" && s.topicPage.kind === "graph" ? LEAST_GRAPH : LEAST);

/** Too narrow for the sidebar and two sessions next to each other: the sidebar gives way while the drawer is open. */
const squeezed = (s: Layout): boolean => s.tier !== "narrow" && hasSidebar(s.module) && s.sidebar === "docked" && hasBeside(s) && s.frameWidth - SIZE.rail - s.sidebarWidth < leastUnder(s) + LEAST;

/** The sidebar as it shows now. */
export function sidebarOf(s: Layout): SidebarMode {
  if (!squeezed(s)) return s.sidebar;
  return s.sidebarCalled ? "overlay" : "rail";
}

/** Folds the sidebar away or brings it back, whichever way it shows now. */
export function toggledSidebar(s: Layout): Partial<State> {
  if (squeezed(s)) return { sidebarCalled: !s.sidebarCalled };
  if (s.tier === "wide") return { sidebar: s.sidebar === "docked" ? "rail" : "docked" };
  return { sidebar: s.sidebar === "overlay" ? "rail" : "overlay" };
}

/** The sidebar called over the main area goes away; a docked one stays. */
export const uncalled = (s: Pick<State, "sidebar">): Pick<State, "sidebar" | "sidebarCalled"> => ({ sidebar: s.sidebar === "overlay" ? "rail" : s.sidebar, sidebarCalled: false });

function roomBeside(s: Layout, sidebarWidth: number) {
  if (s.tier === "narrow") return s.frameWidth;
  return s.frameWidth - SIZE.rail - (hasSidebar(s.module) && sidebarOf(s) === "docked" ? sidebarWidth : 0);
}

/** Detail-area width left beside the rail and docked sidebar (used to clamp the right panel's dragged width). */
export const sessionRoom = (s: Layout) => roomBeside(s, s.sidebarWidth);

/**
 * Whether the right panel can dock beside the conversation: the window fits the rail, a docked
 * sidebar up to its default width (a wider dragged sidebar shrinks the conversation instead of
 * switching the panel to full page), `reader`, and `content-min`. A narrower or folded sidebar
 * still counts at its actual width.
 */
export const canDock = (s: Layout) => roomBeside(s, Math.min(s.sidebarWidth, SIZE.sidebar)) >= SIZE.reader + SIZE["content-min"];

/** The drawer's width and how far it can be dragged; `over`: both do not fit, it covers the page under it. */
export function besideRoom(s: Layout): { readonly width: number; readonly max: number; readonly over: boolean } {
  const room = sessionRoom(s);
  const over = room < leastUnder(s) + LEAST;
  const max = over ? room : room - leastUnder(s);
  return { width: Math.round(Math.min(max, Math.max(LEAST, s.besideWidth ?? room / 2))), max, over };
}

/** The width session `id` has. */
export function roomFor(s: Layout, id: string): number {
  const room = sessionRoom(s);
  if (!hasBeside(s)) return room;
  const { width, over } = besideRoom(s);
  return besideOf(s)?.id === id ? width : over ? room : room - width;
}

/** Whether a right panel fits next to the conversation of session `id`. Next to another session it covers its own instead: there is never a third column. */
export const docksIn = (s: Layout): boolean => !hasBeside(s) && canDock(s);
