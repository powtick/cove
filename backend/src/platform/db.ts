// Postgres access. The only module that uses `Bun.sql`: everything above it sees the interfaces here
// (docs/architecture/development.md “Platform interface isolation”). What goes in the database: docs/architecture/database.md.

import { SQL } from "bun";

import { DB_LOCK_TIMEOUT_MS, DB_POOL_SIZE, DB_STATEMENT_TIMEOUT_MS } from "../shared/constants.js";

/** A value a statement carries. Byte columns (`bytea`) take and give bytes; an array binds to `= any($n)`. */
export type SqlValue = string | number | boolean | null | Uint8Array | readonly string[];

/** A row as Postgres gives it: `bigint` and `numeric` arrive as strings, `jsonb` as its text. */
export interface SqlRow {
  readonly [column: string]: unknown;
}

export interface SqlResult<Row extends SqlRow = SqlRow> {
  readonly rows: readonly Row[];
  /** Rows read, or rows written by a statement that returns none. */
  readonly count: number;
}

/** How long a connection waits before it gives up. */
export interface SqlTimeouts {
  readonly statementMs: number;
  readonly lockMs: number;
}

export interface SqlRunner {
  query<Row extends SqlRow = SqlRow>(text: string, params?: readonly SqlValue[]): Promise<SqlResult<Row>>;
  /** Runs a script of several statements in one round trip (a migration file). Takes no parameters. */
  script(text: string): Promise<void>;
}

export interface SqlConnection extends SqlRunner {
  /** `begin` … `commit`, with `rollback` when `run` throws. Not nested: a pool of one would deadlock. */
  transaction<T>(run: (tx: SqlRunner) => Promise<T>): Promise<T>;
  /** Sets this connection's timeouts: migrations wait for locks on their own terms. */
  setTimeouts(timeouts: SqlTimeouts): Promise<void>;
}

export interface SqlDatabase extends SqlRunner {
  transaction<T>(run: (tx: SqlRunner) => Promise<T>): Promise<T>;
  /** Keeps one connection for work that has to stay on it: advisory locks, migrations. */
  connection<T>(run: (connection: SqlConnection) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** The SQLSTATE codes the hub answers for by name (`conflict`, `db_busy`). */
export const SQL_STATE = {
  uniqueViolation: "23505",
  foreignKeyViolation: "23503",
  checkViolation: "23514",
  serializationFailure: "40001",
  deadlockDetected: "40P01",
  lockNotAvailable: "55P03",
  queryCanceled: "57014",
} as const;

/** The SQLSTATE a failed statement came back with, when it carries one. */
export function sqlStateOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const state = Reflect.get(error, "errno");
  return typeof state === "string" ? state : undefined;
}

/** True when the statement failed because another transaction held what it needed. */
export function isLockFailure(error: unknown): boolean {
  const state = sqlStateOf(error);
  return state === SQL_STATE.deadlockDetected || state === SQL_STATE.lockNotAvailable || state === SQL_STATE.queryCanceled;
}

/** True when the database could not be reached at all, so the same statement may work later. */
export function isUnreachable(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = Reflect.get(error, "code");
  if (typeof code === "string" && code.startsWith("ERR_POSTGRES_CONNECTION")) return true;
  // SQLSTATE class 08: connection exception.
  return sqlStateOf(error)?.startsWith("08") === true;
}

export interface SqlDatabaseOptions {
  /** PostgreSQL connection URL (`postgres://…`). */
  readonly url?: string;
  /** A unix socket to connect to instead: PGlite in development and in tests. */
  readonly path?: string;
  readonly database?: string;
  readonly username?: string;
  /** Connections to keep open. PGlite serves one at a time. */
  readonly max?: number;
  readonly timeouts?: SqlTimeouts;
}

const DEFAULT_TIMEOUTS: SqlTimeouts = { statementMs: DB_STATEMENT_TIMEOUT_MS, lockMs: DB_LOCK_TIMEOUT_MS };

/** Opens the pool. Connections are made as they are needed, so this does not reach the server yet. */
export function openDatabase(options: SqlDatabaseOptions = {}): SqlDatabase {
  const max = options.max ?? DB_POOL_SIZE;
  const sql =
    options.url === undefined
      ? new SQL({
          adapter: "postgres",
          max,
          path: options.path,
          database: options.database ?? "postgres",
          username: options.username ?? "postgres",
        })
      : new SQL({ adapter: "postgres", max, url: options.url });
  return new PoolDatabase(sql, options.timeouts ?? DEFAULT_TIMEOUTS);
}

class PoolDatabase implements SqlDatabase {
  readonly #sql: SQL;
  readonly #timeouts: SqlTimeouts;

  constructor(sql: SQL, timeouts: SqlTimeouts) {
    this.#sql = sql;
    this.#timeouts = timeouts;
  }

  query<Row extends SqlRow = SqlRow>(text: string, params?: readonly SqlValue[]): Promise<SqlResult<Row>> {
    return this.connection((connection) => connection.query<Row>(text, params));
  }

  script(text: string): Promise<void> {
    return this.connection((connection) => connection.script(text));
  }

  transaction<T>(run: (tx: SqlRunner) => Promise<T>): Promise<T> {
    return this.connection((connection) => connection.transaction(run));
  }

  async connection<T>(run: (connection: SqlConnection) => Promise<T>): Promise<T> {
    const reserved = await this.#sql.reserve();
    try {
      const connection = new PooledConnection(reserved);
      await connection.setTimeouts(this.#timeouts);
      return await run(connection);
    } finally {
      await reserved.release();
    }
  }

  async close(): Promise<void> {
    await this.#sql.end();
  }
}

class PooledConnection implements SqlConnection {
  readonly #sql: SQL;
  #open = false;

  constructor(sql: SQL) {
    this.#sql = sql;
  }

  async query<Row extends SqlRow = SqlRow>(text: string, params?: readonly SqlValue[]): Promise<SqlResult<Row>> {
    const result = params === undefined ? await this.#sql.unsafe<Row[]>(text) : await this.#sql.unsafe<Row[]>(text, [...params]);
    return { rows: result, count: result.count };
  }

  async script(text: string): Promise<void> {
    await this.#sql.unsafe<unknown[]>(text).simple();
  }

  async setTimeouts(timeouts: SqlTimeouts): Promise<void> {
    await this.query("select set_config('statement_timeout', $1, false), set_config('lock_timeout', $2, false)", [`${timeouts.statementMs}ms`, `${timeouts.lockMs}ms`]);
  }

  async transaction<T>(run: (tx: SqlRunner) => Promise<T>): Promise<T> {
    if (this.#open) throw new Error("a transaction is already open on this connection");
    this.#open = true;
    try {
      await this.query("begin");
      const value = await run(this);
      await this.query("commit");
      return value;
    } catch (error) {
      // A failed `rollback` means the connection is gone; the error from the work itself is the one to report.
      await this.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      this.#open = false;
    }
  }
}
