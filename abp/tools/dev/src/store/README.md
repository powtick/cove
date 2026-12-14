# The dev tool's SQLite store

`SqliteStore` is the `Store` the dev tool keeps its runs in (`bun run dev`, and the aggregator's `--mirror`). ABP defines the `Store` interface and its rules ([Storage](../../../../spec/bridge.md#storage)), not a storage format: a product writes its own store and checks it with the store suite of `@agent-bridge/conformance`. This one is a reference for that, on SQLite, next to `MemoryStore`.

The storage logic is plain code: the tables and their migrations, every query, the transactions. The database connection is passed in, so these modules import no driver; anything with `exec`, `prepare`, `run` and `all` fits (`SqliteDatabase`), and both `node:sqlite` and `bun:sqlite` fit as they are:

```ts
// Bun: what the dev tool does (open.ts)
import { Database } from "bun:sqlite";

const store = new SqliteStore(new Database("/path/to/store.sqlite", { create: true }));
const bridge = new Bridge(engine, { store, fs, clients, clock });
```

```ts
// Node 22.5 or later
import { DatabaseSync } from "node:sqlite";

const store = new SqliteStore(new DatabaseSync("/path/to/store.sqlite"));
```

A driver with another shape needs a few lines: `exec(sql)` runs statements without parameters, `prepare(sql)` returns a statement whose `run(...params)` and `all(...params)` bind `?1`, `?2`… positionally (`null`, numbers, bigints, strings and `Uint8Array`; never booleans or `undefined`) and `all` returns the rows as objects keyed by column name. The driver must be synchronous: a store method does its work in one go, so nothing else of the process runs between the statements of a transaction. Whoever opens the connection closes it; `store.db` is the connection passed in.

## What it stores, and how

It keeps every rule of [Storage](../../../../spec/bridge.md#storage) and passes the store suite of `@agent-bridge/conformance`, the same suite `MemoryStore` passes; every capability case of echo and the aggregator's cases pass on it, on Bun and on Node (see [Tests](#tests)).

| Table | Holds |
| --- | --- |
| `abp_sessions` | every session with anything stored, and its current epoch |
| `abp_raw` | raw records, as JSON, by (session, seq) |
| `abp_term` | the terminal log: each entry as JSON, the output bytes apart as a blob |
| `abp_epochs`, `abp_events` | the decoder of each epoch; event envelopes by (session, epoch, seq) |
| `abp_cursors` | where reading each session record file stands, by (session, path) |
| `abp_turns`, `abp_items`, `abp_interactions` | the timeline projection: the latest version by (session, epoch, id), with `pos` and `turn` as columns to page by |
| `abp_summaries` | the summary table, with `host`, `workspace`, `archived` and `last_activity_at` as columns to filter and order by |
| `abp_meta` | the schema version |

- **Migrations.** The constructor creates the tables or migrates them to `SCHEMA_VERSION` in one transaction (`migrate`). A database written by a newer version is refused, never written to. All names start with `abp_`, so other tables can live in the same database.
- **Connection settings.** By default the constructor sets write-ahead logging, `synchronous = NORMAL` (every append survives the process; a crash of the machine itself may lose the last ones) and a 5 s busy timeout. `new SqliteStore(db, { pragmas: false })` keeps the connection's own settings (a read-only connection, for example).
- **Ordering.** Appends are checked against where each stream ends. The store reads that once per session, then keeps it as it writes: one store (one process) writes a database at a time. A write that fails makes the store read it again.
- **Batches.** `writeBatch(session, writes)` carries out a session's writes in one transaction, all of them or none. The bridge's driver hands it the writes one engine step produced, so a long history is written in few commits: decoding a session of 20 000 turns takes about 3 s instead of 12 (see [tools/bench](../../../bench/)).
- **Summaries** page newest `last_activity_at` first. The page token holds the time and id of the last summary on the page, so a summary that moves while a client pages does not shift the pages; a token that is a bare session id is looked up.
- **For whoever runs it**: `sessions()` names the sessions with anything stored besides a summary, and `deleteSession(session)` deletes everything about one (then tell the bridge with `forgetSession`). After a restart the dev tool opens its sessions again from what it kept, or from the summary table, which has each session's id and agent.

## Tests

The store's tests are with the dev tool's ([Tests](../../README.md#tests)): the store suite on a database file, what is particular to SQLite (`sqlite.test.ts`), every capability case of echo and the aggregator's cases on it (`sqlite-cases.test.ts`), all on `bun:sqlite`, and the same on `node:sqlite` (`bun run test:node-sqlite`).
