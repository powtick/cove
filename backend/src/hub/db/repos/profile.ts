// This database contains one domain and one profile. Only update the selected field so independent edits compose.
import type { CoveProfile, OpParams } from "../../../ops/index.js";
import type { SqlRow, SqlRunner } from "../../../platform/db.js";
import { AVATAR_MAX_BYTES } from "../../../shared/constants.js";
import { first, int, text, textOrNull } from "./row.js";

function profile(row: SqlRow | undefined): CoveProfile | undefined {
  if (!row) return undefined;
  const avatar = textOrNull(row, "avatar_ref");
  return { name: text(row, "name"), ...(avatar !== null && { avatar }) };
}

export async function insertProfile(tx: SqlRunner, name: string, now: Date): Promise<void> {
  await tx.query("insert into domain_profiles (name, created_at, updated_at) values ($1, $2, $2)", [name, now.toISOString()]);
}

export async function readProfile(db: SqlRunner): Promise<CoveProfile | undefined> {
  return profile(first((await db.query("select name, avatar_ref from domain_profiles where only_row")).rows));
}

export async function changeProfile(tx: SqlRunner, change: OpParams<"profile/update">, now: Date): Promise<CoveProfile | undefined> {
  const name = change.field === "name";
  const sql = name ? "update domain_profiles set name = $1" : "update domain_profiles set avatar_ref = $1";
  const result = await tx.query(sql + ", updated_at = $2 where only_row returning name, avatar_ref", [name ? change.name : (change.avatar ?? null), now.toISOString()]);
  return profile(first(result.rows));
}

/** Lock the image before its profile. Bump its age so a concurrent cleanup also sees it as in use. */
export async function pinAvatar(tx: SqlRunner, ref: string, now: Date): Promise<"ok" | "invalid_params" | "attachment_too_large"> {
  const row = first((await tx.query("select size, kind from files where ref = $1 for update", [ref])).rows);
  if (!row || text(row, "kind") !== "image") return "invalid_params";
  if (int(row, "size") > AVATAR_MAX_BYTES) return "attachment_too_large";
  await tx.query("update files set updated_at = $2 where ref = $1", [ref, now.toISOString()]);
  return "ok";
}
