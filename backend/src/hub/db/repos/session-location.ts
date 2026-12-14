// Where a session runs (docs/architecture/tables.md `sessions`): its node, worktree and working directory. Read when a
// node asks for launch parameters and before a resume.
import type { SqlRunner } from "../../../platform/db.js";
import { first, isoOrNull, text, textOrNull } from "./row.js";

export interface SessionLocation {
  readonly id: string;
  readonly device: string;
  readonly name: string | null;
  readonly workspace_id: string | null;
  readonly worktree_id: string | null;
  readonly subdir: string | null;
  readonly archived_at: string | null;
  readonly model_id: string | null;
  readonly model_effort: string | null;
  readonly service_id: string | null;
  readonly purpose: "agent_setup" | null;
}

export async function sessionLocation(db: SqlRunner, session: string): Promise<SessionLocation | undefined> {
  const row = first(
    (await db.query("select id, name, node_device_id, workspace_id, worktree_id, subdir, archived_at, service_id, model_id, model_effort, purpose from sessions where id = $1", [session])).rows,
  );
  if (row === undefined) return undefined;
  return {
    id: text(row, "id"),
    device: text(row, "node_device_id"),
    name: textOrNull(row, "name"),
    workspace_id: textOrNull(row, "workspace_id"),
    worktree_id: textOrNull(row, "worktree_id"),
    subdir: textOrNull(row, "subdir"),
    archived_at: isoOrNull(row, "archived_at"),
    model_id: textOrNull(row, "model_id"),
    model_effort: textOrNull(row, "model_effort"),
    service_id: textOrNull(row, "service_id"),
    purpose: purposeOf(row.purpose),
  };
}

/** Purpose of a session row (`'agent_setup'` for temporary setup terminals, `null` for regular sessions, `undefined` if missing). */
export async function sessionPurpose(db: SqlRunner, session: string): Promise<"agent_setup" | null | undefined> {
  const row = first((await db.query("select purpose from sessions where id = $1", [session])).rows);
  if (row === undefined) return undefined;
  return purposeOf(row.purpose);
}

function purposeOf(value: unknown): SessionLocation["purpose"] {
  return value === "agent_setup" ? value : null;
}
