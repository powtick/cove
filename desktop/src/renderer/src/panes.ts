// Which sessions the window shows now. What acts on “the session on screen” (a shortcut, what counts as being looked
// at, whose files are watched) asks here rather than reading a page's own state.

import { isOver, type Snapshot, topicOf, topicOfSession } from "./shared";
import { GRAPH, INBOX, type Module, type Pane, type State, TASKS, type TopicPage, type TopicView } from "./state";

export type { Pane } from "./state";

type Topics = Pick<State, "snap" | "topicPage" | "topicViews">;
type Page = Topics & Pick<State, "module">;
type View = Page & Pick<State, "tier" | "page" | "detail" | "besideFocus">;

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

/** The pages with a drawer and no session in the middle, each with its own key among the views: its module's name. */
const LISTS = [INBOX, TASKS, "plugins"] as const;
const listKey = (module: Module) => LISTS.find((key) => key === module);
const listPane = (s: Topics, key: (typeof LISTS)[number]): Pane | undefined => s.topicViews[key]?.beside ?? undefined;

/** The key the page on screen keeps its drawer under. */
export const drawerKey = (s: Page): string | undefined => listKey(s.module) ?? viewKey(s.topicPage);

/** As `topicPanes`, of the page on screen. */
export function pagePanes(s: Page): ReturnType<typeof topicPanes> {
  const key = listKey(s.module);
  return key ? { main: undefined, beside: listPane(s, key) } : topicPanes(s);
}

/** The session in the drawer of the page on screen. */
export const besideOf = (s: Page): Pane | undefined => (s.module === "topics" || listKey(s.module) ? pagePanes(s).beside : undefined);

const listed = (panes: readonly (Pane | undefined)[]): Pane[] => panes.filter((pane) => pane !== undefined);

function topicList(s: Topics): Pane[] {
  const { main, beside } = topicPanes(s);
  return listed([main, beside]);
}

/**
 * The sessions the pages hold, whether their page is the one showing or not: they stay subscribed, so coming back to
 * them is instant. One held by several pages is here once, with its terminal when either has it up.
 */
export function heldPanes(s: Topics & Pick<State, "detail">): readonly Pane[] {
  const held = new Map<string, Pane>();
  for (const pane of [...topicList(s), ...listed(LISTS.map((key) => listPane(s, key))), ...(s.detail.kind === "session" ? [s.detail] : [])]) {
    const known = held.get(pane.id);
    held.set(pane.id, known && known.face === "terminal" ? known : pane);
  }
  return [...held.values()];
}

/** Whether both states show the same place, so `panesOf` gives the same answer. */
export const samePlace = (a: View, b: View): boolean =>
  a.module === b.module && a.detail === b.detail && a.topicPage === b.topicPage && a.topicViews === b.topicViews && a.snap.topics === b.snap.topics && a.tier === b.tier && a.page === b.page;

/** The sessions on screen, the main one first (in the narrow tier only while the session page shows). */
export function panesOf(s: View): readonly Pane[] {
  // The inbox and the plugins have no page over a list: in the narrow tier their session covers them.
  if (s.module === "inbox" || s.module === "plugins") return listed([besideOf(s)]);
  if (s.tier === "narrow" && s.page !== "detail") return [];
  if (s.module === "tasks") return listed([besideOf(s)]);
  if (s.module === "topics") return topicList(s);
  return s.module === "sessions" && s.detail.kind === "session" ? [s.detail] : [];
}

export const isShown = (s: View, id: string): boolean => panesOf(s).some((pane) => pane.id === id);

/**
 * Where a session goes that is opened from the page on screen (named in a conversation, resumed or forked there): it is
 * on the topics page already (`main`, `beside`); its place is next to what that page shows (`next`); on its own topic or
 * the sessions page (`called`); or, off the topics page, on the sessions page (`alone`). The inbox, the automations and
 * the plugins page open every session in their drawer.
 */
export function placeFrom(s: Page, id: string): "main" | "beside" | "next" | "called" | "alone" {
  if (listKey(s.module)) return besideOf(s)?.id === id ? "beside" : "next";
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

/** The views with session `id`, on the page now, changed by `change`; null takes it out of the drawer. */
export function withPane(s: Page, id: string, change: (pane: Pane) => Pane | null): State["topicViews"] {
  const key = drawerKey(s);
  if (key === undefined) return s.topicViews;
  const { main, beside } = pagePanes(s);
  if (beside?.id === id) return { ...s.topicViews, [key]: { face: main?.face ?? "chat", beside: change(beside) } };
  const next = main?.id === id ? change(main) : null;
  return next ? { ...s.topicViews, [key]: { face: next.face, beside: beside ?? null } } : s.topicViews;
}

/** The views without the sessions `gone` says are no longer there. */
export function withoutPanes(views: State["topicViews"], gone: (id: string) => boolean): State["topicViews"] {
  const out = Object.entries(views).filter(([, view]) => view.beside && gone(view.beside.id));
  return out.length === 0 ? views : { ...views, ...Object.fromEntries(out.map(([key, view]) => [key, { ...view, beside: null }])) };
}

/** The topic the page falls back to: the one last looked at, else the first that goes on, in the filtered domain when there is one. */
export function firstTopic(snap: Snapshot, last: string | null, scope: string | null): TopicPage {
  const going = (snap.topics ?? []).filter((topic) => !isOver(topic) && (scope === null || topic.domain === scope));
  const topic = going.find(({ id }) => id === last) ?? going[0];
  return topic ? { kind: "topic", id: topic.id } : { kind: "none" };
}
