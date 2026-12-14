import type { SqlDatabase } from "../../src/platform/db.js";
import { createSchemaTemplate, type DatabaseOptions, type TestDatabaseTemplate, usesPostgres } from "../db/database.js";
import { standard } from "./fixtures.js";
import { seedHub } from "./hub-fixture.js";

const seed = (db: SqlDatabase) => seedHub(db, standard);
let pgliteTemplate: Promise<TestDatabaseTemplate> | undefined;

/** The in-memory seed is immutable. A suite using a server owns its template until its last case closes. */
export function hubDatabaseTemplate(options: DatabaseOptions = {}): Promise<TestDatabaseTemplate> {
  if (!options.localOnly && usesPostgres()) return createSchemaTemplate(seed);
  pgliteTemplate ??= createSchemaTemplate(seed, { localOnly: true });
  return pgliteTemplate;
}
