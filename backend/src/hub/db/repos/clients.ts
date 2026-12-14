// `clients` (docs/architecture/tables.md): paired apps, with their four notification switches.
import type * as z from "zod";

import type { NotifyPrefsSchema } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, flag, IDS, idList, iso, isoOrNull, text } from "./row.js";

export type RevokeReason = "logout" | "revoked" | "restored";

export interface ClientRow {
  readonly id: string;
  readonly device_id: string;
  readonly kind: "desktop" | "ios";
  readonly app_version: string;
  readonly last_seen_at: string | null;
  readonly revoked_at: string | null;
  readonly created_at: string;
}

export type NotifyPrefs = z.infer<typeof NotifyPrefsSchema>;

const COLUMNS = "id, device_id, kind, app_version, last_seen_at, revoked_at, created_at";

function client(row: SqlRow): ClientRow {
  return {
    id: text(row, "id"),
    device_id: text(row, "device_id"),
    kind: text(row, "kind") === "ios" ? "ios" : "desktop",
    app_version: text(row, "app_version"),
    last_seen_at: isoOrNull(row, "last_seen_at"),
    revoked_at: isoOrNull(row, "revoked_at"),
    created_at: iso(row, "created_at"),
  };
}

export async function getClient(db: SqlRunner, id: string): Promise<ClientRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from clients where id = $1`, [id])).rows);
  return row === undefined ? undefined : client(row);
}

/** Clients in use on these devices, by device, oldest first. */
export async function activeClients(db: SqlRunner, deviceIds: readonly string[]): Promise<Map<string, ClientRow[]>> {
  const map = new Map<string, ClientRow[]>();
  if (deviceIds.length === 0) return map;
  const rows = (await db.query(`select ${COLUMNS} from clients where revoked_at is null and device_id in ${IDS} order by id`, [idList(deviceIds)])).rows;
  for (const row of rows) {
    const c = client(row);
    map.set(c.device_id, [...(map.get(c.device_id) ?? []), c]);
  }
  return map;
}

export interface NewClient {
  readonly id: string;
  readonly device_id: string;
  readonly kind: "desktop" | "ios";
  readonly app_version: string;
}

export async function insertClient(tx: SqlRunner, c: NewClient, now: Date): Promise<void> {
  await tx.query("insert into clients (id, device_id, kind, app_version, last_seen_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $5, $5)", [
    c.id,
    c.device_id,
    c.kind,
    c.app_version,
    now.toISOString(),
  ]);
}

/** Pairing again with `client_id`: the row is used again (revived if it was revoked), maybe on another device row. */
export async function reuseClient(tx: SqlRunner, c: Omit<NewClient, "kind">, now: Date): Promise<void> {
  await tx.query("update clients set device_id = $2, app_version = $3, revoked_at = null, revoke_reason = null, last_seen_at = $4, updated_at = $4 where id = $1", [
    c.id,
    c.device_id,
    c.app_version,
    now.toISOString(),
  ]);
}

/** Revokes a client in use; false when it already was. */
export async function revokeClient(tx: SqlRunner, id: string, reason: RevokeReason, now: Date): Promise<boolean> {
  const at = now.toISOString();
  return (await tx.query("update clients set revoked_at = $3, revoke_reason = $2, updated_at = $3 where id = $1 and revoked_at is null", [id, reason, at])).count === 1;
}

export async function notifyPrefs(db: SqlRunner, id: string): Promise<NotifyPrefs | undefined> {
  const row = first((await db.query("select notify_pending, notify_done, notify_error, notify_sound from clients where id = $1", [id])).rows);
  if (row === undefined) return undefined;
  return { pending: flag(row, "notify_pending"), done: flag(row, "notify_done"), error: flag(row, "notify_error"), sound: flag(row, "notify_sound") };
}

export async function setNotifyPrefs(db: SqlRunner, id: string, prefs: NotifyPrefs, now: Date): Promise<boolean> {
  const updated = await db.query("update clients set notify_pending = $2, notify_done = $3, notify_error = $4, notify_sound = $5, updated_at = $6 where id = $1", [
    id,
    prefs.pending,
    prefs.done,
    prefs.error,
    prefs.sound,
    now.toISOString(),
  ]);
  return updated.count === 1;
}

/** Stamps a client as seen; written at most once a minute by the caller. */
export async function touchClient(db: SqlRunner, id: string, now: Date): Promise<void> {
  await db.query("update clients set last_seen_at = $2 where id = $1", [id, now.toISOString()]);
}
