/**
 * The database connection passed to the store. The store needs four
 * things of it: run statements without parameters (`exec`), prepare a
 * statement, run it (`run`) and read its rows (`all`). Transactions are
 * statements too (`BEGIN IMMEDIATE`, `COMMIT`, `ROLLBACK`).
 *
 * `DatabaseSync` of `node:sqlite` (Node 22.5 and later) and `Database` of
 * `bun:sqlite` fit as they are. Both are synchronous: a store method does
 * its work in one go, so nothing else of the process runs between the
 * statements of a transaction.
 */

/** A value SQLite binds or returns. Booleans and `undefined` are never bound. */
export type SqlValue = null | number | bigint | string | Uint8Array;

/** A prepared statement. */
export interface SqliteStatement {
  /** Runs it; what it returns is not used. */
  run(...params: SqlValue[]): unknown;
  /** Runs it and returns its rows, each an object keyed by column name. */
  all(...params: SqlValue[]): unknown[];
}

/** A connection to one SQLite database. */
export interface SqliteDatabase {
  /** Runs one or more statements without parameters. */
  exec(sql: string): unknown;
  /** Compiles a statement; `?1`, `?2`… (or `?`) are its parameters. */
  prepare(sql: string): SqliteStatement;
}

/**
 * Runs `work` in one write transaction: everything it does is stored, or
 * nothing is when it throws (the error is thrown again).
 */
export function transaction<T>(db: SqliteDatabase, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // SQLite may have rolled back already (a full disk, for example).
    }
    throw error;
  }
}
