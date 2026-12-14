// What the App asks a hub about sessions another session's agent created or wrote from (docs/architecture/
// agent-comms.md “Creation and peer relationships”): both are `_cove/session/list` reads. Takes `HubDataRuntime`
// explicitly so unit tests drive them against MockHub.

import type { CoveSession } from "@cove/backend/ops";
import { call, PAGE_LIMIT } from "./cove";
import type { HubDataRuntime } from "./hub";
import { readyLinkFor } from "./session-actions";

/** Every session `key`'s agent created, archived ones too (`_cove/session/list {by, include_archived}`), page after page. */
export async function listCreated(runtime: HubDataRuntime, key: string, limit = PAGE_LIMIT): Promise<CoveSession[]> {
  const { id, link } = readyLinkFor(runtime, key);
  const all: CoveSession[] = [];
  let after: string | undefined;
  do {
    const page = await call(link, "session/list", { by: id, include_archived: true, limit, ...(after === undefined ? {} : { after }) });
    all.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return all;
}

/** One session by its id, archived or not; undefined when the hub lists none (`_cove/session/list {session, include_archived}`). */
export async function findSession(runtime: HubDataRuntime, key: string): Promise<CoveSession | undefined> {
  const { id, link } = readyLinkFor(runtime, key);
  const page = await call(link, "session/list", { session: id, include_archived: true, limit: 1 });
  return page.items[0];
}
