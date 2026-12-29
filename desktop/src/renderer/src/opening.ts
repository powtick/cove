// Where the window turns (components §1, modules §1 “Domains”, flows §10): opening a session (the window then works in
// its domain), and the jump Back retraces. Each returns the state to set (opening a finished session also tells its hub
// it was seen); the store's actions set it and record it.

import { markSeenOnHub } from "./data/actions";
import { live } from "./data/live";
import { unscoped } from "./data/view";
import { topicPanes, viewKey } from "./panes";
import { canDock, uncalled } from "./room";
import { attentionOf, domainOfSession, markSeen, navigation, rowsAbove, type Session, type Snapshot, topicOf } from "./shared";
import { useLayout } from "./sidebar/layout";
import type { Face, Jump, State } from "./state";
import { transcriptOf } from "./transcript";

/** After opening something from the list: the narrow tier turns to the page, the medium overlay goes away. */
export const afterOpen = (s: State): Partial<State> => ({ page: "detail", ...uncalled(s), railOpen: false });

/** In the App, opening a session that finished since it was last seen tells its hub. */
function seenOnHub(session: Session, now: string): void {
  if (live && attentionOf(session) === "done") markSeenOnHub(session.id, now > session.since ? now : session.since);
}

const sessionIn = (s: Pick<State, "snap">, id: string) => s.snap.sessions.find((x) => x.id === id) ?? s.snap.archived.find((x) => x.id === id);

const domainOf = (s: Pick<State, "snap">, id: string) => (live ? unscoped(id)?.hub : domainOfSession(s.snap, id));

/** Another domain: the window works there now, and a device drawer of the one it leaves closes. */
const workingIn = (s: Pick<State, "domain">, domain: string | null | undefined): Partial<State> => (domain && domain !== s.domain ? { domain, drawer: null } : {});

/** Everything a session's row is under, unfolded: its worktree, repository and device (or Pinned), the session that sent it out, or the ones in topics. */
export function unfolded({ expanded }: Pick<State, "expanded">, snap: Snapshot, id: string): State["expanded"] {
  const above = rowsAbove(navigation(snap, useLayout.getState().layout), id);
  return { ...expanded, ...Object.fromEntries(above.map((key) => [key, true])) };
}

/** The jump Back retraces now: the latest one, while the session it opened is the one on screen. */
export function activeJump(s: Pick<State, "trail" | "detail" | "module">): Jump | undefined {
  const top = s.trail.at(-1);
  return top && s.module === "sessions" && s.detail.kind === "session" && s.detail.id === top.to ? top : undefined;
}

/**
 * The window turned to session `id` (components §1): its row is the current one and its repository, device and domain
 * (or, closed, the archive) open; seen. The window works in its domain from then on.
 */
export function opening(s: State, id: string, face: Face): Partial<State> | undefined {
  const session = sessionIn(s, id);
  if (!session) return undefined;
  const active = s.snap.sessions.includes(session);
  // A plan waiting for approval opens next to the conversation on a wide window.
  const plan = active && canDock(s) && attentionOf(session) === "needs_you" && transcriptOf(session, s.lang).pending?.kind === "plan";
  const domain = domainOf(s, id);
  seenOnHub(session, s.snap.now);
  return {
    ...workingIn(s, domain),
    ...afterOpen(s),
    module: "sessions",
    readers: plan && !s.readers[id] ? { ...s.readers, [id]: { kind: "plan", id } } : s.readers,
    detail: { kind: "session", id, face },
    cursor: `${active ? "s" : "a"}:${id}`,
    snap: active ? markSeen(s.snap, id) : s.snap,
    ...(active ? { expanded: unfolded(s, s.snap, id) } : { archiveOpen: true }),
  };
}

/** The snapshot once session `id` is looked at: seen, here and on its hub. */
function looked(s: State, id: string): State["snap"] {
  const session = s.snap.sessions.find((x) => x.id === id);
  if (!session) return s.snap;
  seenOnHub(session, s.snap.now);
  return markSeen(s.snap, id);
}

/**
 * The window turned to a topic (topics §3): its main session in the middle, and in the drawer `beside` (the main one:
 * nothing), else what was there when it was left.
 */
export function openingTopic(s: State, id: string, beside?: string, face: Face = "chat"): Partial<State> | undefined {
  const topic = topicOf(s.snap, id);
  if (!topic) return undefined;
  const left = s.topicViews[id] ?? { face: "chat", beside: null };
  const asked = beside === undefined ? undefined : beside === topic.main ? { face, beside: null } : { face: left.face, beside: { id: beside, face } };
  const view = asked ?? left;
  const snap = looked(s, topic.main);
  return {
    ...workingIn(s, topic.domain),
    ...afterOpen(s),
    module: "topics",
    topicPage: { kind: "topic", id },
    topicViews: { ...s.topicViews, [id]: view },
    besideFocus: asked?.beside !== undefined && asked.beside !== null,
    snap: view.beside ? looked({ ...s, snap }, view.beside.id) : snap,
  };
}

/** A session next to what the page shows; the one in the middle of a topic stays there alone. */
export function openingBeside(s: State, id: string, face: Face): Partial<State> | undefined {
  if (s.module === "inbox") {
    return sessionIn(s, id) && { ...workingIn(s, domainOf(s, id)), ...afterOpen(s), inboxPane: { id, face }, besideFocus: true, snap: looked(s, id) };
  }
  const key = viewKey(s.topicPage);
  if (key === undefined || !sessionIn(s, id)) return undefined;
  const { main } = topicPanes(s);
  const middle = main?.id === id;
  return {
    ...workingIn(s, domainOf(s, id)),
    ...afterOpen(s),
    topicViews: { ...s.topicViews, [key]: { face: main?.face ?? "chat", beside: middle ? null : { id, face } } },
    besideFocus: !middle,
    snap: looked(s, id),
  };
}
