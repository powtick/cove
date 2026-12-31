// What waits for the person as the inbox page draws it (design/fixtures/inbox.js), and the marks a hub takes
// (docs/architecture/inbox.md §4). Answers and replies go the way they always do.

import type { InboxEntry } from "@cove/backend/ops";
import { agentOf } from "../../../shared/agents";
import type { Matter } from "../shared";
import { call } from "./cove";
import type { HubData, HubDataRuntime } from "./hub";
import { readyLinkFor } from "./session-actions";
import { scoped } from "./view";

const KINDS: readonly Matter["kind"][] = ["pending", "error", "done"];

function entryOf(hubId: string, entry: InboxEntry): Matter {
  const { kind, state, session, task, topic, interaction_kind: card, background } = entry;
  return {
    id: scoped(hubId, entry.id),
    domain: hubId,
    // A kind from a newer hub is something to read; only what waits or failed is said to.
    kind: KINDS.find((known) => known === kind) ?? "done",
    state: state === "later" ? "later" : "open",
    version: entry.version,
    ...(entry.event && { event: entry.event }),
    ...(entry.plugin && { plugin: entry.plugin }),
    ...(entry.plugin_name && { pluginName: entry.plugin_name }),
    ...(entry.plugin_icon && { pluginIcon: entry.plugin_icon }),
    ...(entry.device && { device: entry.device }),
    ...(session !== undefined && { session: scoped(hubId, session) }),
    ...(task !== undefined && { task: scoped(hubId, task) }),
    ...(topic !== undefined && { topic: scoped(hubId, topic) }),
    ...(background?.root_agent !== undefined && { root: background.root_agent }),
    request: entry.request,
    ...(card !== undefined && { card }),
    waits: entry.waits,
    ...(entry.reason !== undefined && { reason: entry.reason }),
    ...(entry.preview !== undefined && { preview: entry.preview }),
    title: entry.title,
    ...(entry.agent !== undefined && { agent: agentOf(entry.agent) }),
    at: entry.at,
    seen: entry.seen,
  };
}

const shown = new WeakMap<InboxEntry, Matter>();

/** Every domain's entries. One the hub did not change is the same object as before. */
export function entriesOf(hub: HubData): Matter[] {
  return hub.order.flatMap((hubId) =>
    Object.values(hub.domains[hubId]?.data.inbox ?? {}).map((entry) => {
      const known = shown.get(entry) ?? entryOf(hubId, entry);
      shown.set(entry, known);
      return known;
    }),
  );
}

const MARKS = { done: "inbox/done", later: "inbox/later", open: "inbox/restore" } as const;

export const markOp = (to: keyof typeof MARKS): (typeof MARKS)[keyof typeof MARKS] => MARKS[to];

/** Moves an entry the user saw as `version`; returns the version it has then. */
export async function moveEntryOp(runtime: HubDataRuntime, key: string, version: number, to: keyof typeof MARKS): Promise<number> {
  const { id, link } = readyLinkFor(runtime, key);
  const { entry } = await call(link, MARKS[to], { entry: id, version });
  return entry.version;
}
