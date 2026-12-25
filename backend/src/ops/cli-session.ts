// A CLI letter carries its destination so cancel and follow-up calls keep addressing the original session.
import { isJsonObject, type JsonObject } from "@agent-bridge/protocol";

import { NODE_REQUEST_TIMEOUT_MS, PLUGIN_FETCH_TIMEOUT_MS, PLUGIN_PACKAGES_TIMEOUT_MS, PLUGIN_START_TIMEOUT_MS, PLUGIN_TOOL_TIMEOUT_MS } from "../shared/constants.js";
import { isCliAbpMethod, OPS, type OpSpec } from "./index.js";

const specs: Readonly<Record<string, OpSpec>> = OPS;
const PLUGIN_START_MS = 2 * PLUGIN_FETCH_TIMEOUT_MS + PLUGIN_PACKAGES_TIMEOUT_MS + 2 * PLUGIN_START_TIMEOUT_MS;
const SLOW_CALLS: Readonly<Record<string, number>> = {
  "plugin/library_add": NODE_REQUEST_TIMEOUT_MS + 3 * PLUGIN_FETCH_TIMEOUT_MS,
  "plugin/install": NODE_REQUEST_TIMEOUT_MS + PLUGIN_START_MS,
  "plugin/upgrade": NODE_REQUEST_TIMEOUT_MS + PLUGIN_START_MS,
  "plugin/call_tool": NODE_REQUEST_TIMEOUT_MS / 2 + PLUGIN_TOOL_TIMEOUT_MS,
};

/** The stable identity of a CLI mutation. request/get reads an ID without dispatching a write. */
export function cliWriteId(method: string, params: unknown): string | undefined {
  if (!isJsonObject(params)) return undefined;
  const id = isCliAbpMethod(method) ? (params.idempotency_key ?? params.input_id) : specs[method]?.audit ? params.request_id : undefined;
  return typeof id === "string" ? id : undefined;
}

/** How long a device waits for the hub's answer: longer where the hub itself waits for a plugin or a download. */
export function cliCallTimeoutMs(op: string): number {
  return SLOW_CALLS[op] ?? NODE_REQUEST_TIMEOUT_MS;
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
