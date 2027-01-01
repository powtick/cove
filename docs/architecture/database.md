# Database: tables, transactions and migrations on upgrade

The hub uses PostgreSQL 18 (local development uses PGlite, see [development.md](development.md#local-development-and-database-testing-strategy)). This document covers the rules for creating tables, writing and changing them.

What data is stored is in [storage.md](storage.md), each table's columns and the lock order are in [tables.md](tables.md), and general code rules are in [conventions.md](conventions.md).

## 1. How tables are split

- **Two kinds of tables**:
  - **ABP hosted tables**: store sessions, raw records, events, etc.; the structure is fixed by ABP's `Store` interface and must pass `@agent-bridge/conformance`'s store suite. Table names carry the `abp_` prefix, are read and written only through the `Store` interface, and never join a transaction with business tables.
    - Letter status reads events newest first. The query checks for the JSON-encoded input ID in each envelope before parsing candidate events and comparing the exact input ID.
    - Payload columns (raw records, events, projections, summaries) use `text`, not `jsonb`: the store suite requires an exact round trip, while `jsonb` reorders keys and rewrites numbers; `last_activity_at` is also stored as `text`, because ABP's pagination token carries this string and compares it as is.
    - Ordering at the same position uses a `bigserial` `seq_id` (replacing SQLite's `rowid`), which is not changed when a row is updated.
  - **Cove business tables**: devices and roles, credentials, pairing codes, push, letters, operation audit, scheduled tasks, domain settings, to-dos.
- **Split tables by domain**:
  - one table per domain object, such as devices, credentials, pairing codes, scheduled tasks, task runs.
  - for an object's auxiliary data, whether to split depends on how it is read and written:
    - what is always read and written together goes in the same table;
    - what grows differently is split out, such as a task and its endlessly growing run records.
- **No wide tables**:
  - do not cram unrelated things into one table, and leave no row of "might be useful later" columns.
  - columns with very different read/write frequencies (such as large content and status) are split into two tables.
- **Nor one table per feature**:
  - small configuration of the same kind uses one key-value table, such as domain settings `domain_settings` (`key`, `value jsonb`, `version`); do not create a table per switch.
  - new features first check whether they fit in existing tables.
  - deferred work (push, scheduled due times, cleanup, backfill) all goes into one to-do table `jobs`; do not create a queue table per feature (see [storage.md](storage.md#hub-to-do-table)).
- **`jsonb` holds only**:
  - things whose structure is defined elsewhere and are read and written whole (ABP event bodies, action parameters);
  - extension fields not used in query conditions.

  Anything queried, sorted or joined by must be an ordinary column.

## 2. Naming and columns

- **Names**: table and column names use lowercase `snake_case`.
  - table names are plural, such as `devices` and `task_runs`.
  - business tables carry no prefix. Plugins have no tables of their own (see [plugins.md](plugins.md)).
- **Primary keys**:
  - use `text` for externally generated ids (time-ordered ids injected by the caller, see [AGENTS.md](../../AGENTS.md));
  - do not use auto-increment sequences as external ids.
- **Time**:
  - always `timestamptz`;
  - every business table has `created_at` and `updated_at`.
- **Foreign keys**:
  - all are indexed;
  - the delete policy is stated: `cascade`, `restrict` or `set null`, for example deleting a task also deletes its runs.
- **Constraints**: what can be expressed with `not null`, `check` or `unique` goes into the database, not just code.
- **Indexes**:
  - create them for real queries, not in advance;
  - list queries need an index covering "filter + sort + paginate";
  - look at `EXPLAIN` before launching a new query.

## 3. Writing: performance, transactions, deadlocks

- **Pagination**:
  - use cursors, paginating by an ordered id or "time + id", not large `OFFSET`s.
  - list interfaces all have limits.
- **Batching**:
  - batched writes such as the outbox and events use one statement or one transaction per batch.
  - do not `insert` row by row in a loop and do not query the database in a loop.
- **Transactions**:
  - short, covering only the writes one business action needs to complete atomically;
  - no network requests, waiting for other processes or reading large files inside a transaction.
- **Locks and deadlocks**:
  - **Lock order**:
    - when one transaction modifies multiple rows or tables, lock in a fixed order: tables in a fixed order, and within a table by primary key ascending.
    - this order is written in `hub/db/lock-order.ts` (table order in [tables.md](tables.md#4-lock-order)); repository code references it, and tests check every multi-table transaction.
  - **Optimistic locking**:
    - use optimistic locking for concurrent modification of the same row (settings, tasks): compare the `version` column then update;
    - on version mismatch return `conflict`, and the caller re-reads and retries;
    - do not hold row locks for long.
  - **Timeouts**:
    - set `lock_timeout` and `statement_timeout`; do not wait indefinitely;
    - on deadlock or lock timeout return a fixed error name, and the entry point decides whether to retry (only idempotent operations retry).
- **Connections**:
  - pool size is configurable;
  - in the PGlite development environment the pool size is 1, so code must not depend on concurrent connections.

## 4. Migrations on upgrade

DDL is sealed, with `0001`–`0004` as the baseline. A database that records a fingerprint in `schema_state` but has no `schema_migrations` ledger can only transition on a normal startup. If the fingerprint matches, register four rows and keep the data; if it does not match, back up first then rebuild. After the transition, remove `schema_state`. A dry run encountering either case refuses before the backup and the write, and the program the launcher falls back to can still read the original fingerprint.

**What must be guaranteed**:
- The hub may pause briefly when upgrading: restart for a few seconds, and the app reconnects automatically.
- Agent sessions running on each node must not break. While the hub is away, nodes keep running and writes go into the local outbox first, uploaded after the hub returns (see [storage.md](storage.md)).
- The hub keeps serving while an update migrates its database. Migrations do not lock tables for long and give up a lock they cannot have at once.
- With the migration ledger, a failed upgrade can fall straight back to the previous version without restoring a backup.

**Migration files**:
- They live in the hub's `db/migrations/` directory (see [development.md](development.md#module-layout)) and are named by sequence, such as `0007_add_task_runs.sql`; numbered continuously from 0001, imported in order in `load.ts`, and bundled into a single file. The checksum is the SHA-256 of the SQL file's original text.
- Append only: shipped migration files are never changed. A mistake is fixed with a new migration.
- One release adds at most one migration. The release before accepts a structure one ahead of its own, so after a second one a failed upgrade could not fall back. Combine what has not shipped yet.
- A new migration states in its file header why it exists and whether it is "add only" or which step of a "two-release split".

**Automatic execution**:
1. **Lock**. The hub takes a mutual-exclusion `pg_try_advisory_lock` (`SCHEMA_ADVISORY_LOCK_KEY`) on a dedicated connection; if the lock is taken or DDL lock acquisition times out it returns `db_busy`. Only `lock_timeout` is set; the pool's `statement_timeout` is disabled on the migration connection, and the lock is released at the end.
2. **Verify**. First read `schema_migrations`. An already-applied known migration whose checksum differs, or a known number missing from the registered sequence, reports `migration_tampered`. On rollback, unrecognized migration numbers are skipped and their records kept. A non-empty database with neither a ledger nor a transition marker refuses to start. Execution failure reports `schema_failed`.
3. **Check range**. Each hub version states `SCHEMA_RANGE` in `load.ts`. `min` is the lowest migration number the runtime needs, and `max` is its own last number plus one. The highest number after backfilling pending migrations is judged, and anything outside the range refuses to write to the database, reporting `schema_too_new` with a hint to upgrade the hub. Currently 10 to 11 is supported.
4. **Back up**. Only when a pending migration can change or remove stored data, or a database from before the baseline is taken over, take one [backup](storage.md#automatic-backup-and-failure-recovery) while holding the lock; failure reports `schema_backup_failed` and the database is not changed. `migrations/changes.ts` decides from the SQL. It lists the statements that leave stored data alone: `create table`, `create index`, `comment on`, `insert` without an update, and `alter table` that adds, drops a constraint, or changes a default or `not null`. Anything else needs the backup. The daily backup covers the rest.
5. **Execute**. Backfill one by one by number. Each file is one transaction, with the SQL and the ledger row (`version`, `checksum`, `applied_at`) committed in the same transaction. On failure only this one rolls back, and a restart continues from the first unregistered migration. A file marked `-- no-transaction` contains only one named `create index concurrently` or `create unique index concurrently`. First query `pg_index`: a same-named object must be checked for table, uniqueness and index definition. Missing indexes are created, invalid ones are dropped and recreated, and valid ones only get their registration backfilled. The ledger is written only after the index is built.
6. **Roll back**. A dry run can also apply append-only migrations. On failure only the previous program is restored, keeping committed migrations. Releases guarantee the previous version can read and write this version's structure, see [Startup and rollback](deployment.md#install-upgrade-and-uninstall).

**Beside the running hub**: during an update the new version runs these steps while the hub before it keeps serving (`db/online.ts`, see [deployment.md](deployment.md#install-upgrade-and-uninstall)).
- It runs only when the running hub's `SCHEMA_RANGE.max` covers the result. Otherwise the migrations wait until that hub has stopped.
- The backup, when one is needed, comes before the schema lock is taken and excludes every other backup ([storage.md](storage.md#automatic-backup-and-failure-recovery)). `pg_dump` holds every table, so a backup already running ends first. With nothing to migrate there is no wait.
- A lock is waited for `SCHEMA_ONLINE_LOCK_TIMEOUT_MS`, shorter than the hub's own `DB_LOCK_TIMEOUT_MS` because the hub's statements queue behind the wait. Then it tries again every few seconds. A table that stays locked for `SCHEMA_ONLINE_BUSY_MS` ends the update with `db_busy`. One backup covers all attempts.
- The hub's SQL names its columns. PostgreSQL refuses a cached statement whose columns changed inside a transaction, so `select *` would fail once a migration adds a column ([check C14](checks.md)).

**Handled by kind of change**:
- **Add something** (table, column, index, constraint): done in one step in one release. This is the vast majority. New columns are nullable or carry a default.
- **Drop, rename, change type**: shipped as two releases; such changes are rare.
  1. **This release**:
     - add the new table or column, with new code writing both old and new places;
     - old data is backfilled in batches by the to-do table, one small transaction per batch, interruptible and resumable with progress stored in the database. Backfill is not part of the startup migration.
  2. **Next release**: after backfill completes, reads move to the new only, and then the old is dropped.

  This way the previous hub version can always run on the current structure.

**DDL style**:
- **Create index**: for large tables use `create index concurrently`, mark the migration file `-- no-transaction`, and run it separately.
- **Add constraint**: add it `not valid` first, then `validate constraint` separately.
- **Add column**: adding a column with a default can be done directly, but the default must be a constant-like expression that never changes, otherwise the whole table is rewritten. Changing a type rewrites the whole table, go through the "two-release split".
- **Rename**: do not `rename` tables and columns in use directly; go through the "two-release split".
- **Lock waits**: the migration connection sets a short `lock_timeout`, see `SCHEMA_LOCK_TIMEOUT_MS` in `backend/src/shared/constants.ts`. If the lock cannot be obtained, fail and exit rather than queueing and blocking reads and writes.

**Tests**. Local PGlite and CI's Postgres 18 both cover: empty database; dry run refusing the transition with normal startup keeping data; no pending migration or an additive one skipping the backup; adding a column with sample data; continued read/write after rollback; tampering; out of range; backup failure; transaction rollback and interrupted concurrent index resumed; and the store suite runs before and after migrations. Postgres additionally uses two connections to test the advisory lock being taken and a table that is locked while the next version migrates beside the hub. Cases are in `backend/test/db/`.
