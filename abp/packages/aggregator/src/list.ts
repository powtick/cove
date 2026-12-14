/**
 * The merged session list: ordering, page tokens, what an unreachable
 * upstream's sessions look like, and the union of the upstreams' bridge
 * capabilities.
 */
import { compareSummaries } from "@agent-bridge/bridge";
import { type Capabilities, canonicalJson, isJsonObject, type JsonValue, jsonEqual, millisFromTimestamp, type SessionState, type SessionSummary } from "@agent-bridge/protocol";

import type { MirrorScope } from "./types.js";

/** Where a list page ends: the last row it held. */
export interface ListPosition {
  readonly at: string;
  readonly id: string;
}

/** The opaque page token of the merged list. */
export function listToken(position: ListPosition): string {
  return JSON.stringify([position.at, position.id]);
}

/** Reads a page token; `undefined` when it is not one. */
export function parseListToken(token: string): ListPosition | undefined {
  try {
    const value = JSON.parse(token) as unknown;
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string") return { at: value[0], id: value[1] };
  } catch {
    // not a token
  }
  return undefined;
}

/** Whether a row comes after a page's last row. */
export function after(summary: SessionSummary, position: ListPosition): boolean {
  return compareSummaries(summary, { last_activity_at: position.at, id: position.id } as SessionSummary) > 0;
}

/**
 * A summary of a session whose upstream cannot be reached: `presence` and
 * `activity` unknown, not fresh, since `at` (when the upstream went away).
 */
export function unreachableSummary(summary: SessionSummary, at: string): SessionSummary {
  return { ...summary, state: unreachableState(summary.state, at) };
}

/** A session state as an unreachable upstream leaves it: nothing can be told. */
export function unreachableState(state: SessionState, at: string): SessionState {
  const { waiting_on: _waiting, ...rest } = state as SessionState & { waiting_on?: unknown };
  return { ...rest, presence: "unknown", activity: "unknown", fresh: false, since: state.activity === "unknown" ? state.since : at } as SessionState;
}

/** Whether the upstream never opened a session: imported, its history never read, not running. */
export function neverOpened(summary: SessionSummary): boolean {
  return summary.origin?.kind === "imported" && summary.last_turn === undefined && summary.state.presence !== "live" && summary.state.presence !== "starting";
}

/** Whether a mirror with this scope keeps the session. */
export function inScope(summary: SessionSummary, scope: MirrorScope, nowMs: number): boolean {
  if (summary.archived_at !== undefined && scope.archived !== true) return false;
  if (scope.unopened !== true && neverOpened(summary)) return false;
  if (scope.activeWithinMs !== undefined) {
    if (millisFromTimestamp(summary.last_activity_at) < nowMs - scope.activeWithinMs) return false;
  }
  return true;
}

/**
 * The aggregator's bridge capabilities: the union of the upstreams', plus
 * `bridge.sessions@1` and `bridge.hosts@1`. A key several upstreams declare
 * with different parameters gets them merged: arrays are joined (entries
 * with an `id` once per id, the first one kept), objects key by key, and
 * otherwise the first value stays. Each upstream's own parameters are in
 * `hosts/list`.
 */
export function unionCapabilities(all: readonly Capabilities[]): Capabilities {
  const out: Record<string, JsonValue> = { "bridge.sessions@1": {} };
  for (const caps of all) {
    for (const [key, params] of Object.entries(caps)) {
      const known = out[key];
      out[key] = known === undefined ? (params as JsonValue) : mergeParams(known, params as JsonValue);
    }
  }
  out["bridge.hosts@1"] = {};
  return out as Capabilities;
}

function mergeParams(a: JsonValue, b: JsonValue): JsonValue {
  if (jsonEqual(a, b)) return a;
  if (Array.isArray(a) && Array.isArray(b)) {
    const keyOf = (v: JsonValue) => (isJsonObject(v) && typeof v.id === "string" ? `id:${v.id}` : `v:${canonicalJson(v)}`);
    const seen = new Set(a.map(keyOf));
    return [...a, ...b.filter((v) => !seen.has(keyOf(v)))];
  }
  if (isJsonObject(a) && isJsonObject(b)) {
    const out: Record<string, JsonValue> = { ...a };
    for (const [k, v] of Object.entries(b)) out[k] = k in out ? mergeParams(out[k]!, v) : v;
    return out;
  }
  return a;
}
