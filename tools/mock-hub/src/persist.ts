// Persists issued credentials and paired client/device state to `--cert-dir` across mock-hub restarts,
// and carries them across in-process `/_mock/set { reset: true }` scenario resets.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Client, Device } from "@cove/backend/ops";

import type { MockCredential, MockState } from "./state.js";

const CREDENTIALS_FILE = "credentials.json";

interface PersistedAuth {
  readonly version: 2;
  readonly credentials: MockCredential[];
  readonly devices: Device[];
  readonly hardwareIds: [string, string][];
}

/** Saves current credentials and paired devices/clients into `<dir>/credentials.json`. */
export function savePersistedAuth(dir: string, state: MockState): void {
  mkdirSync(dir, { recursive: true });
  const payload: PersistedAuth = {
    version: 2,
    credentials: [...state.credentials.values()],
    devices: [...state.devices.values()],
    hardwareIds: [...state.deviceHardwareIds.entries()],
  };
  writeFileSync(join(dir, CREDENTIALS_FILE), `${JSON.stringify(payload, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
}

/** Merges previously saved credentials and paired devices/clients onto a freshly seeded `MockState`. */
export function loadPersistedAuth(dir: string, state: MockState): void {
  const filePath = join(dir, CREDENTIALS_FILE);
  if (!existsSync(filePath)) return;
  let parsed: PersistedAuth;
  try {
    parsed = JSON.parse(readFileSync(filePath, "utf8")) as PersistedAuth;
  } catch {
    return;
  }
  if (parsed?.version !== 2) return;
  mergeAuthRecords(parsed, state);
}

/** Preserves dynamically issued credentials and paired devices/clients when resetting scenarios in memory. */
export function preserveAuthAcrossReset(prev: MockState, next: MockState): void {
  const payload: PersistedAuth = {
    version: 2,
    credentials: [...prev.credentials.values()],
    devices: [...prev.devices.values()],
    hardwareIds: [...prev.deviceHardwareIds.entries()],
  };
  mergeAuthRecords(payload, next);
}

function mergeAuthRecords(saved: PersistedAuth, state: MockState): void {
  for (const d of saved.devices) {
    const existing = state.devices.get(d.id);
    if (!existing) {
      state.devices.set(d.id, structuredClone(d));
    } else {
      const seenClients = new Set(existing.clients.map((c) => c.id));
      for (const cl of d.clients) {
        if (!seenClients.has(cl.id)) {
          existing.clients.push({ ...cl } as Client);
        }
      }
    }
  }
  for (const [hw, devId] of saved.hardwareIds) {
    state.deviceHardwareIds.set(hw, devId);
  }
  for (const c of saved.credentials) {
    state.credentials.set(c.token, { ...c });
  }
}
