// The checked-in schema stands in for the previous release. Add a nullable column in its successor.
import { loadSchemaFiles, SCHEMA_RANGE } from "../../src/hub/db/migrations/load.js";
import { ensureSchema } from "../../src/hub/db/schema.js";
import type { SqlDatabase } from "../../src/platform/db.js";
import { fakeClock } from "../support/clock.js";

export const addColumn = "alter table devices add column migration_probe text";
export const changeRows = "update devices set name = 'changed'";

export function nextBuild(sql = addColumn) {
  const version = SCHEMA_RANGE.max;
  const file = { name: `${String(version).padStart(4, "0")}_probe.sql`, sql };
  return { files: [...loadSchemaFiles(), file], range: { min: version, max: version + 1 }, clock: fakeClock() };
}

export async function upgradeFixture(db: SqlDatabase) {
  const result = await ensureSchema(db, { ...nextBuild(), backup: async () => "/backups/test" });
  if (!result.ok) throw new Error(result.refusal.message);
}
