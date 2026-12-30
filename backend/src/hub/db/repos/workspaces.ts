// `device_workspaces` (docs/architecture/tables.md): the repositories and directories a node last reported, with
// their worktrees, kept so the list works while the node is offline. A node's report replaces its whole set.
import { type ReportedWorkspace, ReportedWorkspaceSchema } from "../../../ops/types/checkout.js";
import { COVE_EXT } from "../../../ops/types/session.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { pathComparisonKey } from "../../../shared/path-forms.js";
import { type CoveWorkspace, CoveWorkspaceSchema } from "../../../shared/schemas/workspace.js";
import { first, IDS, idList, int, json, text } from "./row.js";

type PositionedWorkspace = CoveWorkspace & { position: number };

const FIELDS = `w.data || coalesce((select jsonb_build_object('home_topic',h.topic,'home_name',h.name) from topic_homes h
 where h.device=w.device_id and h.workspace=w.id),'{}'::jsonb) as data, w.position`;

export async function homeWorkspaces(db: SqlRunner, topics: readonly string[]) {
  const { rows } = await db.query(`select ${FIELDS} from device_workspaces w join topic_homes h on h.device=w.device_id and h.workspace=w.id where h.topic in ${IDS}`, [idList(topics)]);
  return rows.map((row) => listedWorkspace(workspace(row)));
}

function workspace(row: SqlRow): PositionedWorkspace {
  return { ...CoveWorkspaceSchema.parse(json(row, "data")), position: int(row, "position") };
}

/** Home positions are only pagination keys. Only projects have user-visible positions. */
export function listedWorkspace(ws: PositionedWorkspace): CoveWorkspace {
  if (ws.home_topic === undefined) return ws;
  const { position: _position, ...home } = ws;
  return home;
}

/** Matches one page of physical directory paths, including the directory being browsed, keyed by platform path. */
export async function workspacesAtPaths(db: SqlRunner, device: string, paths: string[], platform: string): Promise<Map<string, string>> {
  const wanted = new Set(paths.map((path) => pathComparisonKey(platform, path)));
  if (wanted.size === 0) return new Map();
  const { rows } = await db.query("select path, id from device_workspaces where device_id = $1", [device]);
  const known = new Map<string, string>();
  for (const row of rows) {
    const key = pathComparisonKey(platform, text(row, "path"));
    if (wanted.has(key)) known.set(key, text(row, "id"));
  }
  return known;
}

/** Where a workspace is, by its ABP workspace id. */
export async function workspaceDevice(db: SqlRunner, workspaceId: string): Promise<string | undefined> {
  const row = first((await db.query("select device_id from device_workspaces where id = $1 order by device_id limit 1", [workspaceId])).rows);
  return row === undefined ? undefined : text(row, "device_id");
}

export async function workspacePath(db: SqlRunner, device: string, id: string): Promise<string | undefined> {
  const row = first((await db.query("select path from device_workspaces where device_id = $1 and id = $2", [device, id])).rows);
  return row === undefined ? undefined : text(row, "path");
}

/**
 * Whether a session `s` with its summary `su` runs in the workspace `w` of its device. A hub launch records its
 * project before the summary arrives. Adopted sessions arrive with their summary.
 */
const RUNS_IN = `(s.workspace_id = w.id
          or su.summary::jsonb #>> '{workspace,id}' = w.id
          or su.summary::jsonb #>> '{ext,${COVE_EXT},checkout,workspace}' = w.id
          or (s.workspace_id is null and w.data -> 'worktrees' @> jsonb_build_array(jsonb_build_object('id', s.worktree_id))))`;

/** The repository or directory a session runs in, as its device last reported it. */
export async function sessionWorkspace(db: SqlRunner, session: string): Promise<CoveWorkspace | undefined> {
  const { rows } = await db.query(
    `select ${FIELDS}
       from sessions s
       join device_workspaces w on w.device_id = s.node_device_id
       left join abp_summaries su on s.workspace_id is null and su.session = s.id
      where s.id = $1 and ${RUNS_IN}
      order by w.position limit 1`,
    [session],
  );
  const row = first(rows);
  return row === undefined ? undefined : listedWorkspace(workspace(row));
}

export async function workspaceSessions(db: SqlRunner, device: string, id: string): Promise<number> {
  const { rows } = await db.query(
    `select count(*)::int as sessions
       from sessions s
       join device_workspaces w on w.device_id = s.node_device_id and w.id = $2
       left join abp_summaries su on s.workspace_id is null and su.session = s.id
      where s.node_device_id = $1 and s.archived_at is null and s.purpose is null
        and ${RUNS_IN}`,
    [device, id],
  );
  return int(rows[0] ?? {}, "sessions");
}

/** Where a worktree is: the device whose reported workspaces hold it. */
export async function worktreeDevice(db: SqlRunner, worktreeId: string): Promise<string | undefined> {
  const rows = await db.query(
    `select device_id from device_workspaces
     where data -> 'worktrees' @> jsonb_build_array(jsonb_build_object('id', $1::text))
     order by device_id limit 1`,
    [worktreeId],
  );
  const row = first(rows.rows);
  return row === undefined ? undefined : text(row, "device_id");
}

export interface WorkspacePage {
  /** Only these devices (those the caller may use). */
  readonly devices: readonly string[];
  /** `(device, position)` the previous page ended at. */
  readonly after?: { readonly device: string; readonly position: number } | undefined;
  readonly limit: number;
}

export async function listWorkspaces(db: SqlRunner, page: WorkspacePage): Promise<PositionedWorkspace[]> {
  if (page.devices.length === 0) return [];
  const params: (string | number)[] = [JSON.stringify(page.devices)];
  let where = "device_id in (select jsonb_array_elements_text($1::text::jsonb))";
  if (page.after !== undefined) {
    params.push(page.after.device, page.after.position);
    where += ` and (device_id, position) > ($${params.length - 1}, $${params.length}::bigint)`;
  }
  params.push(page.limit);
  const rows = await db.query(`select ${FIELDS} from device_workspaces w where ${where} order by device_id, position limit $${params.length}`, params);
  return rows.rows.map(workspace);
}

export async function workspacesOf(db: SqlRunner, device: string): Promise<ReportedWorkspace[]> {
  return (await db.query(`select ${FIELDS} from device_workspaces w where device_id = $1 order by position`, [device])).rows.map((row) => ReportedWorkspaceSchema.parse(json(row, "data")));
}

/** The worktree a session was opened in, with its workspace, when the device still reports it. */
export async function findWorktree(db: SqlRunner, device: string, worktreeId: string): Promise<{ workspace: CoveWorkspace; worktree: CoveWorkspace["worktrees"][number] } | undefined> {
  const rows = await db.query(
    `select ${FIELDS} from device_workspaces w
     where device_id = $1 and data -> 'worktrees' @> jsonb_build_array(jsonb_build_object('id', $2::text))`,
    [device, worktreeId],
  );
  const row = first(rows.rows);
  if (row === undefined) return undefined;
  const ws = listedWorkspace(workspace(row));
  const worktree = ws.worktrees.find((w) => w.id === worktreeId);
  return worktree === undefined ? undefined : { workspace: ws, worktree };
}

export interface WorkspaceDiff {
  readonly upserts: CoveWorkspace[];
  readonly removes: string[];
}

/**
 * A node's full report replaces what was kept for it; returns what changed, for the `worktrees` topic. What is kept is
 * compared as stored, not read back through the schema: a row an older hub kept may not match today's, and the report
 * replaces it.
 */
export async function replaceWorkspaces(tx: SqlRunner, device: string, reported: readonly ReportedWorkspace[], now: Date): Promise<WorkspaceDiff> {
  const at = now.toISOString();
  const data = reported.map((ws) => ({ ...ws, device }));
  const written = await tx.query(
    `insert into device_workspaces as w (device_id, id, data, position, created_at, updated_at)
     select $1, entry ->> 'id', entry,
       row_number() over (order by (entry ->> 'home_topic' is not null or exists
         (select 1 from topic_homes h where h.device = $1 and h.workspace = entry ->> 'id')), ord) - 1, $3, $3
     from jsonb_array_elements($2::text::jsonb) with ordinality as report(entry, ord)
     on conflict (device_id, id) do update set data = excluded.data, position = excluded.position, updated_at = excluded.updated_at
     where (w.data, w.position) is distinct from (excluded.data, excluded.position)
     returning ${FIELDS}`,
    [device, JSON.stringify(data), at],
  );
  const upserts = written.rows
    .map(workspace)
    .sort((a, b) => a.position - b.position)
    .map(listedWorkspace);
  const removed = await tx.query("delete from device_workspaces where device_id = $1 and id not in (select jsonb_array_elements_text($2::text::jsonb)) returning id", [
    device,
    JSON.stringify(reported.map((w) => w.id)),
  ]);
  return { upserts, removes: removed.rows.map((row) => text(row, "id")).sort() };
}
