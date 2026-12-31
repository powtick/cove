// `requests` (docs/architecture/tables.md, api.md §1.4): what became of a write that carries a `request_id`. A
// failed request keeps its error data (name, `retryable` and the error's own fields) in `result`; `unknown` is
// never replayed by itself. The node can settle it through request_status or a hosted create summary.
import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";

import { opMethod } from "../../../ops/define.js";
import { SQL_STATE, type SqlRow, type SqlRunner, sqlStateOf } from "../../../platform/db.js";
import { first, json, text, textOrNull } from "./row.js";

export type RequestState = "pending" | "dispatched" | "done" | "failed" | "unknown";

export interface RequestRow {
  readonly scope: string;
  readonly request_id: string;
  /** `_cove/…` */
  readonly op: string;
  readonly params_hash: Uint8Array;
  readonly state: RequestState;
  readonly node_device_id: string | null;
  /** The result when `done`; the error data when `failed`. */
  readonly result: JsonValue | null;
}

export interface NewRequest {
  readonly scope: string;
  readonly request_id: string;
  readonly op: string;
  readonly params_hash: Uint8Array;
  readonly expires_at: Date;
}

export type Settled = { readonly ok: true; readonly result: JsonValue | null } | { readonly ok: false; readonly error: JsonObject };

const STATES: readonly RequestState[] = ["pending", "dispatched", "done", "failed", "unknown"];
const COLUMNS = "scope, request_id, op, params_hash, state, node_device_id, result";

function stateOf(value: string): RequestState {
  const state = STATES.find((s) => s === value);
  if (state === undefined) throw new Error(`unknown request state ${value}`);
  return state;
}

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  throw new Error("params_hash is not bytes");
}

function requestOf(row: SqlRow): RequestRow {
  const result = row.result === null || row.result === undefined ? null : json(row, "result");
  return {
    scope: text(row, "scope"),
    request_id: text(row, "request_id"),
    op: text(row, "op"),
    params_hash: bytesOf(row.params_hash),
    state: stateOf(text(row, "state")),
    node_device_id: textOrNull(row, "node_device_id"),
    // Written by this module only, as JSON text cast to jsonb.
    result: result === null ? null : jsonValue(result),
  };
}

function jsonValue(value: unknown): JsonValue {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(jsonValue);
  if (isJsonObject(value)) return value;
  throw new Error("request result is not JSON");
}

/** Claims a request id: `undefined` when this call made the row, else the row already there. */
export async function claimRequest(db: SqlRunner, r: NewRequest, now: Date): Promise<RequestRow | undefined> {
  const at = now.toISOString();
  const inserted = await db.query(
    `insert into requests (scope, request_id, op, params_hash, state, expires_at, created_at, updated_at)
     values ($1, $2, $3, $4, 'pending', $5, $6, $6)
     on conflict (scope, request_id) do nothing`,
    [r.scope, r.request_id, r.op, r.params_hash, r.expires_at.toISOString(), at],
  );
  if (inserted.count > 0) return undefined;
  return getRequest(db, r.scope, r.request_id);
}

export async function getRequest(db: SqlRunner, scope: string, requestId: string): Promise<RequestRow | undefined> {
  const rows = await db.query(`select ${COLUMNS} from requests where scope = $1 and request_id = $2`, [scope, requestId]);
  const row = first(rows.rows);
  return row === undefined ? undefined : requestOf(row);
}

/** Holds or releases a name on an in-flight request. A competing claim leaves both requests untouched. */
export async function setRequestSessionName(db: SqlRunner, request: Pick<NewRequest, "scope" | "request_id">, name: string | null): Promise<boolean> {
  try {
    const updated = await db.query("update requests set session_name = $3 where scope = $1 and request_id = $2 and state = 'pending'", [request.scope, request.request_id, name]);
    return updated.count === 1;
  } catch (error) {
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation) return false;
    throw error;
  }
}

/** The request is on its way to `device`; from here on a lost answer is `unknown`. */
export async function markDispatched(db: SqlRunner, scope: string, requestId: string, device: string, now: Date): Promise<void> {
  await db.query("update requests set state = 'dispatched', node_device_id = $3, updated_at = $4 where scope = $1 and request_id = $2 and state = 'pending'", [
    scope,
    requestId,
    device,
    now.toISOString(),
  ]);
}

/** The operations that open a new session. */
const CREATES = (["session/create", "topic/start", "topic/replace"] as const).map(opMethod);

/** Authenticate a hosted create against the requesting actor, operation and reporting host. */
export async function dispatchedCreateDevice(db: SqlRunner, scope: string, requestId: string, host: string, session: string): Promise<string | undefined> {
  const row = first(
    (
      await db.query(
        `select n.device_id from requests r join nodes n on n.device_id = r.node_device_id
     where r.scope = $1 and r.request_id = $2 and r.op in (select jsonb_array_elements_text($3::text::jsonb)) and r.state in ('dispatched', 'unknown')
       and n.host_id = $4 and n.removed_at is null and not exists (select from sessions where id = $5)`,
        [scope, requestId, JSON.stringify(CREATES), host, session],
      )
    ).rows,
  );
  return row && text(row, "device_id");
}

/** Writes the outcome; a request already settled keeps the first one. */
export async function settleRequest(db: SqlRunner, scope: string, requestId: string, outcome: Settled, now: Date): Promise<void> {
  const [state, value] = outcome.ok ? ["done", outcome.result] : ["failed", outcome.error];
  await db.query(
    `update requests set state = $3, result = $4::text::jsonb, error_name = $5, updated_at = $6
     where scope = $1 and request_id = $2 and state in ('pending', 'dispatched', 'unknown')`,
    [scope, requestId, state, JSON.stringify(value), outcome.ok ? null : nameOf(outcome.error), now.toISOString()],
  );
}

function nameOf(error: JsonObject): string | null {
  return typeof error.name === "string" ? error.name : null;
}

/** Frees a request id whose call failed in a way worth retrying: the retry runs again. */
export async function forgetRequest(db: SqlRunner, scope: string, requestId: string): Promise<void> {
  await db.query("delete from requests where scope = $1 and request_id = $2 and state in ('pending', 'dispatched')", [scope, requestId]);
}

/** The node's answer was lost (it disconnected after the request went out). */
export async function markUnknown(db: SqlRunner, scope: string, requestId: string, now: Date): Promise<void> {
  // An app delivery is itself local. Its child request carries the device.
  await db.query(
    `update requests set state = 'unknown', updated_at = $3 where scope = $1 and request_id = $2
    and (state = 'dispatched' or (state='pending' and op=$4))`,
    [scope, requestId, now.toISOString(), opMethod("plugin/deliver")],
  );
}

/** Requests sent to `device` whose answers were lost: what the hub asks it about after it reconnects. */
export async function unknownFor(db: SqlRunner, device: string): Promise<string[]> {
  const rows = await db.query("select request_id from requests where node_device_id = $1 and state = 'unknown' order by created_at", [device]);
  return rows.rows.map((row) => text(row, "request_id"));
}

/** The node remembered how a request ended. Request ids are UUIDv7 made by clients, so the node's id finds the row. */
export async function settleFromNode(db: SqlRunner, device: string, requestId: string, outcome: Settled, now: Date): Promise<void> {
  const [state, value] = outcome.ok ? ["done", outcome.result] : ["failed", outcome.error];
  await db.query(
    `update requests set state = $3, result = $4::text::jsonb, error_name = $5, updated_at = $6
     where node_device_id = $1 and request_id = $2 and state = 'unknown'`,
    [device, requestId, state, JSON.stringify(value), outcome.ok ? null : nameOf(outcome.error), now.toISOString()],
  );
}

/**
 * At start-up: whatever was under way when the hub stopped has no answer coming. Requests sent to a node are
 * settled when it reconnects; hub-local ones stay `unknown` until they expire.
 */
export async function orphanUnfinished(db: SqlRunner, now: Date): Promise<number> {
  // A prepared card owns this child id. Before node dispatch a retry can claim it again.
  await db.query(`delete from requests r using plugin_event_messages m
     where r.state='pending' and r.node_device_id is null and m.scope=r.scope and m.input_id=r.request_id
       and m.request_hash is not null and m.session_id is null`);
  const result = await db.query("update requests set state = 'unknown', updated_at = $1 where state in ('pending', 'dispatched')", [now.toISOString()]);
  return result.count;
}

export async function deleteExpiredRequests(db: SqlRunner, now: Date): Promise<number> {
  return (await db.query("delete from requests where expires_at <= $1", [now.toISOString()])).count;
}
