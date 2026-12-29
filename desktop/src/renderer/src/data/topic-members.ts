// The closed sessions of the topics looked at. The session list has only open ones, and the archive comes in pages:
// a topic's are read when it opens, and again each time its domain's link is back. One that closes later is pushed.

import type { CoveSession } from "@cove/backend/ops";
import { create } from "zustand";
import { runDetached } from "../../../shared/detached";
import type { HubDataRuntime } from "./hub";
import { listTopicSessions } from "./topic-ops";
import { unscoped } from "./view";

interface Members {
  /** By topic key. */
  readonly read: Readonly<Record<string, readonly CoveSession[]>>;
  /** The topics whose closed sessions are wanted: the one on screen, or every one the graph shows with them. */
  readonly wanted: readonly string[];
}

export const useTopicMembers = create<Members>()(() => ({ read: {}, wanted: [] }));

export function wantTopicMembers(topics: readonly string[]): void {
  if (useTopicMembers.getState().wanted.join() !== topics.join()) useTopicMembers.setState({ wanted: topics });
}

/** The archived sessions read, by hub. */
export function closedMembers(read: Members["read"]): [string, CoveSession[]][] {
  return Object.entries(read).flatMap(([key, sessions]) => {
    const hub = unscoped(key)?.hub;
    return hub === undefined ? [] : [[hub, sessions.filter((s) => s.archived_at !== undefined)]];
  });
}

/** Reads what is wanted and not read yet on the current link. */
export function followTopicMembers(runtime: HubDataRuntime): () => void {
  let done: ReadonlySet<string> = new Set();
  const follow = () => {
    const { domains } = runtime.store.getState();
    const want = new Set(useTopicMembers.getState().wanted.filter((key) => domains[unscoped(key)?.hub ?? ""]?.ready));
    for (const key of want) if (!done.has(key)) runDetached("topic.sessions", read(runtime, key));
    done = want;
  };
  follow();
  const offWanted = useTopicMembers.subscribe(follow);
  const offHub = runtime.store.subscribe(follow);
  return () => {
    offWanted();
    offHub();
  };
}

async function read(runtime: HubDataRuntime, key: string): Promise<void> {
  const sessions = await listTopicSessions(runtime, key);
  useTopicMembers.setState((s) => ({ read: { ...s.read, [key]: sessions } }));
}

/** The window let go of a domain: what was read of it goes too. */
export function clearDomainTopics(hubId: string): void {
  const keep = (key: string) => unscoped(key)?.hub !== hubId;
  useTopicMembers.setState((s) => ({ read: Object.fromEntries(Object.entries(s.read).filter(([key]) => keep(key))), wanted: s.wanted.filter(keep) }));
}
