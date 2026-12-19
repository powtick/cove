// Pure M1 settings operations: per-domain notification switches (`client/notify_prefs`,
// `client/set_notify_prefs`), leaving a domain (`hub.leave` + cache drop), and domain connection/version
// notice classification (`outdated`, `hub_outdated`, `credential_revoked`, `wrong_hub`).

import { COVE_API_VERSION, type OpResult } from "@cove/backend/ops";
import type { HubBridge, HubResult } from "../../../shared/bridge";
import { call } from "./cove";
import type { DomainEntry, HubData, HubDataRuntime } from "./hub";
import { CoveError } from "./link";

export type NotifyPrefs = OpResult<"client/notify_prefs">["prefs"];

/**
 * The domains whose hub has the push module on, as their last hello (or the cache's) says: the only ones the
 * notification settings list (push.md: with push off a client shows no notification settings).
 */
export function pushDomains(hub: HubData): string[] {
  return hub.order.filter((hubId) => hub.domains[hubId]?.hello?.modules.includes("push") === true);
}

export type DomainNotice =
  | { readonly kind: "client_outdated"; readonly minVersion?: string }
  | { readonly kind: "hub_outdated"; readonly hubVersion?: string }
  | { readonly kind: "credential_revoked" }
  | { readonly kind: "credential_unreadable" }
  | { readonly kind: "wrong_hub" };

function noticeFromState(state: DomainEntry["state"]): DomainNotice | null {
  switch (state.kind) {
    case "outdated":
      return { kind: "client_outdated", ...(state.min_version ? { minVersion: state.min_version } : {}) };
    case "hub_outdated":
      return { kind: "hub_outdated", ...(state.hub_version ? { hubVersion: state.hub_version } : {}) };
    case "signed_out":
      return state.reason === "credential_revoked" ? { kind: "credential_revoked" } : null;
    case "waiting":
      return state.error === "pin_mismatch" || state.error === "wrong_hub" ? { kind: "wrong_hub" } : null;
    default:
      return null;
  }
}

function noticeFromRefused(refused: NonNullable<DomainEntry["refused"]>): DomainNotice | null {
  if (refused.name === "client_outdated") {
    const minVersion = typeof refused.data.min_version === "string" ? refused.data.min_version : undefined;
    return { kind: "client_outdated", ...(minVersion ? { minVersion } : {}) };
  }
  if (refused.name === "unsupported_version") {
    const api = Array.isArray(refused.data.api) ? refused.data.api.filter((v): v is number => typeof v === "number") : [];
    return api.length > 0 && api.every((v) => v < COVE_API_VERSION) ? { kind: "hub_outdated" } : { kind: "client_outdated" };
  }
  return null;
}

/** Classifies a domain entry's connection / handshake refusal state into an actionable notice banner. */
export function domainNoticeOf(entry: Pick<DomainEntry, "state" | "refused"> & { readonly info?: Pick<DomainEntry["info"], "credential_unreadable"> }): DomainNotice | null {
  if (entry.info?.credential_unreadable === true) return { kind: "credential_unreadable" };
  return noticeFromState(entry.state) ?? (entry.refused ? noticeFromRefused(entry.refused) : null);
}

/** The request that issued a code, independent of the code or the device that uses it. */
export interface PairingRequest {
  readonly domain: string;
  readonly kind: "node" | "client";
  readonly requestId: string;
}

export function samePairingRequest(current: PairingRequest | null, request: PairingRequest): boolean {
  return current?.domain === request.domain && current.kind === request.kind && current.requestId === request.requestId;
}

/** A code is minted once per drawer opening. Keep the node's command separate from its one-use token. */
export async function createPairingOp(runtime: HubDataRuntime, { domain, kind, requestId }: PairingRequest, now: () => number = Date.now) {
  const link = runtime.link(domain);
  if (!link?.ready) throw new CoveError("not_connected");
  const params = { request_id: requestId };
  const created = kind === "node" ? await call(link, "node/create_join", params) : await call(link, "client/create_pairing", params);
  const expiresAt = Date.parse(created.expires_at);
  if (!Number.isFinite(expiresAt)) throw new CoveError("bad_response");
  const remaining = Math.max(0, Math.ceil((expiresAt - now()) / 1000));
  const value =
    "token" in created
      ? { code: created.token, command: created.command, ...(created.windows_command ? { windowsCommand: created.windows_command } : {}) }
      : { code: created.code, link: created.link };
  return { ...value, expiresAt, remaining };
}

/** Reads the caller's notification switches on `hubId` via `_cove/client/notify_prefs`. */
export async function fetchNotifyPrefsOp(runtime: HubDataRuntime, hubId: string): Promise<NotifyPrefs> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const res = await call(link, "client/notify_prefs", {});
  return res.prefs;
}

/** Updates the caller's notification switches on `hubId` via `_cove/client/set_notify_prefs`. */
export async function setNotifyPrefsOp(runtime: HubDataRuntime, hubId: string, prefs: NotifyPrefs): Promise<NotifyPrefs> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const res = await call(link, "client/set_notify_prefs", { prefs });
  return res.prefs;
}

/**
 * Leaves a domain on this device only: asks main (`hub.leave`) to revoke this client's credential if reachable
 * and remove the domain from `DomainStore`, then drops the local IndexedDB cache and refreshes the runtime.
 * Other clients of the domain are not affected.
 */
export async function leaveDomainOp(bridge: Pick<HubBridge, "leave">, runtime: HubDataRuntime, hubId: string): Promise<HubResult<{ revoked: boolean }>> {
  const res = await bridge.leave(hubId);
  if (!res.ok) return res;
  await runtime.forget(hubId);
  return res;
}
