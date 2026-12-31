// Request ids (docs/architecture/api.md §1.4): a write that carries `request_id` is recorded per caller with a
// fingerprint of its params. The same id with the same params answers what the first call got; with other params,
// `idempotency_mismatch`. A request sent to a node whose answer was lost is `unknown` and never replayed by itself.
import { createHash } from "node:crypto";

import { canonicalJson, type JsonValue } from "@agent-bridge/protocol";

import { ERRORS, type ErrorName, isErrorName } from "../../ops/index.js";
import type { SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { REQUEST_KEEP_MS } from "../../shared/constants.js";
import { claimRequest, forgetRequest, markUnknown, type Settled, settleRequest } from "../db/repos/requests.js";
import { type Outcome, ok, refuse } from "../outcome.js";
import { errorData } from "./frames.js";

/** Whose request ids these are: the client's, session's, device's or task's (tables.md `requests.scope`). */
export interface RequestRef {
  readonly scope: string;
  readonly request_id: string;
}

export function paramsHash(params: JsonValue | undefined): Uint8Array {
  return new Uint8Array(
    createHash("sha256")
      .update(canonicalJson(params ?? null), "utf8")
      .digest(),
  );
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

export type Claim = { readonly kind: "new" } | { readonly kind: "answer"; readonly outcome: Outcome<JsonValue> };

/** What the row records besides the caller: the method, the params' fingerprint, and whether its result is kept. */
interface ClaimedOp {
  readonly op: string;
  readonly hash: Uint8Array;
  readonly secretResult: boolean;
}

/** Claims the id for this call, or the answer an earlier call with it already has. */
export async function claim(db: SqlRunner, clock: Clock, ref: RequestRef, claimed: ClaimedOp): Promise<Claim> {
  const now = clock.now();
  const { op, hash, secretResult } = claimed;
  const row = await claimRequest(db, { ...ref, op, params_hash: hash, expires_at: new Date(now.getTime() + REQUEST_KEEP_MS) }, now);
  if (row === undefined) return { kind: "new" };
  if (row.op !== op || !sameBytes(row.params_hash, hash)) return { kind: "answer", outcome: refuse("idempotency_mismatch") };
  switch (row.state) {
    case "pending":
    case "dispatched":
      return { kind: "answer", outcome: refuse("request_in_progress") };
    case "unknown":
      return { kind: "answer", outcome: refuse("result_unknown", { request_id: ref.request_id }) };
    case "done":
      // A result with a secret in it was never stored; the first call saw it, a repeat cannot.
      if (secretResult) return { kind: "answer", outcome: refuse("result_unknown", { request_id: ref.request_id }) };
      return { kind: "answer", outcome: ok(row.result ?? null) };
    case "failed":
      return { kind: "answer", outcome: storedRefusal(row.result) };
  }
}

/** A failure as it was stored: the error's name and its own fields. */
export function storedRefusal(stored: JsonValue | null): Outcome<never> {
  if (stored === null || typeof stored !== "object" || Array.isArray(stored)) return refuse("internal");
  const { name, retryable: _retryable, ...fields } = stored;
  const error: ErrorName = typeof name === "string" && isErrorName(name) ? name : "internal";
  return Object.keys(fields).length === 0 ? refuse(error) : refuse(error, fields);
}

/**
 * Records how the call ended. A lost answer was recorded as `unknown` when it was lost and stays so; a failure
 * worth retrying (the node is offline, the database was busy) frees the id, so the retry runs. A result with a
 * secret in it is not kept: the row says the call finished, and a repeat answers `result_unknown`.
 */
export async function finish(db: SqlRunner, clock: Clock, ref: RequestRef, outcome: Outcome<JsonValue>, secretResult: boolean): Promise<void> {
  if (!outcome.ok && outcome.error === "result_unknown") {
    await markUnknown(db, ref.scope, ref.request_id, clock.now());
    return;
  }
  if (!outcome.ok && ERRORS[outcome.error].retryable) {
    await forgetRequest(db, ref.scope, ref.request_id);
    return;
  }
  const settled: Settled = outcome.ok ? { ok: true, result: secretResult ? null : outcome.value } : { ok: false, error: errorData(outcome.error, outcome.data) };
  await settleRequest(db, ref.scope, ref.request_id, settled, clock.now());
}
