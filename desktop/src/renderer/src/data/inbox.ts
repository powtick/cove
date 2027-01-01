// What waits for the person as the inbox page draws it (design/fixtures/inbox.js), and the marks a hub takes
// (docs/architecture/inbox.md §4). Answers and replies go the way they always do.

import type { InboxEntry } from "@cove/backend/ops";
import { agentOf } from "../../../shared/agents";
import type { Matter } from "../shared";
import { call } from "./cove";
import type { HubData, HubDataRuntime } from "./hub";
import { readyLinkFor } from "./session-actions";
import { scoped, unscoped } from "./view";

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
    ...(entry.plugin_account && { pluginAccount: entry.plugin_account }),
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

/** An entry as a mark left it. What a card showed of one becomes an entry of its own where more came in the meantime. */
export interface Marked {
  readonly id: string;
  readonly version: number;
}

/** Moves an entry the user saw as `version`, or as a card showed it: up to the event `through`. */
export async function moveEntryOp(runtime: HubDataRuntime, key: string, seen: { readonly version: number } | { readonly through: string }, to: keyof typeof MARKS): Promise<Marked> {
  const { id, link } = readyLinkFor(runtime, key);
  const { entry } = "version" in seen ? await call(link, MARKS[to], { entry: id, ...seen }) : await call(link, to === "later" ? "inbox/later" : "inbox/done", { entry: id, ...seen });
  return { id: scoped(unscoped(key)?.hub ?? "", entry.id), version: entry.version };
}

/** What each entry came to with the last mark sent for it: the next one, its undo too, starts there. */
export class Marks {
  readonly #sent = new Map<string, Promise<Marked | undefined>>();

  /** `at`: the row it is for. The marks of one row go one after the other. */
  send(runtime: HubDataRuntime, at: string, entry: Pick<Matter, "id" | "version">, to: keyof typeof MARKS, through?: string): Promise<Marked> {
    const before = Promise.resolve(this.#sent.get(at));
    const run = before.then((last) =>
      through === undefined ? moveEntryOp(runtime, last?.id ?? entry.id, { version: Math.max(entry.version, last?.version ?? 0) }, to) : moveEntryOp(runtime, entry.id, { through }, to),
    );
    this.#sent.set(
      at,
      run.catch(() => before),
    );
    return run;
  }

  /** Its row can no longer be taken back. */
  forget(at: string): void {
    this.#sent.delete(at);
  }
}
