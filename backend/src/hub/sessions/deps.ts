// What the session handlers (create, resume, fork, archive) need from the running hub. Built by the gateway.
import type { JsonObject } from "@agent-bridge/protocol";

import type { CoveActor, SessionLaunchProgress } from "../../ops/index.js";
import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import type { NodeAnswer, NodeCalls } from "../handlers/context.js";
import type { InFlightLaunches } from "./launches.js";

/** ABP methods the hub calls as itself, on its own connection to the aggregator. */
export type HubAbpMethod = "session/interrupt" | "session/create" | "session/resume" | "session/set_meta" | "session/close" | "session/prompt" | "session/subscribe" | "session/unsubscribe";

/**
 * The hub's own calls to the aggregator. Answers like a node call: `unreachable` when the node's bridge is not
 * connected and nothing was sent, `lost` when the answer will not come.
 */
export interface HubAbp {
  call(method: HubAbpMethod, params: JsonObject): Promise<NodeAnswer>;
}

/**
 * Runs a handler's closing writes in one short transaction. The gateway passes its own, which settles the request
 * and writes the audit entry in the same transaction (tables.md §4: `sessions` → `file_uses` → `requests` →
 * `audit_log`); by default a plain transaction.
 */
export type Commit = <T>(work: (tx: SqlRunner) => Promise<T>) => Promise<T>;

export interface SessionDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly nodes: NodeCalls;
  readonly abp: HubAbp;
  readonly launches: InFlightLaunches;
  readonly pause?: (ms: number) => Promise<void>;
  readonly launchProgress?: ((progress: SessionLaunchProgress) => void) | undefined;
  readonly commit?: Commit | undefined;
}

/** Who asks: the actor stamped as the session's creator. */
export interface SessionCaller {
  readonly actor: CoveActor;
}

export function commitOf(deps: Pick<SessionDeps, "db" | "commit">): Commit {
  return deps.commit ?? ((work) => deps.db.transaction(work));
}
