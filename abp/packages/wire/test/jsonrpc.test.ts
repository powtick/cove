import { expect, test } from "bun:test";

import { utf8Encode } from "@agent-bridge/protocol";

import { encodeMessage, encodeRpc, errorObject, failure, isErrorResponse, type Message, messageToJson, notification, parseMessage, parsePacket, RpcErrorCode, request, success } from "../src/index.js";

function parseOne(value: unknown): Message {
  const packet = parsePacket(JSON.stringify(value));
  if (!packet.ok) throw new Error(`parse failed: ${packet.error.message}`);
  if (packet.value.kind !== "single") throw new Error("unexpected batch");
  return packet.value.message;
}

test("classifies messages", () => {
  const req = parseOne({ jsonrpc: "2.0", id: 1, method: "m", params: {} });
  expect(req).toEqual({ kind: "request", id: 1, method: "m", params: {} });
  expect(parseOne({ jsonrpc: "2.0", method: "m" })).toEqual({ kind: "notification", method: "m" });
  expect(parseOne({ jsonrpc: "2.0", id: "a", result: null })).toEqual({ kind: "response", id: "a", result: null });
  const res = parseOne({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  if (res.kind !== "response" || !isErrorResponse(res)) throw new Error("expected an error response");
  expect(res.id).toBeNull();
  expect(res.error.code).toBe(RpcErrorCode.ParseError);
});

test("round trips", () => {
  const messages: Message[] = [
    request(7, "session/subscribe", { session: "s1" }),
    notification("session/event"),
    notification("batch/params", [1, "two"]),
    success("x", { ok: true }),
    success(1, null),
    failure(3, errorObject(RpcErrorCode.MethodNotFound, "no")),
    failure(null, errorObject(RpcErrorCode.InvalidParams, "bad", { field: "text" })),
  ];
  for (const message of messages) {
    const bytes = encodeMessage(message);
    expect(parsePacket(bytes)).toEqual({ ok: true, value: { kind: "single", message } });
    expect(parseMessage(JSON.parse(JSON.stringify(messageToJson(message))))).toEqual({ ok: true, value: message });
  }
});

test("serializes with jsonrpc first and keeps a null result", () => {
  expect(JSON.stringify(messageToJson(request(1, "m", { a: 1 })))).toBe('{"jsonrpc":"2.0","id":1,"method":"m","params":{"a":1}}');
  expect(JSON.stringify(messageToJson(notification("m")))).toBe('{"jsonrpc":"2.0","method":"m"}');
  expect(JSON.stringify(messageToJson(success(2, null)))).toBe('{"jsonrpc":"2.0","id":2,"result":null}');
  expect(JSON.stringify(messageToJson(failure(2, errorObject(-1, "x"))))).toBe('{"jsonrpc":"2.0","id":2,"error":{"code":-1,"message":"x"}}');
});

test("a message becomes one JSON-RPC frame: kind Rpc, channel 0", () => {
  const frame = encodeRpc(notification("m", { a: 1 }));
  expect(Array.from(frame.slice(0, 8))).toEqual([1, 1, 0, 0, 0, 0, 0, 47]);
  expect([...frame.slice(8)]).toEqual([...utf8Encode('{"jsonrpc":"2.0","method":"m","params":{"a":1}}')]);
});

test("ignores unknown members", () => {
  expect(parseOne({ jsonrpc: "2.0", method: "m", _trace: "abc" }).kind).toBe("notification");
  const res = parseOne({ jsonrpc: "2.0", id: 1, error: { code: 1, message: "x", extra: true } });
  expect(res).toEqual({ kind: "response", id: 1, error: { code: 1, message: "x" } });
});

test("parses batches", () => {
  const packet = parsePacket('[{"jsonrpc":"2.0","method":"a"},{"jsonrpc":"2.0","id":1,"result":1}]');
  if (!packet.ok || packet.value.kind !== "batch") throw new Error("expected a batch");
  expect(packet.value.messages.length).toBe(2);
  expect(parsePacket("[]").ok).toBe(false);
  const bad = parsePacket('[{"jsonrpc":"2.0","method":"a"},{"id":1}]');
  expect(bad.ok).toBe(false);
});

test("rejects invalid messages", () => {
  for (const bad of [
    { id: 1, method: "m" },
    { jsonrpc: "1.0", id: 1, method: "m" },
    { jsonrpc: "2.0", id: 1, method: "m", params: 3 },
    { jsonrpc: "2.0", id: 1, method: "m", params: null },
    { jsonrpc: "2.0", id: null, method: "m" },
    { jsonrpc: "2.0", id: 1.5, method: "m" },
    { jsonrpc: "2.0", id: true, method: "m" },
    { jsonrpc: "2.0", id: 1, method: 7 },
    { jsonrpc: "2.0", id: 1 },
    { jsonrpc: "2.0", id: 1, result: 1, error: { code: 1, message: "x" } },
    { jsonrpc: "2.0", result: 1 },
    { jsonrpc: "2.0", id: 1, error: { code: "1", message: "x" } },
    { jsonrpc: "2.0", id: 1, error: { code: 1 } },
    { jsonrpc: "2.0", id: 1, error: "boom" },
    "not an object",
  ]) {
    const result = parsePacket(JSON.stringify(bad));
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.kind).toBe("invalid");
  }
  const broken = parsePacket("{");
  expect(broken.ok).toBe(false);
  if (!broken.ok) expect(broken.error.kind).toBe("json");
});

test("rejects payloads that are not UTF-8", () => {
  const result = parsePacket(Uint8Array.from([...utf8Encode('{"jsonrpc":"2.0","method":"'), 0xff, ...utf8Encode('"}')]));
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error.kind).toBe("json");
});
