// The dev tool's store: its SQLite store (./store.ts) on bun:sqlite, one
// database file per run directory. Every append is in the file before it is
// acknowledged, so a run can be read (or opened again) after the process is
// gone.
import { Database } from "bun:sqlite";

import { SqliteStore } from "./store.js";

/** The database file in a run directory. */
export const STORE_FILE = "store.sqlite";

/** Opens the store in a database file, creating it (and its tables) when needed. */
export function openStore(path: string): SqliteStore {
  return new SqliteStore(new Database(path, { create: true }));
}

/** Closes the store's database. */
export function closeStore(store: SqliteStore): void {
  (store.db as Database).close();
}
