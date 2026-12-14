/**
 * The tables, and the migrations that make them. Every table name starts
 * with `abp_`, so a product can keep its own tables in the same database.
 */
import { type SqliteDatabase, transaction } from "./driver.js";

/**
 * Migrations in order: `MIGRATIONS[n]` takes a database from schema version
 * `n` to `n + 1`. Released migrations are never changed; a new schema adds
 * one at the end.
 */
export const MIGRATIONS: readonly string[] = [
  `
  -- Sessions with anything stored, and their current epoch.
  CREATE TABLE abp_sessions (
    session TEXT PRIMARY KEY,
    epoch   INTEGER NOT NULL DEFAULT 0
  ) WITHOUT ROWID;

  -- Raw records: append-only, seq strictly increasing per session.
  CREATE TABLE abp_raw (
    session TEXT NOT NULL,
    seq     INTEGER NOT NULL,
    record  TEXT NOT NULL,
    PRIMARY KEY (session, seq)
  );

  -- The terminal log: the entry as JSON, its bytes apart.
  CREATE TABLE abp_term (
    session TEXT NOT NULL,
    seq     INTEGER NOT NULL,
    entry   TEXT NOT NULL,
    bytes   BLOB,
    PRIMARY KEY (session, seq)
  );

  -- Epochs and the decoder that made each.
  CREATE TABLE abp_epochs (
    session TEXT NOT NULL,
    epoch   INTEGER NOT NULL,
    decoder TEXT NOT NULL,
    PRIMARY KEY (session, epoch)
  ) WITHOUT ROWID;

  -- Event envelopes per epoch.
  CREATE TABLE abp_events (
    session  TEXT NOT NULL,
    epoch    INTEGER NOT NULL,
    seq      INTEGER NOT NULL,
    envelope TEXT NOT NULL,
    PRIMARY KEY (session, epoch, seq)
  );

  -- Where reading each session record file stands.
  CREATE TABLE abp_cursors (
    session TEXT NOT NULL,
    path    TEXT NOT NULL,
    cursor  TEXT NOT NULL,
    PRIMARY KEY (session, path)
  ) WITHOUT ROWID;

  -- The timeline projection: the latest version of each turn, item and
  -- interaction by (session, epoch, id). The rowid keeps the order they first
  -- came in, which breaks ties.
  CREATE TABLE abp_turns (
    session TEXT NOT NULL,
    epoch   INTEGER NOT NULL,
    id      TEXT NOT NULL,
    pos     INTEGER NOT NULL,
    turn    TEXT NOT NULL,
    UNIQUE (session, epoch, id)
  );
  CREATE INDEX abp_turns_pos ON abp_turns (session, epoch, pos);

  CREATE TABLE abp_items (
    session TEXT NOT NULL,
    epoch   INTEGER NOT NULL,
    id      TEXT NOT NULL,
    turn    TEXT NOT NULL,
    pos     INTEGER NOT NULL,
    item    TEXT NOT NULL,
    UNIQUE (session, epoch, id)
  );
  CREATE INDEX abp_items_turn ON abp_items (session, epoch, turn, pos);

  CREATE TABLE abp_interactions (
    session     TEXT NOT NULL,
    epoch       INTEGER NOT NULL,
    id          TEXT NOT NULL,
    turn        TEXT,
    interaction TEXT NOT NULL,
    UNIQUE (session, epoch, id)
  );
  CREATE INDEX abp_interactions_turn ON abp_interactions (session, epoch, turn);

  -- The summary table, with the columns it is filtered and ordered by.
  CREATE TABLE abp_summaries (
    session          TEXT PRIMARY KEY,
    host             TEXT,
    workspace        TEXT,
    archived         INTEGER NOT NULL,
    last_activity_at TEXT NOT NULL,
    summary          TEXT NOT NULL
  );
  CREATE INDEX abp_summaries_activity ON abp_summaries (last_activity_at, session);
  `,
];

/** The schema version this package writes. */
export const SCHEMA_VERSION = MIGRATIONS.length;

/** The schema version of a database (0 when it has no ABP tables). */
export function schemaVersion(db: SqliteDatabase): number {
  const table = db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = 'abp_meta'").all();
  if (table.length === 0) return 0;
  const row = db.prepare("SELECT value FROM abp_meta WHERE key = 'schema_version'").all()[0] as { value?: unknown } | undefined;
  return Number(row?.value ?? 0);
}

/**
 * Brings a database to {@link SCHEMA_VERSION}, in one transaction. A
 * database written by a newer version of this package is refused rather
 * than written to.
 */
export function migrate(db: SqliteDatabase): void {
  // Up to date: nothing to write (the database may even be read-only).
  if (schemaVersion(db) === SCHEMA_VERSION) return;
  transaction(db, () => {
    const version = schemaVersion(db);
    if (version > SCHEMA_VERSION) throw new Error(`the database has ABP store schema ${version}; this store knows up to ${SCHEMA_VERSION}`);
    if (version === SCHEMA_VERSION) return;
    db.exec("CREATE TABLE IF NOT EXISTS abp_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID");
    for (let v = version; v < SCHEMA_VERSION; v++) db.exec(MIGRATIONS[v]!);
    db.prepare("INSERT INTO abp_meta (key, value) VALUES ('schema_version', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(String(SCHEMA_VERSION));
  });
}
