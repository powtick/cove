// A CLI letter carries its destination so cancel and follow-up calls keep addressing the original session.
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";

import { isCliAbpMethod, OPS, type OpSpec } from "./index.js";

const specs: Readonly<Record<string, OpSpec>> = OPS;

/** The stable identity of a CLI mutation. request/get reads an ID without dispatching a write. */
export function cliWriteId(method: string, params: unknown): string | undefined {
  if (!isJsonObject(params)) return undefined;
  const id = isCliAbpMethod(method) ? (params.idempotency_key ?? params.input_id) : specs[method]?.audit ? params.request_id : undefined;
  return typeof id === "string" ? id : undefined;
}

export function lostCliReply(requestId: string | undefined, message: string) {
  return requestId ? { name: "result_unknown", request_id: requestId, retryable: false, message } : { name: "host_unreachable", retryable: true, message };
}

export function sessionOfLetter(id: string): string | undefined {
  const separator = id.indexOf(":");
  return separator > 0 ? id.slice(0, separator) : undefined;
}

export function addressCliSession(method: string, params: JsonObject, id: string): JsonObject {
  const input = params.input_id;
  if (method === "session/prompt" && typeof input === "string") {
    const separator = input.indexOf(":");
    if (separator > 0 && input.slice(0, separator) === params.session) return { ...params, session: id, input_id: id + input.slice(separator) };
  }
  return { ...params, session: id };
}
