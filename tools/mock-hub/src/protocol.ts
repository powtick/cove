// Wire helpers for the mock hub: error construction, schema validation, pagination, version checks and topic replay log.
import { type Cursor, type ERROR_NAMES, type JsonObject, type JsonValue, JsonValueSchema, timestampFromMillis } from "@agent-bridge/protocol";
import type { ErrorObject } from "@agent-bridge/wire";
import { ChangedParamsSchema, CoveErrorDataSchema, codeOf, ERRORS, type ErrorName, HttpErrorBodySchema, httpStatusOf, isErrorName, SHARED_CONSTANTS, type Topic } from "@cove/backend/ops";
import type * as z from "zod";

export type ChangedParams = z.infer<typeof ChangedParamsSchema>;

const WATCH_REPLAY_MAX = 1000;

type MockErrorName = ErrorName | (typeof ERROR_NAMES)[keyof typeof ERROR_NAMES][number];

export class MockError extends Error {
  override readonly name: MockErrorName;
  readonly fields: Record<string, JsonValue>;

  constructor(name: MockErrorName, message?: string, fields: Record<string, JsonValue> = {}) {
    super(message ?? name);
    this.name = name;
    this.fields = fields;
  }
}

/** Converts a `MockError` into a spec-compliant ABP JSON-RPC error object. */
export function toRpcError(error: MockError): ErrorObject {
  const retryable = isErrorName(error.name) && ERRORS[error.name].retryable;
  const data = assertValid(`error.data(${error.name})`, CoveErrorDataSchema, {
    name: error.name,
    retryable,
    ...error.fields,
  });
  return { code: codeOf(error.name), message: error.message, data: data as JsonValue };
}

/** Converts a `MockError` into an HTTP status + `{ error: ... }` JSON body. */
export function toHttpError(error: MockError): { status: number; body: JsonValue } {
  const retryable = isErrorName(error.name) && ERRORS[error.name].retryable;
  const body = assertValid(`http.error(${error.name})`, HttpErrorBodySchema, {
    error: {
      name: error.name,
      retryable,
      ...error.fields,
    },
  });
  return { status: httpStatusOf(error.name), body: body as JsonValue };
}

/** Converts a plain object (stripping `undefined` properties) into a `JsonValue` for ABP `ext` payloads. */
export function toJson(value: unknown): JsonValue {
  return JsonValueSchema.parse(JSON.parse(JSON.stringify(value)));
}

/** Throws if `value` does not conform to `schema` so the mock hub never drifts from `ops/` or ABP schemas. */
export function assertValid<T>(label: string, schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { message: string } } }, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`mock-hub schema violation (${label}): ${parsed.error.message}`);
  }
  return parsed.data;
}

/** Schema check for dynamic dispatch where `schema` is a union of zod schemas (returns `JsonValue`). */
export function assertValidJson(label: string, schema: { safeParse(v: unknown): { success: true; data: unknown } | { success: false; error: { message: string } } }, value: unknown): JsonValue {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`mock-hub schema violation (${label}): ${parsed.error.message}`);
  }
  return parsed.data as JsonValue;
}

/**
 * A `devices` change as one connection sees it: its own device is `local` and its own client `current`.
 * The change stored in the topic log is caller-neutral; only these two fields differ between connections.
 */
export function personalizeDeviceChange(change: ChangedParams, clientId: string): ChangedParams {
  if (change.topic !== "devices" || !("upserts" in change) || !Array.isArray(change.upserts)) return change;
  const upserts = change.upserts.map((raw: unknown) => {
    const device = raw as { clients?: { id: string; current: boolean }[]; local?: boolean };
    const clients = (device.clients ?? []).map((c) => ({ ...c, current: c.id === clientId }));
    return { ...device, clients, local: clients.some((c) => c.current) };
  });
  return { ...change, upserts } as unknown as ChangedParams;
}

/** Opaque offset-based pagination matching `_cove` list conventions (`after`, `limit`, `items`, `next`). */
export function paginate<T>(items: readonly T[], after?: string, limit?: number): { items: T[]; next?: string } {
  const pageSize = Math.min(Math.max(limit ?? SHARED_CONSTANTS.page_default_limit, 1), SHARED_CONSTANTS.page_max_limit);
  let start = 0;
  if (after !== undefined) {
    const parsed = Number.parseInt(after.startsWith("p:") ? after.slice(2) : after, 10);
    if (Number.isNaN(parsed) || parsed < 0) throw new MockError("invalid_params", `invalid page token: ${after}`);
    start = parsed;
  }
  const slice = items.slice(start, start + pageSize);
  const nextOffset = start + slice.length;
  return nextOffset < items.length ? { items: slice, next: `p:${nextOffset}` } : { items: slice };
}

/** Compares dotted numeric version strings (`0.1.0 < 0.2.0`). Non-numeric suffixes are ignored. */
export function compareSemver(a: string, b: string): number {
  const pa = a
    .split("-")[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [0];
  const pb = b
    .split("-")[0]
    ?.split(".")
    .map((n) => Number.parseInt(n, 10) || 0) ?? [0];
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  return 0;
}

/** Formats epoch milliseconds as RFC 3339 UTC timestamp. */
export function isoAt(ms: number): string {
  return timestampFromMillis(ms);
}

/** Per-(topic, key) change log supporting `_cove/watch` replay and `reset` detection. */
interface TopicStream<T> {
  seq: number;
  entries: T[];
}

function record<T extends { cursor: Cursor }>(stream: TopicStream<T>, event: T): T {
  stream.seq = event.cursor.seq;
  stream.entries.push(event);
  if (stream.entries.length > WATCH_REPLAY_MAX) stream.entries.splice(0, stream.entries.length - WATCH_REPLAY_MAX);
  return event;
}

function replayFrom<T extends { cursor: Cursor }>(stream: TopicStream<T>, epoch: number, after?: Cursor): { cursor: Cursor; reset: boolean; replay: T[] } {
  const cursor = { epoch, seq: stream.seq };
  if (!after) return { cursor, reset: false, replay: [] };
  const oldest = stream.entries[0]?.cursor.seq ?? stream.seq + 1;
  if (after.epoch !== epoch || after.seq > stream.seq || after.seq + 1 < oldest) return { cursor, reset: true, replay: [] };
  return { cursor, reset: false, replay: stream.entries.filter((event) => event.cursor.seq > after.seq) };
}

export class TopicLog {
  #epoch: number;
  readonly #streams = new Map<string, TopicStream<ChangedParams>>();
  #events: TopicStream<JsonObject & { cursor: Cursor }> = { seq: 0, entries: [] };

  constructor(epoch = 1) {
    this.#epoch = epoch;
  }

  get epoch(): number {
    return this.#epoch;
  }

  /** Simulates a hub restart: increments epoch and clears replay buffers so reconnecting clients get `reset: true`. */
  bumpEpoch(): void {
    this.#epoch += 1;
    this.#streams.clear();
    this.#events = { seq: 0, entries: [] };
  }

  #streamKey(topic: Topic, key?: string): string {
    return key === undefined ? topic : `${topic}\0${key}`;
  }

  #get(topic: Topic, key?: string): TopicStream<ChangedParams> {
    const id = this.#streamKey(topic, key);
    let stream = this.#streams.get(id);
    if (!stream) {
      stream = { seq: 0, entries: [] };
      this.#streams.set(id, stream);
    }
    return stream;
  }

  cursor(topic: Topic, key?: string): Cursor {
    const stream = this.#get(topic, key);
    return { epoch: this.#epoch, seq: stream.seq };
  }

  /** Appends a validated `_cove/changed` notification to the domain's topic stream and returns it. */
  append(payload: Record<string, unknown>, topic: Topic, key?: string): ChangedParams {
    const stream = this.#get(topic, key);
    const cursor: Cursor = { epoch: this.#epoch, seq: stream.seq + 1 };
    const change = assertValid(`changed(${topic})`, ChangedParamsSchema, key === undefined ? { ...payload, topic, cursor } : { ...payload, topic, key, cursor });
    return record(stream, change);
  }

  /** The CLI receives both list changes and timeline events in their original order. */
  appendEvent(event: JsonObject): void {
    record(this.#events, { ...event, cursor: { epoch: this.#epoch, seq: this.#events.seq + 1 } });
  }

  eventsSince(cursor?: Cursor) {
    return replayFrom(this.#events, this.#epoch, cursor);
  }

  /** Resolves a watch with the current cursor, missed changes and whether the client must re-list. */
  catchUp(topic: Topic, key: string | undefined, after: Cursor | undefined): { cursor: Cursor; reset: boolean; replay: ChangedParams[] } {
    return replayFrom(this.#get(topic, key), this.#epoch, after);
  }
}
