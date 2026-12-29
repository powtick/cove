// Renderer-only wrappers around `device-ops.ts` bound to the Electron `live` runtime and `OpsBanner`.

import { type Client, SHARED_CONSTANTS } from "@cove/backend/ops";
import type { SetupKind } from "../devices/setups";
import { bridge } from "../platform/electron";
import { recordWriteFailure } from "./actions";
import {
  type BackupSettingsPatch,
  type ConnectionSettingsPatch,
  checkUpdatesOp,
  removeNodeOp,
  renameDeviceOp,
  renameDomainOp,
  revokeClientOp,
  runBackupOp,
  setDomainLogoOp,
  startSetupOp,
  stopSetupOp,
  updateBackupSettingsOp,
  updateConnectionSettingsOp,
  updateDevicesOp,
} from "./device-ops";
import { CoveError } from "./link";
import { live } from "./live";
import { useOpsState } from "./ops-state";
import { unscoped } from "./view";

/** Returns the resource warn/critical percent thresholds for `hubId` (from `_cove/hello` or defaults). */
export function resourceThresholdsFor(hubId: string | undefined): { readonly warn: number; readonly critical: number } {
  const c = hubId ? live?.store.getState().domains[hubId]?.hello?.constants : undefined;
  return {
    warn: c?.resource_warn_percent ?? SHARED_CONSTANTS.resource_warn_percent,
    critical: c?.resource_critical_percent ?? SHARED_CONSTANTS.resource_critical_percent,
  };
}

/** Returns paired client rows for `(hubId, scopedDeviceId)` from live hub state. */
export function deviceClientsOnHub(hubId: string, scopedDeviceId: string): readonly Client[] {
  const raw = unscoped(scopedDeviceId);
  if (!raw || raw.hub !== hubId) return [];
  return live?.store.getState().domains[hubId]?.data.devices[raw.id]?.clients ?? [];
}

/** Renames a device via `_cove/device/rename`, surfacing inline errors on `device:<scopedId>`. */
export async function renameDeviceOnHub(scopedDeviceId: string, name: string): Promise<boolean> {
  const raw = unscoped(scopedDeviceId);
  if (!live || !raw) return false;
  const opKey = `device:${scopedDeviceId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await renameDeviceOp(live, raw.hub, raw.id, name);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId: raw.hub, op: "_cove/device/rename", error });
    return false;
  }
}

/** Renames a domain via `_cove/domain/rename`, surfacing inline errors on `domain:<hubId>`. */
export async function renameDomainOnHub(hubId: string, name: string): Promise<boolean> {
  if (!live) return false;
  const opKey = `domain:${hubId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await renameDomainOp(live, hubId, name);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId, op: "_cove/domain/rename", error });
    return false;
  }
}

/** Uploads the picture and makes it the domain's logo, or takes the logo away; errors show on `domain:<hubId>`. */
export async function setDomainLogoOnHub(hubId: string, picture: Blob | null): Promise<void> {
  const upload = bridge()?.hub.uploadFile;
  if (!live || !upload) return;
  const opKey = `domain:${hubId}`;
  useOpsState.getState().clearError(opKey);
  try {
    if (!picture) {
      await setDomainLogoOp(live, hubId);
      return;
    }
    const sent = await upload({ hub_id: hubId, name: "logo.png", mime: picture.type, bytes: new Uint8Array(await picture.arrayBuffer()) });
    if (!sent.ok) throw new CoveError(sent.error.name, sent.error.data ?? {});
    await setDomainLogoOp(live, hubId, sent.value.ref);
  } catch (error) {
    recordWriteFailure(opKey, { hubId, op: "_cove/domain/set_logo", error });
  }
}

/** Updates domain backup settings via `_cove/domain/update_settings`, surfacing inline errors. */
export async function updateBackupSettingsOnHub(hubId: string, patch: BackupSettingsPatch): Promise<boolean> {
  if (!live) return false;
  const opKey = `domain:${hubId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await updateBackupSettingsOp(live, hubId, patch);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId, op: "_cove/domain/update_settings", error });
    return false;
  }
}

/** Updates domain connection settings via `_cove/domain/update_settings`, surfacing inline errors. */
export async function updateConnectionSettingsOnHub(hubId: string, patch: ConnectionSettingsPatch): Promise<boolean> {
  if (!live) return false;
  const opKey = `domain:${hubId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await updateConnectionSettingsOp(live, hubId, patch);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId, op: "_cove/domain/update_settings", error });
    return false;
  }
}

/** Starts a backup immediately via `_cove/backup/run`, with `result_unknown` reconciliation support. */
export async function runBackupOnHub(hubId: string): Promise<boolean> {
  if (!live) return false;
  const opKey = `domain:${hubId}`;
  useOpsState.getState().clearError(opKey);
  const outcome = await runBackupOp(live, hubId);
  if (outcome.ok) {
    useOpsState.getState().clearUnknown(opKey);
    return true;
  }
  recordWriteFailure(opKey, { hubId, op: "_cove/backup/run", error: outcome.error, requestId: outcome.requestId });
  return false;
}

/** Revokes another client's credential via `_cove/client/revoke`, surfacing inline errors. */
export async function revokeClientOnHub(hubId: string, scopedDeviceId: string, clientId: string): Promise<boolean> {
  if (!live) return false;
  const opKey = `device:${scopedDeviceId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await revokeClientOp(live, hubId, clientId);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId, op: "_cove/client/revoke", error });
    return false;
  }
}

/** Starts a setup on a node; the session of its terminal, or `undefined` with the error shown on the device's pages. */
export async function startSetupOnHub(scopedDeviceId: string, agent: string, kind: SetupKind): Promise<string | undefined> {
  const raw = unscoped(scopedDeviceId);
  if (!live || !raw) return undefined;
  const opKey = `device:${scopedDeviceId}`;
  const requestId = crypto.randomUUID();
  useOpsState.getState().clearError(opKey);
  try {
    return await startSetupOp(live, raw.hub, { device: raw.id, agent, kind }, requestId);
  } catch (error) {
    recordWriteFailure(opKey, { hubId: raw.hub, op: `_cove/agent/${kind}`, requestId, error });
    return undefined;
  }
}

/** Ends a setup; false when the hub could not be asked. */
export async function stopSetupOnHub(scopedDeviceId: string, session: string): Promise<boolean> {
  const raw = unscoped(scopedDeviceId);
  if (!live || !raw) return false;
  const opKey = `device:${scopedDeviceId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await stopSetupOp(live, raw.hub, session);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId: raw.hub, op: "session/close", error });
    return false;
  }
}

/** Checks the release source now via `_cove/update/check`, surfacing errors on the version row. */
export async function checkUpdatesOnHub(hubId: string): Promise<boolean> {
  if (!live) return false;
  const opKey = `update:${hubId}`;
  useOpsState.getState().clearError(opKey);
  try {
    await checkUpdatesOp(live, hubId);
    return true;
  } catch (error) {
    recordWriteFailure(opKey, { hubId, op: "_cove/update/check", error });
    return false;
  }
}

/** An update or removal can outlive its drawer. A lost reply is reconciled by request id, never replayed. */
export async function deviceCommand(hubId: string, command: { device: string } | { version: string | null }): Promise<void> {
  const runtime = live;
  if (!runtime) return;
  const removed = "device" in command ? unscoped(command.device) : null;
  if ("device" in command && removed?.hub !== hubId) return;
  const key = "device" in command ? `device:${command.device}` : `update:${hubId}`;
  const op = "device" in command ? "node/remove" : command.version === null ? "update/retry" : "update/start";
  const requestId = crypto.randomUUID();
  useOpsState.getState().clearError(key);
  try {
    if ("version" in command) await updateDevicesOp(runtime, hubId, command.version, requestId);
    else if (removed) await removeNodeOp(runtime, hubId, removed.id, requestId);
    useOpsState.getState().clearUnknown(key);
  } catch (error) {
    if (runtime.link(hubId)) recordWriteFailure(key, { hubId, op: `_cove/${op}`, requestId, error });
  }
}
