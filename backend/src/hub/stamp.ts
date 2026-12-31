// What the gateway writes into `ext._cove` (api.md §1.5). The `_cove` a caller sends is always dropped:
// calls cannot set product metadata. Other namespaces are carried through as they came.

import { type Ext, JsonObjectSchema, type JsonValue } from "@agent-bridge/protocol";
import type { CoveActor, Stamp } from "../ops/index.js";
import type { Checkout } from "../ops/types/checkout.js";
import { COVE_EXT } from "../ops/types/session.js";
import type { CreateStamp } from "./sessions/started.js";
import type { TopicIntent } from "./topics/started.js";

/** The namespace ABP keys Cove's extension data under. */
export { COVE_EXT };

/** The scope request ids are recorded under (tables.md `requests.scope`): `c:`, `s:`, `d:` or `t:`. */
export function requestScopeOf(actor: CoveActor): string {
  switch (actor.kind) {
    case "device":
      return actor.client === undefined ? `d:${actor.device}` : `c:${actor.client}`;
    case "agent":
      return `s:${actor.session}`;
    case "extension":
      throw new Error("extensions cannot issue requests");
    case "task":
      return `t:${actor.task}`;
    case "system":
      return "system";
  }
}

/** `Session.ext._cove`: what the hub knows about a session, for clients to read. */
export interface SessionStamp {
  readonly created_by: CoveActor;
  readonly request_id?: string;
  readonly subdir?: string | undefined;
  readonly model_id?: string | undefined;
  readonly name?: string | undefined;
  readonly origin?: { readonly task: string; readonly run: string };
  readonly service?: string | undefined;
  readonly model?: string | undefined;
  readonly effort?: string | undefined;
  readonly worktree?: string | undefined;
  readonly checkout?: Checkout | undefined;
  readonly purpose?: "agent_setup";
  /** What a topic becomes with it (topics/started.ts). */
  readonly delegation?: CreateStamp["delegation"];
  readonly topic?: TopicIntent | undefined;
}

/** The values this call has for the stamps its method takes. */
export interface Stamps {
  /** The author of an input. */
  readonly from?: CoveActor;
  readonly delivery?: JsonValue | undefined;
  /** Who answered a card or requested an interrupt or close, and which route they used (`via`). */
  readonly by?: { readonly actor: CoveActor; readonly via: "app" | "cli" };
  /** A session being started. */
  readonly session?: SessionStamp;
  /** The one-time launch id the node asks its launch parameters with. */
  readonly launch?: string;
}

function coveOf(stamps: readonly Stamp[], values: Stamps): Record<string, JsonValue> {
  const cove: Record<string, JsonValue> = {};
  for (const stamp of stamps) {
    if (stamp === "from" && values.from !== undefined) {
      cove.from = actorFields(values.from);
      if (values.delivery) cove.delivery = values.delivery;
    }
    if (stamp === "by" && values.by !== undefined) cove.by = { ...actorFields(values.by.actor), via: values.by.via };
    if (stamp === "launch" && values.launch !== undefined) cove.launch = values.launch;
    if (stamp === "session" && values.session !== undefined) Object.assign(cove, sessionFields(values.session));
  }
  return cove;
}

/** The actor as JSON: a field nobody filled in is left out, not written as null. */
function actorFields(actor: CoveActor): Record<string, JsonValue> {
  if (actor.kind === "device") return { kind: actor.kind, device: actor.device, ...(actor.client === undefined ? {} : { client: actor.client }) };
  if (actor.kind === "agent") return { kind: actor.kind, session: actor.session };
  if (actor.kind === "task") return { kind: actor.kind, task: actor.task, run: actor.run };
  if (actor.kind === "extension") return { kind: actor.kind, extension: actor.extension };
  return { kind: actor.kind };
}

// Optional fields in launch metadata must be absent on the wire.
function metadata(value: object) {
  return JsonObjectSchema.parse(JSON.parse(JSON.stringify(value)));
}

function sessionFields(session: SessionStamp): Record<string, JsonValue> {
  const fields: Record<string, JsonValue> = { created_by: actorFields(session.created_by) };
  if (session.request_id !== undefined) fields.request_id = session.request_id;
  if (session.subdir !== undefined) fields.subdir = session.subdir;
  if (session.model_id !== undefined) fields.model_id = session.model_id;
  if (session.name !== undefined) fields.name = session.name;
  if (session.origin !== undefined) fields.origin = { ...session.origin };
  if (session.service !== undefined) fields.service = session.service;
  if (session.effort !== undefined) fields.effort = session.effort;
  if (session.model !== undefined) fields.model = session.model;
  if (session.worktree !== undefined) fields.worktree = session.worktree;
  if (session.checkout !== undefined) {
    const { workspace, path, project_path, branch } = session.checkout;
    fields.checkout = { workspace, path, ...(project_path !== undefined && { project_path }), ...(branch !== undefined && { branch }) };
  }
  if (session.purpose !== undefined) fields.purpose = session.purpose;
  if (session.delegation) fields.delegation = metadata(session.delegation);
  if (session.topic !== undefined) fields.topic = metadata(session.topic);
  return fields;
}

/**
 * The `ext` the gateway passes on: the caller's other namespaces unchanged, `_cove` written by the hub
 * alone, with the fields this method stamps. `undefined` when there is nothing to carry.
 */
export function stampExt(ext: Ext | undefined, stamps: readonly Stamp[], values: Stamps): Ext | undefined {
  const kept: Record<string, JsonValue> = {};
  for (const [key, value] of Object.entries(ext ?? {})) {
    if (key !== COVE_EXT) kept[key] = value;
  }
  const cove = coveOf(stamps, values);
  if (Object.keys(cove).length > 0) kept[COVE_EXT] = cove;
  return Object.keys(kept).length === 0 ? undefined : kept;
}

/** True when a caller sent the hub's own namespace in an `ext` patch, which is refused rather than dropped. */
export function patchesCove(ext: Ext | undefined): boolean {
  return ext !== undefined && Object.hasOwn(ext, COVE_EXT);
}
