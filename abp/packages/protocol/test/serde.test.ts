import { describe, expect, test } from "bun:test";
import * as z from "zod";

import * as protocol from "../src/index.js";

import {
  CAPABILITY_PARAMS,
  COMMAND_METHODS,
  CommandSchema,
  canonicalJson,
  commandSession,
  diffSession,
  ERROR_NAMES,
  EventSchema,
  enumOr,
  errorCodeOf,
  InputPartSchema,
  ITEM_TYPES,
  ItemBodySchema,
  isDraftVersion,
  isExtensionMethod,
  isUuidV7,
  jsonEqual,
  knownEvent,
  knownItemBody,
  METHOD_CATEGORIES,
  METHODS,
  NOTIFICATIONS,
  PROTOCOL_SCHEMAS,
  PROTOCOL_VERSION,
  RawRecordSchema,
  rawDataBytes,
  rawDataFromBytes,
  SessionSchema,
  SubscribeResultSchema,
  TOOL_KINDS,
  toJsonSchemas,
  tryTimestampFromMillis,
  utf8Encode,
  uuidV7,
} from "../src/index.js";

function roundtrip<T>(schema: z.ZodType<T>, value: T): void {
  const text = JSON.stringify(value);
  expect(JSON.stringify(schema.parse(JSON.parse(text)))).toBe(text);
}

const AT = "2026-01-01T00:00:00.000Z";

test("computed timestamps omit missing, non-finite and out-of-range values", () => {
  expect(tryTimestampFromMillis(Date.parse(AT))).toBe(AT);
  expect(tryTimestampFromMillis(-1)).toBe("1969-12-31T23:59:59.999Z");
  for (const ms of [undefined, NaN, Infinity, Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]) expect(tryTimestampFromMillis(ms)).toBeUndefined();
});

describe("compatibility rules", () => {
  test("unknown fields are dropped, unknown enum values kept and read through their fallback", () => {
    const parsed = SessionSchema.parse({
      id: "s",
      agent: { id: "x", support: "_vendor.maybe" },
      source: "terminal",
      state: { presence: "hibernating", activity: "idle", since: AT, fresh: true },
      capabilities: {},
      created_at: AT,
      updated_at: AT,
      last_activity_at: AT,
      future_field: 1,
    });
    expect("future_field" in parsed).toBe(false);
    expect(parsed.state.presence).toBe("hibernating");
    expect(enumOr(parsed.state.presence, ["starting", "live", "detached", "exited", "unknown"] as const, "unknown")).toBe("unknown");
    expect(enumOr("_x.y", TOOL_KINDS, "other")).toBe("other");
  });

  test("unknown item bodies, events and content blocks are kept verbatim", () => {
    const body = { type: "_vendor.chart", data: [1, 2] };
    expect(ItemBodySchema.parse(body)).toEqual(body);
    expect(knownItemBody(body)).toBeUndefined();
    const event = { type: "_vendor.ping", x: 1 };
    expect(EventSchema.parse(event)).toEqual(event);
    expect(knownEvent(event)).toBeUndefined();
    expect(ITEM_TYPES).toContain("tool_call");
  });

  test("input parts are strict: an unknown part makes the input invalid", () => {
    expect(InputPartSchema.safeParse({ type: "text", text: "hi" }).success).toBe(true);
    expect(InputPartSchema.safeParse({ type: "video", ref: "x" }).success).toBe(false);
  });
});

describe("round trips", () => {
  test("items, subscribe results and raw records", () => {
    roundtrip(ItemBodySchema, {
      type: "tool_call",
      call_id: "c",
      name: "Bash",
      kind: "execute",
      title: "Run ls",
      status: "completed",
      input: { command: "ls" },
      content: [
        { type: "command", command: "ls", exit_code: 0, output: { text: "a", bytes: 1 } },
        { type: "_vendor.x", y: 1 },
      ],
      output: { text: "a…z", bytes: 9_000, truncated: "bridge" },
    });
    roundtrip(SubscribeResultSchema, { mode: "replay", cursor: { epoch: 2, seq: 7 } });
    roundtrip(RawRecordSchema, { seq: 1, channel: "screen", observed_at: AT, label: "permission@1", data: { text: "{}" }, term_seq: 3, file: { path: "/path/to/user/a.jsonl", offset: 0 } });
    expect(rawDataBytes(rawDataFromBytes(Uint8Array.of(0xff, 0x00)))).toEqual(Uint8Array.of(0xff, 0x00));
    expect(rawDataFromBytes(utf8Encode("é"))).toEqual({ text: "é" });
  });
});

describe("methods", () => {
  test("commands parse with their params; the session they target", () => {
    const parsed = CommandSchema.parse({ method: "session/prompt", params: { session: "s", input_id: "i", parts: [{ type: "text", text: "hi" }], ext: { _app: 1 } } });
    expect(commandSession(parsed)).toBe("s");
    expect(CommandSchema.safeParse({ method: "session/prompt", params: { session: "s", input_id: "i", parts: [] } }).success).toBe(false);
    expect(isExtensionMethod("_acme/report")).toBe(true);
    expect(isExtensionMethod("acme/report")).toBe(false);
  });

  test("every method has exactly one category, every error name one code", () => {
    expect(Object.keys(METHOD_CATEGORIES).sort()).toEqual([...COMMAND_METHODS].sort());
    const names = Object.values(ERROR_NAMES).flat();
    expect(new Set(names).size).toBe(names.length);
    expect(errorCodeOf("already_resolved")).toBe(-32010);
    expect(errorCodeOf("from_a_card")).toBe(-32004);
  });

  test("versions and ids", () => {
    expect(isDraftVersion(PROTOCOL_VERSION)).toBe(true);
    const id = uuidV7(
      Date.UTC(2026, 0, 1),
      Uint8Array.from({ length: 10 }, (_, i) => i * 17),
    );
    expect(isUuidV7(id)).toBe(true);
    expect(id.startsWith("019b")).toBe(true);
  });
});

describe("JSON Schema", () => {
  test("every protocol schema converts, and none degrades to an empty schema", () => {
    const schemas = toJsonSchemas(PROTOCOL_SCHEMAS);
    expect(Object.keys(schemas).sort()).toEqual(Object.keys(PROTOCOL_SCHEMAS).sort());
  });

  test("every method's parameters and result, every notification's and every capability's parameters have a named, described schema", () => {
    const names = new Map(Object.entries(PROTOCOL_SCHEMAS).map(([name, schema]) => [schema, name]));
    const problems: string[] = [];
    const check = (what: string, schema: z.ZodType) => {
      if (!names.has(schema)) problems.push(`${what} is not in PROTOCOL_SCHEMAS`);
      else if (schema.description === undefined) problems.push(`${what} (${names.get(schema)}) has no description`);
    };
    for (const method of COMMAND_METHODS) {
      check(`${method} params`, METHODS[method].params);
      check(`${method} result`, METHODS[method].result);
    }
    for (const [method, params] of Object.entries(NOTIFICATIONS)) check(`${method} params`, params);
    for (const [key, params] of Object.entries(CAPABILITY_PARAMS)) check(`${key} params`, params);
    expect(problems).toEqual([]);
    expect(names.get(METHODS["session/close"].params)).toBe("SessionCloseParams");
  });

  test("every exported schema is collected under its own name, except the scalar building blocks", () => {
    const inline = ["Bytes", "Counter", "Millis", "Positive", "Seq", "Timestamp", "UInt16"];
    const exported = Object.entries(protocol).filter(([key, value]) => key.endsWith("Schema") && value instanceof z.ZodType);
    expect(exported.length).toBeGreaterThan(100);
    const lost = exported.map(([key, value]) => [key.slice(0, -"Schema".length), value] as const).filter(([name, value]) => !inline.includes(name) && PROTOCOL_SCHEMAS[name] !== value);
    expect(lost.map(([name]) => name)).toEqual([]);
    expect(inline.filter((name) => Object.hasOwn(PROTOCOL_SCHEMAS, name))).toEqual([]);
  });
});

describe("JSON equality", () => {
  test("ignores the order of object keys and members holding undefined, not the order of arrays", () => {
    expect(jsonEqual({ a: 1, b: { c: [1, { d: 2, e: 3 }] } }, { b: { c: [1, { e: 3, d: 2 }] }, a: 1 })).toBe(true);
    expect(jsonEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(jsonEqual([1, undefined], [1, null])).toBe(true);
    expect(jsonEqual(undefined, undefined)).toBe(true);
    expect(jsonEqual([1, 2], [2, 1])).toBe(false);
    expect(jsonEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(jsonEqual({ a: null }, {})).toBe(false);
    expect(jsonEqual([], {})).toBe(false);
    expect(jsonEqual("1", 1)).toBe(false);
    expect(canonicalJson({ b: 1, a: { d: undefined, c: [{ z: 1, y: 2 }] } })).toBe('{"a":{"c":[{"y":2,"z":1}]},"b":1}');
  });

  test("a session diff does not depend on the order its objects were built in", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const session = SessionSchema.parse({
      id: "s",
      agent: { id: "x", support: "supported" },
      source: "terminal",
      state: { presence: "live", activity: "waiting", waiting_on: "permission", since: at, fresh: true },
      capabilities: {},
      created_at: at,
      updated_at: at,
      last_activity_at: at,
      ext: { _app: { a: 1, b: 2 } },
    });
    const rebuilt = { ...session, state: { fresh: true, since: at, waiting_on: "permission", activity: "waiting", presence: "live" }, ext: { _app: { b: 2, a: 1 } } };
    expect(diffSession(session, rebuilt)).toEqual({});
  });
});
