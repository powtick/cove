/**
 * JSON-RPC 2.0 messages.
 *
 * Parsing is strict about the message shape and tolerant of extra members:
 * unknown members are ignored.
 */

import { err, isJsonObject, type JsonObject, type JsonValue, ok, type Result, utf8DecodeStrict, utf8Encode } from "@agent-bridge/protocol";
import { encodeFrame, FrameKind } from "./frame.js";

/**
 * Request id: a string or an integer. Fractional ids are allowed by JSON-RPC
 * but discouraged; they are rejected here, as are integers outside the safe
 * range.
 */
export type RequestId = string | number;

/** JSON-RPC error object. */
export interface ErrorObject {
  /** Error code. */
  code: number;
  /** Short description. */
  message: string;
  /** Additional data. */
  data?: JsonValue;
}

/** Standard JSON-RPC 2.0 error codes. */
export const RpcErrorCode = {
  /** Invalid JSON was received. */
  ParseError: -32700,
  /** The JSON sent is not a valid request object. */
  InvalidRequest: -32600,
  /** The method does not exist or is not available. */
  MethodNotFound: -32601,
  /** Invalid method parameters. */
  InvalidParams: -32602,
  /** Internal error. */
  InternalError: -32603,
} as const;

/** A request: expects a response with the same id. */
export interface Request {
  readonly kind: "request";
  /** Request id. */
  id: RequestId;
  /** Method name. */
  method: string;
  /** Parameters (object or array), if any. */
  params?: JsonObject | JsonValue[];
}

/** A notification: no id, no response. */
export interface Notification {
  readonly kind: "notification";
  /** Method name. */
  method: string;
  /** Parameters (object or array), if any. */
  params?: JsonObject | JsonValue[];
}

/** A successful response. */
export interface SuccessResponse {
  readonly kind: "response";
  /** Id of the request being answered; `null` only when it could not be determined. */
  id: RequestId | null;
  /** The result. */
  result: JsonValue;
}

/** An error response. */
export interface ErrorResponse {
  readonly kind: "response";
  /** Id of the request being answered; `null` only when it could not be determined. */
  id: RequestId | null;
  /** The error. */
  error: ErrorObject;
}

/** A response to a request. */
export type Response = SuccessResponse | ErrorResponse;

/** Any single JSON-RPC message. */
export type Message = Request | Notification | Response;

/** What one JSON text may contain: one message or a batch. */
export type Packet = { readonly kind: "single"; readonly message: Message } | { readonly kind: "batch"; readonly messages: Message[] };

/** Errors from parsing JSON-RPC payloads. */
export type WireError = { readonly kind: "json"; readonly message: string } | { readonly kind: "invalid"; readonly message: string };

/** Whether a response carries an error. */
export function isErrorResponse(response: Response): response is ErrorResponse {
  return "error" in response;
}

/** A request. */
export function request(id: RequestId, method: string, params?: JsonObject | JsonValue[]): Request {
  return params === undefined ? { kind: "request", id, method } : { kind: "request", id, method, params };
}

/** A notification. */
export function notification(method: string, params?: JsonObject | JsonValue[]): Notification {
  return params === undefined ? { kind: "notification", method } : { kind: "notification", method, params };
}

/** A successful response. */
export function success(id: RequestId | null, result: JsonValue): SuccessResponse {
  return { kind: "response", id, result };
}

/** An error response. */
export function failure(id: RequestId | null, error: ErrorObject): ErrorResponse {
  return { kind: "response", id, error };
}

/** An error object. */
export function errorObject(code: number, message: string, data?: JsonValue): ErrorObject {
  return data === undefined ? { code, message } : { code, message, data };
}

const invalid = (message: string): Result<never, WireError> => err({ kind: "invalid", message });

function parseId(value: unknown): Result<RequestId | null, WireError> {
  if (value === null) return ok(null);
  if (typeof value === "string") return ok(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return ok(value);
  return invalid("id must be a string, an integer or null");
}

function parseError(value: unknown): Result<ErrorObject, WireError> {
  if (!isJsonObject(value)) return invalid("`error` must be an object");
  const { code, message, data } = value;
  if (typeof code !== "number" || !Number.isSafeInteger(code)) return invalid("`error.code` must be an integer");
  if (typeof message !== "string") return invalid("`error.message` must be a string");
  return ok(errorObject(code, message, data));
}

/** Parses one message from a JSON value. */
export function parseMessage(value: unknown): Result<Message, WireError> {
  if (!isJsonObject(value)) return invalid("message is not an object");
  if (value.jsonrpc !== "2.0") return invalid("missing or wrong `jsonrpc` version");

  let params: JsonObject | JsonValue[] | undefined;
  if ("params" in value) {
    const p = value.params;
    if (typeof p !== "object" || p === null) return invalid("`params` must be an object or array");
    params = p;
  }

  let id: RequestId | null | undefined;
  if ("id" in value) {
    const parsed = parseId(value.id);
    if (!parsed.ok) return parsed;
    id = parsed.value;
  }

  if ("method" in value) {
    const method = value.method;
    if (typeof method !== "string") return invalid("`method` must be a string");
    if (id === undefined) return ok(notification(method, params));
    if (id === null) return invalid("request id must not be null");
    return ok(request(id, method, params));
  }

  if (id === undefined) return invalid("response without `id`");
  const hasResult = "result" in value;
  const hasError = "error" in value;
  if (hasResult === hasError) return invalid("response must have exactly one of `result` and `error`");
  if (hasResult) return ok(success(id, value.result as JsonValue));
  const error = parseError(value.error);
  if (!error.ok) return error;
  return ok(failure(id, error.value));
}

/** Parses a JSON text (UTF-8 bytes or a string) into a message or a batch. */
export function parsePacket(input: Uint8Array | string): Result<Packet, WireError> {
  let text: string;
  if (typeof input === "string") {
    text = input;
  } else {
    const decoded = utf8DecodeStrict(input);
    if (decoded === undefined) return err({ kind: "json", message: "payload is not valid UTF-8" });
    text = decoded;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return err({ kind: "json", message: error instanceof Error ? error.message : String(error) });
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return invalid("empty batch");
    const messages: Message[] = [];
    for (const item of value) {
      const parsed = parseMessage(item);
      if (!parsed.ok) return parsed;
      messages.push(parsed.value);
    }
    return ok({ kind: "batch", messages });
  }
  const parsed = parseMessage(value);
  return parsed.ok ? ok({ kind: "single", message: parsed.value }) : parsed;
}

/** The JSON form of a message, with `jsonrpc` first. */
export function messageToJson(message: Message): JsonObject {
  switch (message.kind) {
    case "request": {
      const out: JsonObject = { jsonrpc: "2.0", id: message.id, method: message.method };
      if (message.params !== undefined) out.params = message.params;
      return out;
    }
    case "notification": {
      const out: JsonObject = { jsonrpc: "2.0", method: message.method };
      if (message.params !== undefined) out.params = message.params;
      return out;
    }
    case "response": {
      if (isErrorResponse(message)) {
        const error: JsonObject = { code: message.error.code, message: message.error.message };
        if (message.error.data !== undefined) error.data = message.error.data;
        return { jsonrpc: "2.0", id: message.id, error };
      }
      return { jsonrpc: "2.0", id: message.id, result: message.result };
    }
  }
}

/** Serializes a message to compact UTF-8 JSON. */
export function encodeMessage(message: Message): Uint8Array {
  return utf8Encode(JSON.stringify(messageToJson(message)));
}

/** Serializes a message into one JSON-RPC frame (kind `Rpc`, channel 0). */
export function encodeRpc(message: Message): Uint8Array {
  return encodeFrame(FrameKind.Rpc, 0, encodeMessage(message));
}
