// Ending a client: `POST /auth/logout` (the client itself) and `_cove/client/revoke` (another client of the
// domain). One transaction in the lock order of “Revoke client / log out of domain” (tables.md §4): devices → nodes → clients
// → credentials, then “Device wrap-up”. Push registrations and delivery addresses are removed in the same transaction. The caller closes the
// client's connections after commit and publishes the `devices` change.
import type { SqlDatabase, SqlRunner } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { getClient, type RevokeReason, revokeClient } from "../db/repos/clients.js";
import { revokeClientCredentials } from "../db/repos/credentials.js";
import { finishDevices, lockDevice } from "../db/repos/devices.js";
import { forgetPushClient } from "../db/repos/push-clients.js";
import { type Outcome, ok, refuse } from "../outcome.js";

export interface RevokeDeps {
  readonly db: SqlDatabase;
  readonly clock: Clock;
}

export interface Revoked {
  readonly client: string;
  readonly device: string;
  /** The device is gone from the device list (no other role on it). */
  readonly device_removed: boolean;
}

/** Revokes a client and its credentials inside `tx`; `undefined` when it was already revoked. */
export async function revokeClientIn(tx: SqlRunner, clientId: string, reason: RevokeReason, now: Date): Promise<Revoked | undefined> {
  const row = await getClient(tx, clientId);
  if (row === undefined) return undefined;
  await lockDevice(tx, row.device_id);
  if (!(await revokeClient(tx, clientId, reason, now))) return undefined;
  await revokeClientCredentials(tx, clientId, now);
  await forgetPushClient(tx, clientId);
  const removed = await finishDevices(tx, [row.device_id], now);
  return { client: clientId, device: row.device_id, device_removed: removed.length > 0 };
}

/** `POST /auth/logout`: this client signs out of the domain on its device. */
export async function signOut(deps: RevokeDeps, clientId: string): Promise<Revoked | undefined> {
  return deps.db.transaction((tx) => revokeClientIn(tx, clientId, "logout", deps.clock.now()));
}

/** `_cove/client/revoke`: any client but the caller's own (that one signs out). */
export async function revokeOtherClient(deps: RevokeDeps, caller: { readonly client?: string | undefined }, target: string): Promise<Outcome<Revoked>> {
  if (target === caller.client) return refuse("is_current_client");
  return deps.db.transaction(async (tx) => {
    const row = await getClient(tx, target);
    if (row === undefined || row.revoked_at !== null) return refuse("not_found");
    const revoked = await revokeClientIn(tx, target, "revoked", deps.clock.now());
    return revoked === undefined ? refuse("not_found") : ok(revoked);
  });
}
