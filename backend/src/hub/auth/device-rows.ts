// The database side of `device-pick.ts`: the names in use, and applying the row a pairing or node join lands on
// (docs/architecture/tables.md `devices`).

import type { SqlRunner } from "../../platform/db.js";
import { type DeviceFacts, insertDevice, refreshDevice, takenNames } from "../db/repos/devices.js";
import type { DevicePick } from "./device-pick.js";

/** Serializes rare enrollments, including the first role when there is no row to lock yet. */
export async function lockEnrollment(tx: SqlRunner): Promise<void> {
  await tx.query("select pg_advisory_xact_lock(hashtext('cove.device.enrollment'))");
}

/** Lower-cased names in use that could collide with any of these names or their numbered variants. */
export async function takenFor(tx: SqlRunner, bases: readonly (string | undefined)[]): Promise<Set<string>> {
  const taken = new Set<string>();
  for (const base of new Set(bases.filter((b): b is string => b !== undefined && b !== ""))) for (const name of await takenNames(tx, base)) taken.add(name);
  return taken;
}

/** Applies a pick: refreshes the row a role lands on, or inserts a new one. */
export async function applyDevicePick(tx: SqlRunner, pick: DevicePick, facts: DeviceFacts, newId: () => string, now: Date): Promise<string> {
  if (pick.kind !== "create") {
    await refreshDevice(tx, pick.id, pick.kind === "revive" ? pick.name : undefined, facts, now);
    return pick.id;
  }
  const id = newId();
  await insertDevice(tx, { id, name: pick.name, hardware_id: pick.hardware_id, ...facts }, now);
  return id;
}
