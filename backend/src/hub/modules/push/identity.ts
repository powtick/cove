import { sha256Hex } from "../../../platform/crypto.js";
import { pushId } from "../../../platform/push-encryption.js";
import type { PushKind, PushLocation } from "../../../shared/schemas/push.js";

export function notificationKey(domain: string, session: string, kind: PushKind, request: string): string {
  return sha256Hex(JSON.stringify([domain, session, kind === "pending" ? "interaction" : "turn", request]));
}

export function notificationIdentity(location: PushLocation, kind: PushKind) {
  return { key: notificationKey(location.domain, location.session, kind, location.request), id: pushId(location) };
}

/** Distinct from a turn id. A resumed agent can fail again under the same agent id. */
export function backgroundRequest(task: string, start: string | undefined): string {
  return "background:" + sha256Hex(JSON.stringify([task, start]));
}
