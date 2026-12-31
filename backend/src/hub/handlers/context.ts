// What the B3/B5 handlers need from the running hub. The gateway builds it per request: it has already
// authenticated the caller and checked who may call the operation (`gateway/policy/`), validated the params against
// `ops/`, and handles request ids; it publishes the returned effects to the watch log after the handler returns.
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";
import { isJsonObject } from "@agent-bridge/protocol";
import type { CodeUsed, Topic } from "../../ops/index.js";
import type { NODE_OPS } from "../../ops/node-control.js";
import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import type { ResourceBoard } from "../devices/resources.js";
import type { NodeLive } from "../devices/view.js";
import type { ReleasePull } from "../updates/pull.js";
import type { Cursor } from "../watch/log.js";

export type NodeOp = (typeof NODE_OPS)[number];

/** What the hub knows only while it runs: which nodes and clients are connected and what they reported. */
export interface LiveState {
  /** A node's live state (without resources: those are on the board). */
  node(device: string): Omit<NodeLive, "resources"> | undefined;
  clientOnline(client: string): boolean;
  readonly resources: ResourceBoard;
}

/** The hub itself, as `domain/get` shows it. */
export interface HubIdentity {
  readonly id: string;
  readonly version: string;
  readonly install: "docker" | "direct";
  readonly addrs: readonly string[];
  readonly relay_addr?: string | undefined;
  readonly fingerprint: string;
}

/** Starts a backup in the background; its end is published on the `domain` topic. */
export interface BackupStarter {
  start(trigger: "auto" | "manual"): Promise<"started" | "in_progress">;
}

/**
 * Runs a handler's writes in one short transaction. The gateway can pass its own wrapper that settles the
 * request id and appends the audit entry in the same transaction; by default a plain database transaction.
 */
export type Commit = <T>(work: (tx: SqlRunner) => Promise<T>) => Promise<T>;

export interface HandlerDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly live: LiveState;
  readonly hub: HubIdentity;
  /** The watch log's current cursor of a topic's stream. */
  readonly cursor: (topic: Topic, key?: string) => Cursor;
  readonly backups: BackupStarter;
  /** Whether the hub can write into this directory (the backup path). */
  readonly dirWritable: (path: string) => Promise<boolean>;
  /** The state of the release check, and one started now. */
  readonly releasePull?: Pick<ReleasePull, "checkNow" | "status"> | undefined;
  /** Latest release known to the hub for `domain.update.available` and `update/start|retry`. */
  readonly availableUpdate?: (() => { readonly version: string; readonly notes_url?: string | undefined } | undefined) | undefined;
  /** Gateway-supplied transaction wrapper when running inside a request/audit transaction. */
  readonly commit?: Commit | undefined;
}

export function commitTx(deps: Pick<HandlerDeps, "db" | "commit">): Commit {
  return deps.commit ?? ((work) => deps.db.transaction(work));
}

/** The client calling, when the call came from one; `scope` is how its request ids are recorded. */
export interface Caller {
  readonly client?: string | undefined;
  readonly scope: string;
}

/** What changed, for the gateway to push after the reply: devices by id (each subscriber gets its own view), the domain. */
export interface Effects {
  readonly code_used?: { client: string; params: CodeUsed };
  readonly restart_hub?: boolean;
  /** A round began that has to replace this hub first. */
  readonly upgrade_hub?: { readonly round: string; readonly device: string; readonly version: string };
  readonly seen?: { session: string; through: string };
  readonly devices?: readonly string[];
  /** Model services that changed. */
  readonly services?: readonly string[];
  /** Plugins that changed or are gone, and events they received. */
  readonly plugins?: readonly string[];
  /** A setup terminal now has a client-visible id and can emit any buffered hints. */
  readonly agent_setup?: string;
  readonly domain?: boolean;
  /** Clients whose connections close now (revoked). */
  readonly close_clients?: readonly string[];
  /** Sessions whose list entry changed. */
  readonly sessions?: readonly string[];
  /** Topics that changed or are gone. */
  readonly homeNames?: readonly string[];
  readonly topics?: readonly string[];
  /** Background work was written: the worker looks now. */
  readonly jobs?: boolean;
  /** Scheduled tasks that changed or are gone, and runs that changed. */
  readonly tasks?: readonly string[];
  readonly task_runs?: readonly string[];
  /** The user looked at this task: its notifications go. */
  readonly task_seen?: string;
  /** Inbox entries that changed or are no longer listed. */
  readonly inbox?: readonly string[];
  /** The domain's scheduled tasks were paused or resumed as a whole: what may go on now, goes on. */
  readonly automations?: boolean;
  /** Nodes removed from the domain: the gateway retires them (cut off, sessions closed in the hosted store; `nodes/retire.ts`). */
  readonly remove_nodes?: readonly string[];
}

/** How a node answered an `op_call` (docs/architecture/api.md §6). */
export type NodeAnswer =
  | { readonly kind: "ok"; readonly result: JsonValue }
  /** The node refused: an error name and that error's fields. */
  | { readonly kind: "error"; readonly name: string; readonly data: JsonObject }
  /** The node is not connected: nothing was sent. */
  | { readonly kind: "unreachable" }
  /** The node disconnected before answering; a request with an id is now `unknown`. */
  | { readonly kind: "lost" };

/** The request id a node call carries, so the hub can settle it after a lost answer. */
export interface CallRequest {
  readonly scope: string;
  readonly request_id: string;
}

/** Work the hub hands to a node over its control connection. */
export interface NodeCalls {
  homes?(device: string): boolean | undefined;
  call(device: string, op: NodeOp, params: JsonValue, request?: CallRequest): Promise<NodeAnswer>;
}

/** What handlers that reach nodes need besides `HandlerDeps`. */
export interface NodeDeps {
  readonly nodes: NodeCalls;
}

export interface Handled<T> {
  readonly result: T;
  readonly effects?: Effects;
}

/** An object as JSON, for error data such as `conflict { current }`. */
export function jsonObject(value: object): JsonObject {
  const parsed: unknown = JSON.parse(JSON.stringify(value));
  if (!isJsonObject(parsed)) throw new Error("not a JSON object");
  return parsed;
}
