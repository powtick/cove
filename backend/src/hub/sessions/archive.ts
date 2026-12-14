// A session that ended is archived (docs/architecture/boundary.md “Closing”): the hub's own connection to the aggregator
// sees its process exit, the `sessions` row gets `archived_at`, and ABP's summary is marked with
// `session/set_meta { archived: true }` (the aggregator keeps it for a node that is offline). Archiving twice changes
// nothing.
import type { Ext, SessionSummary } from "@agent-bridge/protocol";

import { archiveSession } from "../db/repos/session-writes.js";
import type { Effects, Handled } from "../handlers/context.js";
import { jsonObject } from "../handlers/context.js";
import type { SessionDeps } from "./deps.js";
import { commitOf } from "./deps.js";
import { sessionSummary } from "./model.js";

/** Whether the summary says the session's process ended. */
export function hasEnded(summary: Pick<SessionSummary, "state">): boolean {
  return summary.state.presence === "exited";
}

/** Archives an ended session; `archived_at` is absent when it already was archived (or is not the hub's). */
export async function archiveEnded(deps: SessionDeps, session: string, closeExt?: Ext): Promise<Handled<{ readonly archived_at?: string }>> {
  const now = deps.clock.now();
  const archivedAt = await commitOf(deps)((tx) => archiveSession(tx, session, now, closeExt && { at: now.toISOString(), ext: closeExt }));
  if (archivedAt === undefined) return { result: {} };
  // The row decides what the list shows; ABP's mark follows, and a failure here does not undo the archive.
  await deps.abp.call("session/set_meta", jsonObject({ session, archived: true, idempotency_key: `archive/${session}/${archivedAt}` }));
  const effects: Effects = { sessions: [session] };
  return { result: { archived_at: archivedAt }, effects };
}

/** The gateway already authorized this terminate against a known Hub session row. Never archive on transport failure. */
export async function archiveOrphanClose(deps: SessionDeps, session: string, error: string | undefined, closeExt?: Ext): Promise<Handled<{ readonly archived_at?: string }> | undefined> {
  // An explicit reply from the ABP path, not a timeout or an offline node.
  if (error === "unknown_session") return archiveEnded(deps, session, closeExt);
  if (error === "not_live") {
    const summary = await sessionSummary(deps.db, session);
    if (summary !== undefined && hasEnded(summary)) return archiveEnded(deps, session, closeExt);
  }
  return undefined;
}
