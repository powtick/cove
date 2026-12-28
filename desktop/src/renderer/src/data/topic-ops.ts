// What the App asks a hub about topics (docs/architecture/topics.md). Takes `HubDataRuntime` explicitly so unit tests
// drive every operation in process against MockHub. Opening a session for a topic is create-ops.ts.

import type { CoveSession } from "@cove/backend/ops";
import { call, PAGE_LIMIT } from "./cove";
import type { HubDataRuntime } from "./hub";
import { readyLinkFor } from "./session-actions";
import { scoped } from "./view";

/** Every session of a topic, closed ones too, page after page: the session list has only the open ones. */
export async function listTopicSessions(runtime: HubDataRuntime, key: string, limit = PAGE_LIMIT): Promise<CoveSession[]> {
  const { id, link } = readyLinkFor(runtime, key);
  const all: CoveSession[] = [];
  let after: string | undefined;
  do {
    const page = await call(link, "session/list", { topic: id, include_archived: true, limit, ...(after === undefined ? {} : { after }) });
    all.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return all;
}

/** Makes a topic of a session with all it sent out; returns the topic's key. */
export async function makeTopicOp(runtime: HubDataRuntime, session: string, name: string): Promise<string> {
  const { hubId, id, link } = readyLinkFor(runtime, session);
  const { topic } = await call(link, "topic/create", { session: id, name });
  return scoped(hubId, topic.id);
}

export async function renameTopicOp(runtime: HubDataRuntime, key: string, name: string, version: number): Promise<void> {
  const { id, link } = readyLinkFor(runtime, key);
  await call(link, "topic/rename", { topic: id, name, version });
}

export async function dissolveTopicOp(runtime: HubDataRuntime, key: string, closeSessions: boolean): Promise<void> {
  const { id, link } = readyLinkFor(runtime, key);
  await call(link, "topic/dissolve", { topic: id, close_sessions: closeSessions });
}
