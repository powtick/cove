// Which sessions the window shows now. What acts on “the session on screen” (a shortcut, what counts as being looked
// at, whose files are watched) asks here rather than reading a page's own state.

import { isOver, type Snapshot, topicOf, topicOfSession } from "./shared";
import { GRAPH, type Pane, type State, type TopicPage, type TopicView } from "./state";

export type { Pane } from "./state";

type Topics = Pick<State, "snap" | "topicPage" | "topicViews">;
type Beside = Topics & Pick<State, "module" | "inboxPane">;
type View = Beside & Pick<State, "tier" | "page" | "detail" | "besideFocus">;

const FRESH: TopicView = { face: "chat", beside: null };

/** The key the topics page keeps its view under now, if it shows sessions. */
export const viewKey = (page: TopicPage): string | undefined => (page.kind === "topic" ? page.id : page.kind === "graph" ? GRAPH : undefined);

/** The topics page's sessions: a topic's main one in the middle, and the one in the drawer. The main one is never in the drawer. */
export function topicPanes(s: Topics): { readonly main: Pane | undefined; readonly beside: Pane | undefined } {
  const key = viewKey(s.topicPage);
  if (key === undefined) return { main: undefined, beside: undefined };
  const { face, beside } = s.topicViews[key] ?? FRESH;
  const topic = topicOf(s.snap, key);
  const main = topic && { id: topic.main, face };
  return { main, beside: beside && beside.id !== main?.id ? beside : undefined };
}

/** The session in the drawer of the page on screen. */
export function besidePane(s: Beside): Pane | undefined {
  if (s.module === "topics") return topicPanes(s).beside;
  return s.module === "inbox" ? (s.inboxPane ?? undefined) : undefined;
}

const listed = (panes: readonly (Pane | undefined)[]): Pane[] => panes.filter((pane) => pane !== undefined);

function topicList(s: Topics): Pane[] {
  const { main, beside } = topicPanes(s);
  return listed([main, beside]);
}

/**
 * The sessions the pages hold, whether their page is the one showing or not: they stay subscribed, so coming back to
 * them is instant. One held by several pages is here once, with its terminal when either has it up.
 */
export function heldPanes(s: Topics & Pick<State, "detail" | "inboxPane">): readonly Pane[] {
  const held = new Map<string, Pane>();
  for (const pane of [...topicList(s), ...listed([s.inboxPane ?? undefined, s.detail.kind === "session" ? s.detail : undefined])]) {
    const known = held.get(pane.id);
    held.set(pane.id, known && known.face === "terminal" ? known : pane);
  }
  return [...held.values()];
}

/** Whether both states show the same place, so `panesOf` gives the same answer. */
export const samePlace = (a: View, b: View): boolean =>
  a.module === b.module &&
  a.detail === b.detail &&
  a.topicPage === b.topicPage &&
  a.topicViews === b.topicViews &&
  a.inboxPane === b.inboxPane &&
  a.snap.topics === b.snap.topics &&
  a.tier === b.tier &&
  a.page === b.page;

/** The sessions on screen, the main one first (in the narrow tier only while the session page shows). */
export function panesOf(s: View): readonly Pane[] {
  if (s.tier === "narrow" && s.page !== "detail") return [];
  if (s.module === "topics") return topicList(s);
  if (s.module === "inbox") return listed([besidePane(s)]);
  return s.module === "sessions" && s.detail.kind === "session" ? [s.detail] : [];
}

export const isShown = (s: View, id: string): boolean => panesOf(s).some((pane) => pane.id === id);

/**
 * Where a session goes that is opened from the page on screen (named in a conversation, resumed or forked there): it is
 * there already (`main`, `beside`); its place is next to what that page shows (`next`); on its own topic or the sessions
 * page (`called`); or, from a page without a drawer, on the sessions page (`alone`).
 */
export function placeFrom(s: Beside, id: string): "main" | "beside" | "next" | "called" | "alone" {
  if (s.module === "inbox") return s.inboxPane?.id === id ? "beside" : "next";
  if (s.module !== "topics") return "alone";
  const { main, beside } = topicPanes(s);
  if (id === main?.id) return "main";
  if (id === beside?.id) return "beside";
  const key = viewKey(s.topicPage);
  const topic = topicOfSession(s.snap, id)?.id;
  return topic !== undefined && (key === GRAPH || key === topic) ? "next" : "called";
}

/** The pane the keyboard works on. */
export function currentPane(s: View): Pane | undefined {
  const panes = panesOf(s);
  return s.besideFocus ? panes.at(-1) : panes[0];
}

/** The page on screen with its session `id` changed by `change`; null takes it out of the drawer. */
export function withPane(s: Beside, id: string, change: (pane: Pane) => Pane | null): Partial<Pick<State, "topicViews" | "inboxPane">> {
  if (s.module === "inbox") return s.inboxPane?.id === id ? { inboxPane: change(s.inboxPane) } : {};
  return { topicViews: withTopicPane(s, id, change) };
}

function withTopicPane(s: Topics, id: string, change: (pane: Pane) => Pane | null): State["topicViews"] {
  const key = viewKey(s.topicPage);
  if (key === undefined) return s.topicViews;
  const { main, beside } = topicPanes(s);
  if (beside?.id === id) return { ...s.topicViews, [key]: { face: main?.face ?? "chat", beside: change(beside) } };
  const next = main?.id === id ? change(main) : null;
  return next ? { ...s.topicViews, [key]: { face: next.face, beside: beside ?? null } } : s.topicViews;
}

/** The views without the sessions `gone` says are no longer there. */
export function withoutPanes(views: State["topicViews"], gone: (id: string) => boolean): State["topicViews"] {
  const out = Object.entries(views).filter(([, view]) => view.beside && gone(view.beside.id));
  return out.length === 0 ? views : { ...views, ...Object.fromEntries(out.map(([key, view]) => [key, { ...view, beside: null }])) };
}

/** The drawers without a session that closed. */
export const withoutSession = (s: Pick<State, "topicViews" | "inboxPane">, id: string): Pick<State, "topicViews" | "inboxPane"> => ({
  topicViews: withoutPanes(s.topicViews, (gone) => gone === id),
  inboxPane: s.inboxPane?.id === id ? null : s.inboxPane,
});

/** The topic the page falls back to: the one last looked at, else the first that goes on, in the filtered domain when there is one. */
export function firstTopic(snap: Snapshot, last: string | null, scope: string | null): TopicPage {
  const going = (snap.topics ?? []).filter((topic) => !isOver(topic) && (scope === null || topic.domain === scope));
  const topic = going.find(({ id }) => id === last) ?? going[0];
  return topic ? { kind: "topic", id: topic.id } : { kind: "none" };
}
