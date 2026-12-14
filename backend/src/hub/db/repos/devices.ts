// `devices` (docs/architecture/tables.md): one row per physical device, never deleted. Also the “Device wrap-up” rule
// (§4): every transaction that removes a node or revokes a client ends by calling `finishDevices`.
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, flag, IDS, idList, int, iso, isoOrNull, text, textOrNull } from "./row.js";

/** A device as stored. */
export interface StoredDevice {
  readonly id: string;
  readonly hardware_id: string | null;
  readonly name: string;
  readonly platform: string;
  readonly arch: string | null;
  readonly os_version: string | null;
  readonly model: string | null;
  readonly is_hub: boolean;
  readonly last_seen_at: string | null;
  readonly removed_at: string | null;
  readonly version: number;
  readonly created_at: string;
}

const COLUMNS = "id, hardware_id, name, platform, arch, os_version, model, is_hub, last_seen_at, removed_at, version, created_at";

function device(row: SqlRow): StoredDevice {
  return {
    id: text(row, "id"),
    hardware_id: textOrNull(row, "hardware_id"),
    name: text(row, "name"),
    platform: text(row, "platform"),
    arch: textOrNull(row, "arch"),
    os_version: textOrNull(row, "os_version"),
    model: textOrNull(row, "model"),
    is_hub: flag(row, "is_hub"),
    last_seen_at: isoOrNull(row, "last_seen_at"),
    removed_at: isoOrNull(row, "removed_at"),
    version: int(row, "version"),
    created_at: iso(row, "created_at"),
  };
}

async function one(db: SqlRunner, sql: string, params: readonly (string | number)[]): Promise<StoredDevice | undefined> {
  const row = first((await db.query(sql, params)).rows);
  return row === undefined ? undefined : device(row);
}

/** A device that is not removed. */
export function getDevice(db: SqlRunner, id: string): Promise<StoredDevice | undefined> {
  return one(db, `select ${COLUMNS} from devices where id = $1 and removed_at is null`, [id]);
}

/** These devices that are not removed, in id order; removed and unknown ids are left out. */
export async function devicesInUse(db: SqlRunner, ids: readonly string[]): Promise<StoredDevice[]> {
  if (ids.length === 0) return [];
  const rows = (await db.query(`select ${COLUMNS} from devices where removed_at is null and id in ${IDS} order by id`, [idList(ids)])).rows;
  return rows.map(device);
}

/** The device the hub runs on (`is_hub`); there is at most one. */
export function hubDevice(db: SqlRunner): Promise<StoredDevice | undefined> {
  return one(db, `select ${COLUMNS} from devices where is_hub`, []);
}

/** Any device, removed or not, locked for this transaction. */
export function lockDevice(tx: SqlRunner, id: string): Promise<StoredDevice | undefined> {
  return one(tx, `select ${COLUMNS} from devices where id = $1 for update`, [id]);
}

export function activeByHardware(tx: SqlRunner, hardwareId: string): Promise<StoredDevice | undefined> {
  return one(tx, `select ${COLUMNS} from devices where hardware_id = $1 and removed_at is null for update`, [hardwareId]);
}

export function latestRemovedByHardware(tx: SqlRunner, hardwareId: string): Promise<StoredDevice | undefined> {
  return one(tx, `select ${COLUMNS} from devices where hardware_id = $1 and removed_at is not null order by removed_at desc, id desc limit 1 for update`, [hardwareId]);
}

/** Lower-cased names in use that start with `base` (all a unique name for `base` can collide with). */
export async function takenNames(tx: SqlRunner, base: string): Promise<Set<string>> {
  const rows = (await tx.query("select lower(name) as name from devices where removed_at is null and starts_with(lower(name), lower($1))", [base.trim()])).rows;
  return new Set(rows.map((r) => text(r, "name")));
}

/** One page of devices in use, oldest first (ids are UUIDv7). */
export async function listDevices(db: SqlRunner, after: string | undefined, limit: number): Promise<StoredDevice[]> {
  const rows = (await db.query(`select ${COLUMNS} from devices where removed_at is null and id > $1 order by id limit $2`, [after ?? "", limit])).rows;
  return rows.map(device);
}

export interface NewDevice {
  readonly id: string;
  readonly name: string;
  readonly hardware_id: string | null;
  readonly platform: string;
  readonly arch?: string | undefined;
  readonly os_version?: string | undefined;
  readonly model?: string | undefined;
  readonly is_hub?: boolean | undefined;
}

export async function insertDevice(tx: SqlRunner, d: NewDevice, now: Date): Promise<void> {
  await tx.query(
    `insert into devices (id, hardware_id, name, platform, arch, os_version, model, is_hub, last_seen_at, version, created_at, updated_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 1, $9, $9)`,
    [d.id, d.hardware_id, d.name, d.platform, d.arch ?? null, d.os_version ?? null, d.model ?? null, d.is_hub ?? false, now.toISOString()],
  );
}

/** Facts a device reports about itself when a role signs in or joins. */
export interface DeviceFacts {
  readonly platform: string;
  readonly arch?: string | undefined;
  readonly os_version?: string | undefined;
  readonly model?: string | undefined;
}

/** Brings a removed device back under `name`, or refreshes one in use; either way with the facts it reports now. */
export async function refreshDevice(tx: SqlRunner, id: string, name: string | undefined, facts: DeviceFacts, now: Date): Promise<void> {
  await tx.query(
    `update devices set removed_at = null, name = coalesce($2, name), platform = $3, arch = coalesce($4, arch), os_version = coalesce($5, os_version),
       model = coalesce($6, model), last_seen_at = $7, version = version + 1, updated_at = $7 where id = $1`,
    [id, name ?? null, facts.platform, facts.arch ?? null, facts.os_version ?? null, facts.model ?? null, now.toISOString()],
  );
}

export type RenameOutcome = "ok" | "conflict" | "not_found";

/** Renames at `version`; a name in use elsewhere breaks the unique index (the caller maps it to `name_taken`). */
export async function renameDevice(tx: SqlRunner, id: string, name: string, version: number, now: Date): Promise<RenameOutcome> {
  const at = now.toISOString();
  const updated = await tx.query("update devices set name = $2, version = version + 1, updated_at = $4 where id = $1 and version = $3 and removed_at is null", [id, name, version, at]);
  if (updated.count === 1) return "ok";
  return (await getDevice(tx, id)) === undefined ? "not_found" : "conflict";
}

/**
 * “Device wrap-up”: each of `ids` with no node in use, no client in use, that is not the hub's, is marked removed,
 * giving its name and hardware id back. Ids in ascending order (lock order within the table).
 */
export async function finishDevices(tx: SqlRunner, ids: readonly string[], now: Date): Promise<string[]> {
  const removed: string[] = [];
  for (const id of [...new Set(ids)].sort()) {
    const result = await tx.query(
      `update devices d set removed_at = $2, version = version + 1, updated_at = $2
       where d.id = $1 and d.removed_at is null and not d.is_hub
         and not exists (select 1 from nodes n where n.device_id = d.id and n.removed_at is null)
         and not exists (select 1 from clients c where c.device_id = d.id and c.revoked_at is null)`,
      [id, now.toISOString()],
    );
    if (result.count === 1) removed.push(id);
  }
  return removed;
}

/** The ids of the devices in use: what `worktree/list` pages over. */
export async function listDeviceIds(db: SqlRunner): Promise<string[]> {
  return (await db.query("select id from devices where removed_at is null order by id")).rows.map((row) => text(row, "id"));
}
