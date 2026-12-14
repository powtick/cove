// `nodes` (docs/architecture/tables.md): the node role on a device. A node that joins again on the same device
// gets its row back with its `host_id`, so old sessions still point at it.
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { first, flag, IDS, idList, int, iso, isoOrNull, text } from "./row.js";

export interface NodeRow {
  readonly device_id: string;
  readonly host_id: string;
  readonly version: string;
  readonly protocol: number;
  readonly install: "docker" | "direct";
  readonly joined_at: string;
  readonly last_connected_at: string | null;
  readonly removed_at: string | null;
}

const COLUMNS = "device_id, host_id, version, protocol, install, joined_at, last_connected_at, removed_at";

function node(row: SqlRow): NodeRow {
  return {
    device_id: text(row, "device_id"),
    host_id: text(row, "host_id"),
    version: text(row, "version"),
    protocol: int(row, "protocol"),
    install: text(row, "install") === "docker" ? "docker" : "direct",
    joined_at: iso(row, "joined_at"),
    last_connected_at: isoOrNull(row, "last_connected_at"),
    removed_at: isoOrNull(row, "removed_at"),
  };
}

/** The node row of a device, removed or not. */
export async function getNode(db: SqlRunner, deviceId: string): Promise<NodeRow | undefined> {
  const row = first((await db.query(`select ${COLUMNS} from nodes where device_id = $1`, [deviceId])).rows);
  return row === undefined ? undefined : node(row);
}

/** The CLI accepts a node's device name or id. An exact id always addresses that device. */
export async function nodeDeviceByRef(db: SqlRunner, ref: string): Promise<string | undefined> {
  const row = first(
    (
      await db.query(
        `select n.device_id from nodes n join devices d on d.id = n.device_id
     where n.removed_at is null and d.removed_at is null and (d.id = $1 or lower(d.name) = lower($1))
     order by (d.id = $1) desc limit 1`,
        [ref],
      )
    ).rows,
  );
  return row === undefined ? undefined : text(row, "device_id");
}

/** Nodes in use on these devices, by device. */
export async function activeNodes(db: SqlRunner, deviceIds: readonly string[]): Promise<Map<string, NodeRow>> {
  if (deviceIds.length === 0) return new Map();
  const rows = (await db.query(`select ${COLUMNS} from nodes where removed_at is null and device_id in ${IDS}`, [idList(deviceIds)])).rows;
  return new Map(rows.map((r) => [text(r, "device_id"), node(r)]));
}

export interface NodeJoin {
  readonly device_id: string;
  readonly host_id: string;
  readonly version: string;
  readonly protocol: number;
  readonly install: "docker" | "direct";
}

export async function insertNode(tx: SqlRunner, n: NodeJoin, now: Date): Promise<void> {
  await tx.query("insert into nodes (device_id, host_id, version, protocol, install, joined_at, created_at, updated_at) values ($1, $2, $3, $4, $5, $6, $6, $6)", [
    n.device_id,
    n.host_id,
    n.version,
    n.protocol,
    n.install,
    now.toISOString(),
  ]);
}

/** The same device joins again: the row comes back with its `host_id` and today's facts. */
export async function reviveNode(tx: SqlRunner, n: Omit<NodeJoin, "host_id">, now: Date): Promise<void> {
  await tx.query("update nodes set removed_at = null, version = $2, protocol = $3, install = $4, joined_at = $5, updated_at = $5 where device_id = $1", [
    n.device_id,
    n.version,
    n.protocol,
    n.install,
    now.toISOString(),
  ]);
}

/** Marks an active node removed; false when it was already removed or absent. */
export async function markNodeRemoved(tx: SqlRunner, deviceId: string, now: Date): Promise<boolean> {
  const at = now.toISOString();
  return (await tx.query("update nodes set removed_at = $2, updated_at = $2 where device_id = $1 and removed_at is null", [deviceId, at])).count === 1;
}

/** What a node reports about itself in `hello`. */
export interface NodeHello {
  readonly version: string;
  readonly protocol: number;
  readonly install: "docker" | "direct";
  readonly platform: string;
  readonly arch: string;
  readonly os_version: string;
  readonly model?: string | undefined;
}

/**
 * A node connected: its device's facts and the node row are brought up to date (devices before nodes, the lock
 * order). The device's `version` is not bumped: it guards renames, and these facts are not the client's to edit.
 */
export async function nodeConnected(tx: SqlRunner, deviceId: string, hello: NodeHello, now: Date): Promise<void> {
  const at = now.toISOString();
  await tx.query("update devices set platform = $2, arch = $3, os_version = $4, model = coalesce($5, model), last_seen_at = $6, updated_at = $6 where id = $1", [
    deviceId,
    hello.platform,
    hello.arch,
    hello.os_version,
    hello.model ?? null,
    at,
  ]);
  await tx.query("update nodes set version = $2, protocol = $3, install = $4, last_connected_at = $5, updated_at = $5 where device_id = $1", [
    deviceId,
    hello.version,
    hello.protocol,
    hello.install,
    at,
  ]);
}

/** The node left: when it was last seen. */
export async function nodeDisconnected(db: SqlRunner, deviceId: string, now: Date): Promise<void> {
  await db.query("update devices set last_seen_at = $2 where id = $1", [deviceId, now.toISOString()]);
}

/** A node as the aggregator knows it: its ABP host, named after its device, and whether it was removed. */
export interface NodeHost {
  readonly device_id: string;
  readonly host_id: string;
  readonly name: string;
  readonly removed: boolean;
}

function nodeHost(row: SqlRow): NodeHost {
  return { device_id: text(row, "device_id"), host_id: text(row, "host_id"), name: text(row, "name"), removed: flag(row, "removed") };
}

/** Every node, removed ones too: a removed node's sessions stay listed and readable from the hosted store. */
export async function nodeHosts(db: SqlRunner): Promise<NodeHost[]> {
  const rows = (await db.query("select n.device_id, n.host_id, n.removed_at is not null as removed, d.name from nodes n join devices d on d.id = n.device_id order by n.device_id")).rows;
  return rows.map(nodeHost);
}

/** A hosts/list page or a single hosts/changed notification, including offline devices. */
export async function deviceNamesForHosts(db: SqlRunner, ids: readonly string[]): Promise<Map<string, string>> {
  const { rows } = await db.query(`select n.host_id, d.name from nodes n join devices d on d.id = n.device_id where n.host_id in ${IDS}`, [idList(ids)]);
  return new Map(rows.map((row) => [text(row, "host_id"), text(row, "name")]));
}

/** The node of one device, removed or not. */
export async function nodeHostOf(db: SqlRunner, deviceId: string): Promise<NodeHost | undefined> {
  const row = first(
    (await db.query("select n.device_id, n.host_id, n.removed_at is not null as removed, d.name from nodes n join devices d on d.id = n.device_id where n.device_id = $1", [deviceId])).rows,
  );
  return row === undefined ? undefined : nodeHost(row);
}
