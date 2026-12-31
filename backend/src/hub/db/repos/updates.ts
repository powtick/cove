// `updates` and `update_targets` repository (docs/architecture/tables.md §3.2). All SQL for update rounds lives here.
import { SQL_STATE, type SqlRow, type SqlRunner, sqlStateOf } from "../../../platform/db.js";
import type { UpdateTargetState } from "../../../shared/schemas/device.js";
import { olderThan } from "../../../shared/version.js";
import type { HubUpgrade, OnlineNodeTarget, PlannedTarget, UpdateRole, UpdateRoundState, UpdateRow, UpdateTargetRow } from "../../updates/round.js";
import { first, IDS, idList, iso, isoOrNull, text, textOrNull } from "./row.js";

const UPDATE_COLUMNS = "id, version, state, started_at, finished_at";
const TARGET_COLUMNS = "update_id, device_id, role, state, error_name";

function parseRoundState(value: string): UpdateRoundState {
  if (value === "done" || value === "failed") return value;
  return "running";
}

function parseTargetState(value: string): UpdateTargetState {
  if (value === "updating" || value === "done" || value === "failed") return value;
  return "pending";
}

function parseRole(value: string): UpdateRole {
  return value === "hub" ? "hub" : "node";
}

function updateRow(row: SqlRow): UpdateRow {
  return {
    id: text(row, "id"),
    version: text(row, "version"),
    state: parseRoundState(text(row, "state")),
    started_at: iso(row, "started_at"),
    finished_at: isoOrNull(row, "finished_at"),
  };
}

function targetRow(row: SqlRow): UpdateTargetRow {
  return {
    update_id: text(row, "update_id"),
    device_id: text(row, "device_id"),
    role: parseRole(text(row, "role")),
    state: parseTargetState(text(row, "state")),
    error_name: textOrNull(row, "error_name"),
  };
}

/** The currently running update round, if any (enforced at most one by `updates_running_key`). */
export async function getRunningUpdate(db: SqlRunner, lock = false): Promise<UpdateRow | undefined> {
  const row = first((await db.query(`select ${UPDATE_COLUMNS} from updates where state = 'running' limit 1${lock ? " for update" : ""}`)).rows);
  return row === undefined ? undefined : updateRow(row);
}

/** The most recently started update round (running, done, or failed). */
export async function getLatestUpdate(db: SqlRunner): Promise<UpdateRow | undefined> {
  const row = first((await db.query(`select ${UPDATE_COLUMNS} from updates order by started_at desc, id desc limit 1`)).rows);
  return row === undefined ? undefined : updateRow(row);
}

/** Serialize late successes on the latest round before changing a target. Its original end time drives the clients' success notice. */
export async function reconcileFailedNode(tx: SqlRunner, device: string, version: string, now: Date): Promise<boolean> {
  const latest = first((await tx.query("select id, version, state from updates order by started_at desc, id desc limit 1 for update")).rows);
  if (!latest || text(latest, "state") !== "failed" || olderThan(version, text(latest, "version"))) return false;
  const id = text(latest, "id");
  const at = now.toISOString();
  const changed = await tx.query(
    `update update_targets set state = 'done', error_name = null, updated_at = $3
     where update_id = $1 and device_id = $2 and role = 'node' and state = 'failed'
       and error_name is distinct from 'node_removed'
       and not exists (select 1 from update_targets where update_id = $1 and role = 'hub' and state <> 'done')`,
    [id, device, at],
  );
  if (!changed.count) return false;
  await tx.query(
    `update updates set state = 'done', updated_at = $2 where id = $1 and state = 'failed'
       and not exists (select 1 from update_targets where update_id = $1 and state <> 'done')`,
    [id, at],
  );
  return true;
}

/** Every round that upgraded the hub, or tried to. */
export async function hubUpgrades(db: SqlRunner): Promise<HubUpgrade[]> {
  const { rows } = await db.query("select u.started_at, u.finished_at, t.state from updates u join update_targets t on t.update_id = u.id where t.role = 'hub' order by u.started_at, u.id");
  return rows.map((row) => ({ started_at: iso(row, "started_at"), finished_at: isoOrNull(row, "finished_at"), done: text(row, "state") === "done" }));
}

/** One update round by id. */
export async function getUpdateById(db: SqlRunner, id: string): Promise<UpdateRow | undefined> {
  const row = first((await db.query(`select ${UPDATE_COLUMNS} from updates where id = $1`, [id])).rows);
  return row === undefined ? undefined : updateRow(row);
}

/** All targets of an update round, hub first then nodes by device id. */
export async function getUpdateTargets(db: SqlRunner, updateId: string): Promise<UpdateTargetRow[]> {
  const { rows } = await db.query(`select ${TARGET_COLUMNS} from update_targets where update_id = $1 order by role asc, device_id asc`, [updateId]);
  return rows.map(targetRow);
}

/** The latest round's visible node steps for one device page. */
export async function latestNodeProgress(db: SqlRunner, ids: readonly string[]): Promise<Map<string, Pick<UpdateTargetRow, "state" | "error_name">>> {
  if (!ids.length) return new Map();
  const { rows } = await db.query(
    `select device_id, state, error_name from update_targets
    where update_id = (select id from updates order by started_at desc, id desc limit 1)
    and role = 'node' and state <> 'pending' and device_id in ${IDS}`,
    [idList(ids)],
  );
  return new Map(rows.map((r) => [text(r, "device_id"), { state: parseTargetState(text(r, "state")), error_name: textOrNull(r, "error_name") }]));
}

/** Only active desktop clients on Macs need the extra release download. */
export async function hasMacDesktop(db: SqlRunner): Promise<boolean> {
  const { rows } = await db.query(
    `select 1 from clients c join devices d on d.id = c.device_id
     where c.kind = 'desktop' and c.revoked_at is null and d.removed_at is null and d.platform = 'macos' limit 1`,
  );
  return rows.length > 0;
}

/** Active (non-removed) nodes together with their device platform & arch, for planning update rounds. */
export async function listActiveNodesWithDevice(db: SqlRunner): Promise<OnlineNodeTarget[]> {
  const { rows } = await db.query(
    `select n.device_id, n.version, d.platform, d.arch
     from nodes n join devices d on d.id = n.device_id
     where n.removed_at is null and d.removed_at is null
     order by n.device_id asc`,
  );
  return rows.map((row) => ({
    device_id: text(row, "device_id"),
    version: text(row, "version"),
    platform: text(row, "platform"),
    arch: textOrNull(row, "arch"),
  }));
}

export type InsertUpdateResult = { readonly ok: true; readonly update: UpdateRow; readonly targets: UpdateTargetRow[] } | { readonly ok: false; readonly reason: "update_in_progress" };

/**
 * Inserts a new running update round and its targets in lock order (`updates` → `update_targets`).
 * Maps a unique violation on `updates_running_key` to `{ ok: false, reason: "update_in_progress" }`.
 */
export async function insertUpdateRound(tx: SqlRunner, input: { readonly id: string; readonly version: string; readonly targets: readonly PlannedTarget[] }, now: Date): Promise<InsertUpdateResult> {
  const at = now.toISOString();
  try {
    await tx.query(
      `insert into updates (id, version, state, started_at, created_at, updated_at)
       values ($1, $2, 'running', $3, $3, $3)`,
      [input.id, input.version, at],
    );
  } catch (error) {
    if (sqlStateOf(error) === SQL_STATE.uniqueViolation) return { ok: false, reason: "update_in_progress" };
    throw error;
  }
  const sorted = [...input.targets].sort((a, b) => (a.device_id === b.device_id ? (a.role < b.role ? -1 : a.role > b.role ? 1 : 0) : a.device_id < b.device_id ? -1 : 1));
  const targets: UpdateTargetRow[] = [];
  for (const target of sorted) {
    await tx.query(
      `insert into update_targets (update_id, device_id, role, state, created_at, updated_at)
       values ($1, $2, $3, 'pending', $4, $4)`,
      [input.id, target.device_id, target.role, at],
    );
    targets.push({ update_id: input.id, device_id: target.device_id, role: target.role, state: "pending", error_name: null });
  }
  return {
    ok: true,
    update: { id: input.id, version: input.version, state: "running", started_at: at, finished_at: null },
    targets,
  };
}

/** Record the entire dispatch before sending its frames. A concurrently removed or completed target stays terminal. */
export async function recordDispatch(tx: SqlRunner, round: string, targets: readonly { device: string; error?: string }[], now: Date): Promise<Set<string>> {
  const result = await tx.query(
    `update update_targets t
    set state = case when d.error is null then 'updating' else 'failed' end, error_name = d.error, updated_at = $3
    from jsonb_to_recordset($2::text::jsonb) as d(device text,error text)
    where t.update_id = $1 and t.role = 'node' and t.device_id = d.device and t.state = 'pending'
    returning t.device_id`,
    [round, JSON.stringify(targets), now.toISOString()],
  );
  return new Set(result.rows.map((row) => text(row, "device_id")));
}

/** Updates one target row's state and optional error name. */
export async function updateTargetState(
  tx: SqlRunner,
  patch: { readonly update_id: string; readonly device_id: string; readonly role: UpdateRole; readonly state: UpdateTargetState; readonly error_name?: string | null | undefined },
  now: Date,
): Promise<boolean> {
  const result = await tx.query(
    `update update_targets set state = $4, error_name = $5, updated_at = $6
     where update_id = $1 and device_id = $2 and role = $3 and state in ('pending', 'updating')`,
    [patch.update_id, patch.device_id, patch.role, patch.state, patch.error_name ?? null, now.toISOString()],
  );
  return result.count === 1;
}

/** Marks a running update round finished (`done` or `failed`). */
export async function finishUpdateRound(tx: SqlRunner, updateId: string, state: "done" | "failed", now: Date): Promise<boolean> {
  const at = now.toISOString();
  const result = await tx.query(
    `update updates set state = $2, finished_at = $3, updated_at = $3
     where id = $1 and state = 'running'`,
    [updateId, state, at],
  );
  return result.count === 1;
}
