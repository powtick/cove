// `sessions` and the ABP summary each session has (docs/architecture/tables.md): the rows behind
// `_cove/session/list`, and how far the user has seen each one. Setup terminals (`purpose`) are never listed.
import { OperationRequestSchema, type SessionSummary, SessionSummarySchema } from "@agent-bridge/protocol";

import { type CoveActor, CoveActorSchema, TERMINAL_AGENT } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import type { ServiceSelection } from "../../sessions/model.js";
import { first, IDS, idList, iso, isoOrNull, json, text, textOrNull } from "./row.js";
import { decodePendingSwitch } from "./session-services.js";

/** The device a session runs on: what the CLI and the gateway's lookups need, without the summary. */
export interface SessionFactsRow {
  readonly archived: boolean;
  readonly id: string;
  readonly device: string;
  readonly replaced_by: string | null;
}

export async function sessionFacts(db: SqlRunner, session: string): Promise<SessionFactsRow | undefined> {
  const row = first((await db.query("select id, node_device_id, archived_at, replaced_by from sessions where id = $1", [session])).rows);
  return row === undefined ? undefined : { id: text(row, "id"), device: text(row, "node_device_id"), archived: row.archived_at !== null, replaced_by: textOrNull(row, "replaced_by") };
}

/** The archive row is authoritative even if the terminal is still publishing a live ABP summary. */
export async function archivedSessionsOnDevice(db: SqlRunner, device: string, sessions: readonly string[]): Promise<string[]> {
  const result = await db.query(`select id from sessions where id in ${IDS} and node_device_id = $2 and purpose is null and archived_at is not null`, [idList(sessions), device]);
  return result.rows.map((row) => text(row, "id"));
}

/** One row of the session list. */
export interface SessionListRow {
  readonly id: string;
  readonly device: string;
  readonly created_by: CoveActor;
  readonly worktree_id: string | null;
  readonly opened_at: string;
  readonly archived_at: string | null;
  readonly seen_at: string | null;
  readonly summary: SessionSummary;
  readonly service_id: string | null;
  readonly pending_switch: ServiceSelection | undefined;
  readonly home_name?: string | undefined;
  readonly home_topic?: string | undefined;
  readonly topic_id: string | null;
  readonly replaced_by: string | null;
}

export interface ListQuery {
  readonly archived: boolean;
  readonly recent?: boolean | undefined;
  readonly agentsOnly?: boolean | undefined;
  readonly includeArchived?: boolean | undefined;
  readonly by?: string | undefined;
  readonly session?: string | undefined;
  readonly query?: string | undefined;
  readonly device?: string | undefined;
  readonly topic?: string | undefined;
  /** The `(time, id)` the previous page ended at. */
  readonly after?: { readonly at: string; readonly id: string } | undefined;
  /** Absent: all of them. */
  readonly limit?: number | undefined;
}

const LIST_COLUMNS =
  "s.id, s.node_device_id, s.created_by, s.worktree_id, s.service_id, s.pending_switch, s.opened_at, s.archived_at, s.seen_at, s.archive_close, s.topic_id, s.replaced_by, su.summary,h.topic as home_topic,h.name as home_name";
const HOME_JOIN = "left join topic_homes h on h.device=s.node_device_id and h.workspace=coalesce(s.workspace_id,su.summary::jsonb #>> '{workspace,id}')";

/** A page of sessions: active ones by `(opened_at, id)`, archived ones by `(archived_at, id)` newest first. */
export async function listSessions(db: SqlRunner, q: ListQuery): Promise<SessionListRow[]> {
  const { params, where } = sessionFilters(q);
  const desc = q.archived || q.recent;
  const column = q.recent ? "su.last_activity_at" : q.archived ? "s.archived_at" : "s.opened_at";
  if (q.after !== undefined) {
    params.push(q.after.at, q.after.id);
    const [at, id] = [`$${params.length - 1}::${q.recent ? "text" : "timestamptz"}`, `$${params.length}`];
    where.push(desc ? `(${column}, s.id) < (${at}, ${id})` : `(${column}, s.id) > (${at}, ${id})`);
  }
  if (q.limit !== undefined) params.push(q.limit);
  const order = desc ? `${column} desc, s.id desc` : `${column}, s.id`;
  const rows = await db.query(
    `select ${LIST_COLUMNS}
     from sessions s
     join devices d on d.id = s.node_device_id
     join abp_summaries su on su.session = s.id
     ${HOME_JOIN}
     where ${where.join(" and ")}
     order by ${order}${q.limit === undefined ? "" : ` limit $${params.length}`}`,
    params,
  );
  return rows.rows.flatMap((row) => {
    const parsed = listRow(row);
    return parsed === undefined ? [] : [parsed];
  });
}

/** One session's row for the list, and what kind of session it is; `undefined` when there is no such session. */
export async function sessionLookup(db: SqlRunner, session: string): Promise<{ readonly purpose: "agent_setup" | null; readonly row: SessionListRow | undefined } | undefined> {
  const rows = await db.query(
    `select s.purpose, ${LIST_COLUMNS}
     from sessions s
     join devices d on d.id = s.node_device_id
     left join abp_summaries su on su.session = s.id
     ${HOME_JOIN}
     where s.id = $1`,
    [session],
  );
  const row = first(rows.rows);
  if (row === undefined) return undefined;
  const purpose = textOrNull(row, "purpose") === "agent_setup" ? "agent_setup" : null;
  // A summary this build cannot read (or none yet) leaves nothing to list.
  return { purpose, row: textOrNull(row, "summary") === null ? undefined : listRow(row) };
}

/** One session as the list shows it. */
export async function listedSession(db: SqlRunner, session: string): Promise<SessionListRow | undefined> {
  const found = await sessionLookup(db, session);
  return found?.purpose === null ? found.row : undefined;
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

function listRow(row: SqlRow): SessionListRow | undefined {
  // The summary is the bridge's, stored verbatim; one this build cannot read is left out rather than failing the page.
  const summary = SessionSummarySchema.safeParse(JSON.parse(text(row, "summary")));
  if (!summary.success) return undefined;
  return {
    id: text(row, "id"),
    device: text(row, "node_device_id"),
    created_by: CoveActorSchema.parse(json(row, "created_by")),
    worktree_id: textOrNull(row, "worktree_id"),
    opened_at: iso(row, "opened_at"),
    archived_at: isoOrNull(row, "archived_at"),
    seen_at: isoOrNull(row, "seen_at"),
    summary: row.archive_close && !summary.data.close ? { ...summary.data, close: OperationRequestSchema.parse(json(row, "archive_close")) } : summary.data,
    service_id: textOrNull(row, "service_id"),
    pending_switch: decodePendingSwitch(row),
    home_name: textOrNull(row, "home_name") ?? undefined,
    home_topic: textOrNull(row, "home_topic") ?? undefined,
    topic_id: textOrNull(row, "topic_id"),
    replaced_by: textOrNull(row, "replaced_by"),
  };
}

/** Moves how far the user has seen `session` forward (never back). Returns the stored mark, or `undefined` when it did not move. */
export async function markSeen(db: SqlRunner, session: string, seenAt: string, now: Date): Promise<string | undefined> {
  const rows = await db.query("update sessions set seen_at = $2, updated_at = $3 where id = $1 and purpose is null and (seen_at is null or seen_at < $2::timestamptz) returning seen_at", [
    session,
    seenAt,
    now.toISOString(),
  ]);
  const row = first(rows.rows);
  return row === undefined ? undefined : iso(row, "seen_at");
}

function sessionFilters(q: ListQuery) {
  const params: (string | number | boolean)[] = [];
  const where = ["s.purpose is null"];
  if (q.agentsOnly) {
    params.push(TERMINAL_AGENT);
    where.push(`su.summary::jsonb->'agent'->>'id' <> $${params.length}`);
  }
  if (!q.includeArchived) where.push(q.archived ? "s.archived_at is not null" : "s.archived_at is null");
  if (q.session !== undefined) {
    params.push(q.session);
    where.push(`s.id = $${params.length}`);
  }
  if (q.by !== undefined) {
    params.push(q.by);
    where.push("s.created_by ->> 'kind' = 'agent'", `s.created_by ->> 'session' = $${params.length}`);
  }
  if (q.device !== undefined) {
    params.push(q.device);
    where.push(`s.node_device_id = $${params.length}`);
  }
  if (q.topic !== undefined) {
    params.push(q.topic);
    where.push(`s.topic_id = $${params.length}`);
  }
  if (q.query !== undefined && q.query.trim() !== "") {
    params.push(`%${escapeLike(q.query.trim())}%`);
    const p = `$${params.length}`;
    where.push(`(s.search_text ilike ${p} or d.name ilike ${p} or (su.summary::jsonb ->> 'title') ilike ${p}
      or (su.summary::jsonb -> 'workspace' ->> 'name') ilike ${p} or (su.summary::jsonb -> 'workspace' ->> 'branch') ilike ${p}
      or (su.summary::jsonb -> 'workspace' -> 'repo' ->> 'name') ilike ${p})`);
  }
  return { params, where };
}
