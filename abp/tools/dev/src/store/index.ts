/**
 * The dev tool's `Store`, on SQLite: tables, migrations, queries and
 * transactions as plain code, and a reference for a product writing its own.
 * The database connection is passed in (`node:sqlite`'s `DatabaseSync`,
 * `bun:sqlite`'s `Database`, or anything with the same four calls), so these
 * modules import no driver and run on Bun and on Node alike; `open.ts` opens
 * the dev tool's database file on `bun:sqlite`.
 */

export { type SqliteDatabase, type SqliteStatement, type SqlValue, transaction } from "./driver.js";
export { MIGRATIONS, migrate, SCHEMA_VERSION, schemaVersion } from "./schema.js";
export { SqliteStore, type SqliteStoreOptions } from "./store.js";
