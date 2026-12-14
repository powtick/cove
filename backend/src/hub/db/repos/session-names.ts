// Hub-owned session names. The keyed request holds the name until the session row takes it, or the launch fails.
import { SessionNameSchema } from "../../../ops/session.js";
import type { SqlRunner } from "../../../platform/db.js";
import { type Outcome, ok, refuse } from "../../outcome.js";
import { type NewRequest, setRequestSessionName } from "./requests.js";
import { first, flag, text } from "./row.js";

/** Raw ids always work. A live name wins over its archived history; a repeated archived name needs an id. */
export async function resolveSessionRef(db: SqlRunner, ref: string): Promise<Outcome<string>> {
  if (!SessionNameSchema.safeParse(ref).success) return ok(ref);
  const { rows } = await db.query(
    `select id, archived_at is null as active from sessions
     where id = $1 or (name = $1 and purpose is null)
     order by (id = $1) desc, (archived_at is null) desc, id limit 2`,
    [ref],
  );
  const row = first(rows);
  if (row === undefined) return ok(ref);
  const id = text(row, "id");
  if (id === ref || flag(row, "active") || rows.length === 1) return ok(id);
  return refuse("conflict", { message: "several archived sessions have this name; use a session id" });
}

/** Claim before checking live sessions, so a competing launch that just committed is visible. */
export async function reserveSessionName(db: SqlRunner, name: string | null | undefined, request?: Pick<NewRequest, "scope" | "request_id">): Promise<boolean> {
  if (name == null) return true;
  if (request !== undefined && !(await setRequestSessionName(db, request, name))) return false;
  const taken = await db.query("select id from sessions where id = $1 or (name = $1 and archived_at is null) limit 1", [name]);
  if (taken.rows.length === 0) return true;
  if (request !== undefined) await setRequestSessionName(db, request, null);
  return false;
}
