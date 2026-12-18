// Where the window turns (components §1, modules §1 “Domains”, flows §10): opening a session (the window then works in
// its domain), and the jump Back retraces. Each returns the state to set (opening a finished session also tells its hub
// it was seen); the store's actions set it and record it.

import { markSeenOnHub } from "./data/actions";
import { live } from "./data/live";
import { unscoped } from "./data/view";
import { attentionOf, branchKey, domainOfSession, groupKey, groupRowKey, markSeen, type Session } from "./shared";
import { useLayout } from "./sidebar/layout";
import { canDock, type Jump, type State } from "./state";
import { transcriptOf } from "./transcript";

/** After opening something from the list: the narrow tier turns to the page, the medium overlay goes away. */
export const afterOpen = (s: State): Partial<State> => ({ page: "detail", sidebar: s.sidebar === "overlay" ? "rail" : s.sidebar, railOpen: false });

/** In the App, opening a session that finished since it was last seen tells its hub. */
function seenOnHub(session: Session, now: string): void {
  if (live && attentionOf(session) === "done") markSeenOnHub(session.id, now > session.since ? now : session.since);
}

/** Everything a session's row is under, unfolded: its worktree, repository, and device and domain (or Pinned when pinned). */
export function unfolded(expanded: State["expanded"], session: Session, domain: string | null | undefined): State["expanded"] {
  const under = useLayout.getState().layout.pins.includes(groupKey(session)) ? ["pins"] : [`n:${session.machine}`, ...(domain ? [`d:${domain}`] : [])];
  const keys = [...(session.branch ? [`b:${branchKey(session)}`] : []), groupRowKey(session), ...under];
  return Object.fromEntries([...Object.entries(expanded), ...keys.map((key) => [key, true])]);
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
export function opening(s: State, id: string, face: "chat" | "terminal"): Partial<State> | undefined {
  const session = s.snap.sessions.find((x) => x.id === id) ?? s.snap.archived.find((x) => x.id === id);
  if (!session) return undefined;
  const active = s.snap.sessions.includes(session);
  // A plan waiting for approval opens next to the conversation on a wide window.
  const plan = active && canDock(s) && attentionOf(session) === "needs_you" && transcriptOf(session, s.lang).pending?.kind === "plan";
  const readers = { ...s.readers };
  if (s.reader) readers[s.reader.id] = s.reader;
  const returning = readers[id];
  delete readers[id];
  const domain = live ? unscoped(id)?.hub : domainOfSession(s.snap, id);
  // Another domain: the window works there now, and a device drawer of the one it leaves closes.
  const away = domain && domain !== s.domain ? { domain, drawer: null } : {};
  seenOnHub(session, s.snap.now);
  return {
    ...away,
    ...afterOpen(s),
    module: "sessions",
    readers,
    reader: returning ?? (plan ? { kind: "plan", id } : null),
    detail: { kind: "session", id, face },
    cursor: `${active ? "s" : "a"}:${id}`,
    snap: active ? markSeen(s.snap, id) : s.snap,
    ...(active ? { expanded: unfolded(s.expanded, session, domain) } : { archiveOpen: true }),
  };
}
