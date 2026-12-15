// The frames of one connection (abp/spec/protocol/wire.md): the gateway opens every frame to see which method
// it carries, and writes the answers it gives itself. Pure: bytes in, bytes out, no state.

import { isJsonObject, type JsonObject, type JsonValue } from "@agent-bridge/protocol";
import { encodeRpc, errorObject, type Frame, FrameKind, failure, type Message, notification, parsePacket, type RequestId, success } from "@agent-bridge/wire";

import { codeOf, ERRORS, isErrorName } from "../../ops/index.js";

/** Parameters as they travel: JSON-RPC allows an object or an array. */
export type Params = JsonObject | JsonValue[];

/** What a frame from a client carries. */
export type Incoming =
  /** A request: the gateway decides it. */
  | { readonly kind: "call"; readonly id: RequestId; readonly method: string; readonly params?: Params }
  /** A response (to the aggregator's `ping`) or a notification: passed on as it came. */
  | { readonly kind: "relay"; readonly frame: Uint8Array }
  | { readonly kind: "terminal_input"; readonly channel: number; readonly frame: Uint8Array }
  /** A frame kind this version does not know: skipped (wire.md). */
  | { readonly kind: "skip" }
  /** Not one message the gateway can act on; answered with `id: null`. */
  | { readonly kind: "unreadable"; readonly error: "parse_error" | "invalid_request" };

export function readFrame(frame: Frame, raw: Uint8Array): Incoming {
  if (frame.kind === FrameKind.TerminalInput) return { kind: "terminal_input", channel: frame.channel, frame: raw };
  if (frame.kind !== FrameKind.Rpc) return { kind: "skip" };
  const packet = parsePacket(frame.payload);
  if (!packet.ok) return { kind: "unreadable", error: packet.error.kind === "json" ? "parse_error" : "invalid_request" };
  // A batch cannot be authorized message by message without reordering it; ABP clients never send one.
  if (packet.value.kind === "batch") return { kind: "unreadable", error: "invalid_request" };
  const message = packet.value.message;
  if (message.kind === "request") return { kind: "call", id: message.id, method: message.method, ...(message.params === undefined ? {} : { params: message.params }) };
  return { kind: "relay", frame: raw };
}

/** What a frame from the aggregator carries, as far as the gateway looks. */
export type Outgoing =
  | { readonly kind: "request"; readonly message: Extract<Message, { kind: "request" }> }
  | { readonly kind: "response"; readonly message: Extract<Message, { kind: "response" }> }
  | { readonly kind: "hosts_changed"; readonly params: JsonObject }
  | { readonly kind: "other" };

export function readUpstream(frame: Frame): Outgoing {
  if (frame.kind !== FrameKind.Rpc) return { kind: "other" };
  const packet = parsePacket(frame.payload);
  if (!packet.ok || packet.value.kind !== "single") return { kind: "other" };
  const { message } = packet.value;
  if (message.kind === "request") return { kind: "request", message };
  if (message.kind === "response") return { kind: "response", message };
  if (message.kind === "notification" && message.method === "hosts/changed" && isJsonObject(message.params)) return { kind: "hosts_changed", params: message.params };
  return { kind: "other" };
}

/** One JSON-RPC message as a frame. */
export function rpcFrame(message: Message): Uint8Array {
  return encodeRpc(message);
}

export function resultFrame(id: RequestId, result: JsonValue): Uint8Array {
  return rpcFrame(success(id, result));
}

/**
 * An error answer. The code is the name's ABP class and `data.name` the stable detail (api.md §1.7);
 * `retryable` is always written, so a client never has to know the default.
 */
export function errorFrame(id: RequestId | null, name: string, data?: JsonObject): Uint8Array {
  return rpcFrame(failure(id, errorObject(codeOf(name), name, errorData(name, data))));
}

export function errorData(name: string, extra?: JsonObject): JsonObject {
  const retryable = isErrorName(name) ? ERRORS[name].retryable : false;
  return { name, retryable, ...extra };
}

export function abpErrorName(data: JsonValue | undefined): string {
  return isJsonObject(data) && typeof data.name === "string" ? data.name : "internal";
}

export function notifyFrame(method: string, params: JsonObject): Uint8Array {
  return rpcFrame(notification(method, params));
}

/** A request as it goes on to the aggregator, with the parameters the gateway stamped. */
export function callFrame(id: RequestId, method: string, params: Params | undefined): Uint8Array {
  return rpcFrame(params === undefined ? { kind: "request", id, method } : { kind: "request", id, method, params });
}

/** The `ext` of a call, when it has one the gateway can read. */
export function extOf(params: Params | undefined): JsonObject | undefined {
  if (params === undefined || Array.isArray(params)) return undefined;
  const ext = params.ext;
  return isJsonObject(ext) ? ext : undefined;
}

/** A field of a call's parameters, when it is a string (the session, device or task a request is about). */
export function stringOf(params: Params | undefined, field: string): string | undefined {
  if (params === undefined || Array.isArray(params)) return undefined;
  const value = params[field];
  return typeof value === "string" ? value : undefined;
}

/** The terminal channel a result names, directly (`terminal/attach`, `terminal/take_control`). */
export function channelOf(result: JsonValue | undefined): number | undefined {
  if (!isJsonObject(result)) return undefined;
  return typeof result.channel === "number" ? result.channel : undefined;
}
