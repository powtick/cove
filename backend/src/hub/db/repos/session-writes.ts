// Writes to `sessions` (docs/architecture/tables.md): the row a started session gets, archiving it when it ends,
// opening it again on resume. Reads for the list are in sessions.ts.
import type { OperationRequest } from "@agent-bridge/protocol";
import type { CoveActor } from "../../../ops/index.js";
import type { SqlRunner } from "../../../platform/db.js";
import { first, isoOrNull, text, textOrNull } from "./row.js";

export interface NewSession {
  readonly id: string;
  readonly device: string;
  readonly created_by: CoveActor;
  readonly name?: string | undefined;
  /** The `request_id` it was made with; a fork has none. */
  readonly request_id?: string | undefined;
  /** The project registration selected by the hub, including launches in plain directories. */
  readonly workspace_id?: string | undefined;
  readonly worktree_id?: string | undefined;
  readonly subdir?: string | undefined;
  readonly model_id?: string | undefined;
  readonly effort?: string | undefined;
  readonly service?: string | null | undefined;
  /** The topic it is in from the start. Without one it joins its creator's, when an agent's session made it. */
  readonly topic_id?: string | undefined;
  /** Temporary setup terminal (`agent/install`, `agent/update`, `agent/login`): excluded from lists, archives and pushes. */
  readonly purpose?: "agent_setup" | undefined;
}

/** The topic a session is in. Its row stays as it is until the transaction ends, so a session joining by it joins one that is there. */
export async function topicOfSession(tx: SqlRunner, session: string): Promise<string | undefined> {
  const row = first((await tx.query("select topic_id from sessions where id = $1 for share", [session])).rows);
  return row && (textOrNull(row, "topic_id") ?? undefined);
}

/** Inserts the row; a second insert of the same session (a retry that got the same answer) changes nothing. */
export async function insertSession(tx: SqlRunner, s: NewSession, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const result = await tx.query(
    `insert into sessions (id, node_device_id, created_by, request_id, workspace_id, worktree_id, subdir, purpose, service_id, opened_at, created_at, updated_at, name, model_id, model_effort, topic_id)
     values ($1, $2, $3::text::jsonb, $4, $5, $6, $7, $8, $9, $10, $10, $10, $11, $12, $13, $14)
     on conflict (id) do nothing`,
    [
      s.id,
      s.device,
      JSON.stringify(s.created_by),
      s.request_id ?? null,
      s.workspace_id ?? null,
      s.worktree_id ?? null,
      s.subdir ?? null,
      s.purpose ?? null,
      s.service ?? null,
      at,
      s.name ?? null,
      s.model_id ?? null,
      s.effort ?? null,
      s.topic_id ?? (s.created_by.kind === "agent" ? await topicOfSession(tx, s.created_by.session) : undefined) ?? null,
    ],
  );
  return result.count === 1;
}

/** Registers a hand-started session against the authenticated host's active device. */
export async function insertAdoptedSession(tx: SqlRunner, s: Pick<NewSession, "id" | "worktree_id" | "subdir"> & { host: string; at: string }): Promise<void> {
  await tx.query(
    `insert into sessions (id, node_device_id, created_by, worktree_id, subdir, opened_at, created_at, updated_at)
     select $1, device_id, jsonb_build_object('kind','device','device',device_id), $3, $4, $5, $5, $5 from nodes where host_id = $2 and removed_at is null
     on conflict (id) do nothing`,
    [s.id, s.host, s.worktree_id ?? null, s.subdir ?? null, s.at],
  );
}

/** Marks the session archived; `undefined` when it already was, does not exist, or is a temporary setup terminal. */
export async function archiveSession(tx: SqlRunner, session: string, now: Date, close?: OperationRequest): Promise<string | undefined> {
  const row = first(
    (
      await tx.query(
        "update sessions set archived_at = $2, archive_close = $3::text::jsonb, updated_at = $2, pending_switch = null where id = $1 and archived_at is null and purpose is null returning archived_at",
        [session, now.toISOString(), close ? JSON.stringify(close) : null],
      )
    ).rows,
  );
  return row === undefined ? undefined : (isoOrNull(row, "archived_at") ?? undefined);
}

/** Archives every active non-setup session on `deviceId` (when its node is removed); returns their ids in order. */
export async function archiveNodeSessions(tx: SqlRunner, deviceId: string, now: Date): Promise<string[]> {
  const at = now.toISOString();
  const rows = (
    await tx.query("update sessions set archived_at = $2, updated_at = $2, pending_switch = null where node_device_id = $1 and archived_at is null and purpose is null returning id", [deviceId, at])
  ).rows;
  return rows.map((r) => text(r, "id")).sort();
}

/**
 * Opens an archived session again: no longer archived, `opened_at` now (it moves to the end of the active list), and
 * the project and worktree it continues in. Returns whether it was archived.
 */
export async function reopenSession(
  tx: SqlRunner,
  session: string,
  target: {
    readonly workspace: string | undefined;
    readonly worktree: string | null;
    readonly service: string | null;
    readonly model_id?: string | undefined;
    readonly effort?: string | undefined;
    readonly name: string | null;
  },
  now: Date,
): Promise<boolean> {
  const at = now.toISOString();
  const rows = (
    await tx.query(
      "update sessions set archived_at = null, archive_close = null, opened_at = $2, workspace_id = $3, worktree_id = $4, service_id = $5, name = $6, model_id = $7, model_effort = $8, pending_switch = null, updated_at = $2 where id = $1 and archived_at is not null returning id",
      [session, at, target.workspace ?? null, target.worktree, target.service, target.name, target.model_id ?? null, target.effort ?? null],
    )
  ).rows;
  return rows.length === 1;
}

/** Locks the session row (lock order: sessions before file_uses). */
export async function lockSession(tx: SqlRunner, session: string): Promise<string | undefined> {
  const row = first((await tx.query("select id from sessions where id = $1 for update", [session])).rows);
  return row === undefined ? undefined : text(row, "id");
}

export interface LockedSession {
  readonly id: string;
  readonly device: string;
  readonly archived_at: string | null;
  readonly purpose: string | null;
}

/** Locks the session row and returns its device and archive state. */
export async function lockSessionState(tx: SqlRunner, session: string): Promise<LockedSession | undefined> {
  const row = first((await tx.query("select id, node_device_id, archived_at, purpose from sessions where id = $1 for update", [session])).rows);
  if (row === undefined) return undefined;
  return {
    id: text(row, "id"),
    device: text(row, "node_device_id"),
    archived_at: isoOrNull(row, "archived_at"),
    purpose: textOrNull(row, "purpose"),
  };
}
