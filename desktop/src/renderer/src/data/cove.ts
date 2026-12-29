// `_cove` calls over a domain's link, checked against the contract both ways (`@cove/backend/ops`): the
// parameters before they leave, the answer before anything reads it. A wrong answer is `bad_response`, never
// a half-read object in a store.

import { type Cursor, isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";
import {
  ChangedParamsSchema,
  CONNECTION_METHODS,
  type CoveSession,
  type CoveTask,
  type CoveWorkspace,
  callTimeoutMs,
  type Device,
  type Domain,
  type InboxEntry,
  OPS,
  type OpName,
  type OpParams,
  type OpResult,
  opMethod,
  type Plugin,
  type Provider,
  type Resources,
  type SessionTopic,
  SHARED_CONSTANTS,
  type Topic,
  UnwatchParamsSchema,
  WatchParamsSchema,
  WatchResultSchema,
} from "@cove/backend/ops";
import type * as z from "zod";
import { CoveError } from "./link";

/** What a call needs of a link. */
export interface Requester {
  request(method: string, params?: JsonObject, timeoutMs?: number): Promise<JsonValue>;
}

/** The largest page the contract allows: lists are read whole, a page at a time. */
export const PAGE_LIMIT = SHARED_CONSTANTS.page_max_limit;

function checked<S extends z.ZodType>(schema: S, value: unknown, what: string): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new CoveError("bad_response", { method: what, issue: parsed.error.issues[0]?.message ?? "" });
  return parsed.data;
}

function params<S extends z.ZodType>(schema: S, value: unknown, what: string): JsonObject {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new CoveError("invalid_params", { method: what, issue: parsed.error.issues[0]?.message ?? "" });
  // Zod gives back plain data of what it was given; the contract's params are JSON objects.
  return parsed.data as JsonObject;
}

/** One `_cove` operation. */
export async function call<N extends OpName>(link: Requester, name: N, input: OpParams<N>): Promise<OpResult<N>> {
  const spec = OPS[name];
  const raw = await link.request(opMethod(name), params(spec.params, input, name), callTimeoutMs(name));
  return checked(spec.result, raw, name) as OpResult<N>;
}

/**
 * A `_cove/changed` as this client reads it. The contract's schema checks each topic's items; its inferred
 * type does not tie the items to the topic, so the topics kept here are spelled out.
 */
export type ChangedParams =
  | { readonly topic: "sessions"; readonly cursor: Cursor; readonly upserts?: readonly CoveSession[]; readonly removes?: readonly string[] }
  | { readonly topic: "devices"; readonly cursor: Cursor; readonly upserts?: readonly Device[]; readonly removes?: readonly string[] }
  | { readonly topic: "worktrees"; readonly cursor: Cursor; readonly upserts?: readonly CoveWorkspace[]; readonly removes?: readonly string[] }
  | { readonly topic: "services"; readonly cursor: Cursor; readonly upserts?: readonly Provider[]; readonly removes?: readonly string[] }
  | { readonly topic: "plugins"; readonly cursor: Cursor; readonly upserts?: readonly Plugin[]; readonly removes?: readonly string[] }
  | { readonly topic: "tasks"; readonly cursor: Cursor; readonly upserts?: readonly CoveTask[]; readonly removes?: readonly string[] }
  | { readonly topic: "session_topics"; readonly cursor: Cursor; readonly upserts?: readonly SessionTopic[]; readonly removes?: readonly string[] }
  | { readonly topic: "inbox"; readonly cursor: Cursor; readonly upserts?: readonly InboxEntry[]; readonly removes?: readonly string[] }
  | { readonly topic: "domain"; readonly cursor: Cursor; readonly value: Domain }
  | { readonly topic: "device_resources"; readonly cursor: Cursor; readonly value: Readonly<Record<string, Resources>> }
  | {
      readonly topic: Exclude<Topic, "sessions" | "devices" | "worktrees" | "services" | "tasks" | "plugins" | "session_topics" | "inbox" | "domain" | "device_resources">;
      readonly cursor: Cursor;
      readonly key?: string;
    };
export type WatchEntry = { topic: Topic; key?: string | undefined; after?: Cursor | undefined; live?: boolean | undefined };
export type Watched = z.output<typeof WatchResultSchema>["subscriptions"][number];

/** `_cove/watch`: subscribes to each topic from its cursor; the answer says per topic whether to read it again. */
export async function watch(link: Requester, subscriptions: readonly WatchEntry[]): Promise<Watched[]> {
  const raw = await link.request("_cove/watch", params(WatchParamsSchema, { subscriptions }, "watch"));
  const watched = checked(WatchResultSchema, raw, "watch").subscriptions;
  // Every subscription asked for has its answer: one left out would wait for a replay that never comes.
  const missing = subscriptions.find((s) => !watched.some((w) => w.topic === s.topic && (w.key ?? undefined) === (s.key ?? undefined)));
  if (missing) throw new CoveError("bad_response", { method: "_cove/watch", issue: `no answer for ${missing.topic}` });
  return watched;
}

export async function unwatch(link: Requester, subscriptions: readonly { topic: Topic; key?: string }[]): Promise<void> {
  const raw = await link.request("_cove/unwatch", params(UnwatchParamsSchema, { subscriptions }, "unwatch"));
  checked(CONNECTION_METHODS.unwatch.result, raw, "unwatch");
}

/** A `_cove/changed` this version can read; undefined for a topic it does not know or a malformed one. */
export function changedOf(value: JsonValue | undefined): ChangedParams | undefined {
  const parsed = ChangedParamsSchema.safeParse(value);
  // Checked against the topic's own schema just above.
  return parsed.success ? (parsed.data as ChangedParams) : undefined;
}

/** The topic a `_cove/changed` names, read or not (to tell a malformed change of a known topic from a new topic). */
export function topicOf(value: JsonValue | undefined): string | undefined {
  return isJsonObject(value) && typeof value.topic === "string" ? value.topic : undefined;
}
