// `domain_profiles` is retained but no operation reads it any more (tables.md). Domain creation still writes its row,
// named after the domain, so that a hub rolled back to the previous release, which reads that row, keeps working
// (database.md: drops span two releases).
import type { SqlRunner } from "../../../platform/db.js";

export async function insertRetainedProfile(tx: SqlRunner, name: string, now: Date): Promise<void> {
  await tx.query("insert into domain_profiles (name, created_at, updated_at) values ($1, $2, $2)", [name, now.toISOString()]);
}
