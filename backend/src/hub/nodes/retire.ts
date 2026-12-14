// A removed node's sessions closed in the hosted store (docs/architecture/sessions.md “Close, archive and resume”,
// api.md `node/remove`). `node/remove` revokes the credential and archives the rows in its transaction; this is what
// follows, in order: a node still connected is told it was removed and cut off (it ends its agents), its host leaves
// the aggregator so nothing it shipped is still being stored and nothing the aggregator read stays in memory, the
// closing `devices/removal.ts` plans is written, and the host comes back behind the aggregator so the sessions stay
// listed and readable from the store. At start, a removed node's leftovers are closed before its host is added.
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { errorCodeForLog, type Logger } from "../../shared/log.js";
import type { PostgresAbpStore } from "../db/abp-store/store.js";
import { nodeHostOf } from "../db/repos/nodes.js";
import { sessionsToClose } from "../db/repos/session-closing.js";
import { closeRemoved } from "../devices/removal.js";

export interface RetirementPorts {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly store: Pick<PostgresAbpStore, "readEvents" | "writeBatch" | "putSummary">;
  readonly log: Logger;
  /** Tells a connected node it was removed and closes its connections; nothing when it is not connected. */
  cut(device: string): Promise<void>;
  /** Takes the host out from behind the aggregator, once what it was storing is stored. */
  detach(host: string): Promise<void>;
  /** Puts the host behind the aggregator: its sessions are listed and read from the store. */
  attach(host: string, name: string): Promise<void>;
}

/** Writes the closing of a removed node's sessions; nothing for those already closed. */
export async function closeSessionsOf(ports: Pick<RetirementPorts, "db" | "clock" | "store">, device: string): Promise<void> {
  const at = ports.clock.now().toISOString();
  for (const stored of await sessionsToClose(ports.db, device)) {
    const events = stored.epoch === 0 ? [] : await ports.store.readEvents(stored.id, stored.epoch);
    const closing = closeRemoved(stored, events, at);
    if (closing === undefined) continue;
    if (closing.writes.length > 0) await ports.store.writeBatch(closing.session, closing.writes);
    if (closing.summary !== undefined) await ports.store.putSummary(closing.summary);
  }
}

/**
 * Everything that follows `node/remove`'s transaction, for each removed node. The removal is committed already: a
 * closing that fails is logged, never thrown at the request that answered, and the next start finishes it.
 */
export async function retireNodes(ports: RetirementPorts, devices: readonly string[]): Promise<void> {
  for (const device of devices) {
    try {
      await retireNode(ports, device);
    } catch (error) {
      ports.log.error("node_retire_failed", { device, code: errorCodeForLog(error, "node_retire_failed") });
    }
  }
}

async function retireNode(ports: RetirementPorts, device: string): Promise<void> {
  const node = await nodeHostOf(ports.db, device);
  if (node === undefined || !node.removed) return;
  try {
    await ports.cut(device);
    await ports.detach(node.host_id);
    await closeSessionsOf(ports, device);
  } finally {
    // Its sessions stay listed and readable whatever happened above.
    await ports.attach(node.host_id, node.name);
  }
}
