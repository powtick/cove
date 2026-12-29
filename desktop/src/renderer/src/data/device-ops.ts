// Device and domain writes. The subscribed domain and device rows are authoritative.
import type { Device, Domain } from "@cove/backend/ops";
import type { SetupKind } from "../devices/setups";
import { call } from "./cove";
import type { HubDataRuntime } from "./hub";
import { CoveError } from "./link";
import type { IdGenerator } from "./session-actions";

const DEFAULT_IDS: IdGenerator = { next: () => crypto.randomUUID() };

/** Calls `_cove/device/rename` using the device's current optimistic `version`. */
export async function renameDeviceOp(runtime: HubDataRuntime, hubId: string, deviceId: string, name: string): Promise<Device> {
  const trimmed = name.trim();
  if (!trimmed) throw new CoveError("invalid_params", { field: "name" });
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const device = runtime.store.getState().domains[hubId]?.data.devices[deviceId];
  if (!device) throw new CoveError("not_found");
  const res = await call(link, "device/rename", { device: deviceId, name: trimmed, version: device.version });
  return res.device;
}

/** Calls `_cove/domain/rename`. */
export async function renameDomainOp(runtime: HubDataRuntime, hubId: string, name: string): Promise<Domain> {
  const trimmed = name.trim();
  if (!trimmed) throw new CoveError("invalid_params", { field: "name" });
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const res = await call(link, "domain/rename", { name: trimmed });
  return res.domain;
}

/** Calls `_cove/domain/set_logo`: an uploaded picture's ref, or none to take the logo away. */
export async function setDomainLogoOp(runtime: HubDataRuntime, hubId: string, logo?: string): Promise<Domain> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const res = await call(link, "domain/set_logo", logo === undefined ? {} : { logo });
  return res.domain;
}

export type BackupSettingsPatch = Partial<Domain["settings"]["backup"]["value"]>;
export type ConnectionSettingsPatch = Partial<Domain["settings"]["connection"]["value"]>;

/** Calls `_cove/domain/update_settings` for `backup` with optimistic `version`. */
export async function updateBackupSettingsOp(runtime: HubDataRuntime, hubId: string, patch: BackupSettingsPatch): Promise<Domain> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const domain = runtime.store.getState().domains[hubId]?.data.domain;
  if (!domain) throw new CoveError("not_found");
  const current = domain.settings.backup;
  const res = await call(link, "domain/update_settings", {
    key: "backup",
    value: { ...current.value, ...patch },
    version: current.version,
  });
  return res.domain;
}

/** Calls `_cove/domain/update_settings` for `connection` with optimistic `version`. */
export async function updateConnectionSettingsOp(runtime: HubDataRuntime, hubId: string, patch: ConnectionSettingsPatch): Promise<Domain> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  const domain = runtime.store.getState().domains[hubId]?.data.domain;
  if (!domain) throw new CoveError("not_found");
  const current = domain.settings.connection;
  const res = await call(link, "domain/update_settings", {
    key: "connection",
    value: { ...current.value, ...patch },
    version: current.version,
  });
  return res.domain;
}

export type BackupRunOutcome = { readonly ok: true; readonly domain: Domain; readonly requestId: string } | { readonly ok: false; readonly error: unknown; readonly requestId: string };

/** Calls `_cove/backup/run` with an idempotent `request_id`; never auto-replays on `connection_lost`. */
export async function runBackupOp(runtime: HubDataRuntime, hubId: string, options: { requestId?: string; ids?: IdGenerator } = {}): Promise<BackupRunOutcome> {
  const link = runtime.link(hubId);
  const requestId = options.requestId ?? (options.ids ?? DEFAULT_IDS).next();
  if (!link?.ready) return { ok: false, error: new CoveError("not_connected"), requestId };
  try {
    const res = await call(link, "backup/run", { request_id: requestId });
    return { ok: true, domain: res.domain, requestId };
  } catch (error) {
    return { ok: false, error, requestId };
  }
}

/** Calls `_cove/client/revoke` to revoke another client's credential on the hub. */
export async function revokeClientOp(runtime: HubDataRuntime, hubId: string, clientId: string): Promise<void> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  await call(link, "client/revoke", { client: clientId });
}

/** Starts a release check now; its progress and result arrive on the `domain` topic. */
export async function checkUpdatesOp(runtime: HubDataRuntime, hubId: string) {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  return call(link, "update/check", {});
}

/** Run exactly the version confirmed by the user. Retry always restarts the whole round. */
export async function updateDevicesOp(runtime: HubDataRuntime, hubId: string, version: string | null, requestId: string) {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  return version === null ? call(link, "update/retry", { request_id: requestId }) : call(link, "update/start", { request_id: requestId, version });
}

/**
 * Starts installing, updating or signing in to an agent; the session of its terminal. When a setup of that agent is
 * already running, whoever started it, that one.
 */
export async function startSetupOp(runtime: HubDataRuntime, hubId: string, setup: { device: string; agent: string; kind: SetupKind }, requestId: string): Promise<string> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  try {
    const { session } = await call(link, `agent/${setup.kind}`, { request_id: requestId, device: setup.device, agent: setup.agent });
    return session;
  } catch (error) {
    if (error instanceof CoveError && error.name === "setup_in_progress" && typeof error.data.session === "string") return error.data.session;
    throw error;
  }
}

/** Ends a setup's program. */
export async function stopSetupOp(runtime: HubDataRuntime, hubId: string, session: string): Promise<void> {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  await link.command({ method: "session/close", params: { session, mode: "terminate" } });
}

export async function removeNodeOp(runtime: HubDataRuntime, hubId: string, device: string, requestId: string) {
  const link = runtime.link(hubId);
  if (!link?.ready) throw new CoveError("not_connected");
  return call(link, "node/remove", { request_id: requestId, device });
}
