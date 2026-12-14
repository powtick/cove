// A Postgres for the storage tests. By default PGlite (Postgres 18 as WebAssembly) behind a unix socket,
// so `Bun.sql` speaks the same wire protocol as production; with an explicit test URL, the same tests run
// against a real server, each on a database of its own (docs/architecture/development.md “Local development and database testing strategy”).

import { afterAll, beforeAll } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { pg_trgm as pgTrgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

import { loadSchemaFiles } from "../../src/hub/db/migrations/load.js";
import { ensureSchema } from "../../src/hub/db/schema.js";
import { openDatabase, type SqlDatabase } from "../../src/platform/db.js";
import { fakeClock } from "../support/clock.js";

export interface TestDatabase extends AsyncDisposable {
  readonly db: SqlDatabase;
  close(): Promise<void>;
}

export interface DatabaseOptions {
  readonly localOnly?: boolean;
}

export interface TestDatabaseTemplate {
  open(): Promise<TestDatabase>;
  close(): Promise<void>;
}

/** A filtered-out suite never acquires a server database. Each registered suite releases its own template. */
export function useDatabaseTemplate(prepare: () => Promise<TestDatabaseTemplate>): () => Promise<TestDatabase> {
  let template: TestDatabaseTemplate;
  beforeAll(async () => {
    template = await prepare();
  });
  afterAll(() => template?.close());
  return () => template.open();
}

// initdb builds the system catalogs once, during module loading rather than in a test hook.
// Only the input snapshot is shared. Every fixture gets its own writable engine and socket.
let localTemplates: ReturnType<typeof pgliteTemplates> | undefined;
function templates() {
  localTemplates ??= pgliteTemplates();
  return localTemplates;
}
if (!usesPostgres()) await templates();

/** An empty database, with nothing left behind after `close()`. */
export async function openTestDatabase(options: DatabaseOptions = {}): Promise<TestDatabase> {
  const url = testDatabaseUrl(options);
  return url === undefined ? openPglite((await templates()).emptyTemplate) : openServer(url);
}

/** An empty database with this build's schema made. `localOnly` ignores the test URL and uses a Unix socket. */
export async function openSchemaDatabase(options: DatabaseOptions = {}): Promise<TestDatabase> {
  const url = testDatabaseUrl(options);
  if (url === undefined) return openPglite((await templates()).schemaTemplate);

  await using cleanup = new AsyncDisposableStack();
  const test = cleanup.use(await openServer(url));
  await applySchema(test.db);
  cleanup.move();
  return test;
}

/** Prepare common fixture rows once. Each open gets its own writable copy, including overlapping cases. */
export async function createSchemaTemplate(seed?: (db: SqlDatabase) => Promise<void>, options: DatabaseOptions = {}): Promise<TestDatabaseTemplate> {
  const url = testDatabaseUrl(options);
  await using cleanup = new AsyncDisposableStack();
  if (url === undefined) {
    let { schemaTemplate: snapshot } = await templates();
    if (seed) {
      const pg = await createPglite(cleanup, snapshot);
      await seed(await connectPglite(pg, cleanup));
      snapshot = await snapshotPglite(pg);
    }
    return { open: () => openPglite(snapshot), close: () => Promise.resolve() };
  }

  const template = await createServerDatabase(url, "template0", cleanup);
  // PostgreSQL requires every connection to the source to be closed before it can be copied.
  const db = openDatabase({ url: template.url, max: 1 });
  try {
    await applySchema(db);
    await seed?.(db);
  } finally {
    await db.close();
  }
  const resources = cleanup.move();
  return { open: () => openServer(url, template.name), close: () => resources.disposeAsync() };
}

export function usesPostgres(): boolean {
  return testDatabaseUrl() !== undefined;
}

export function testDatabaseUrl({ localOnly }: DatabaseOptions = {}, env: Readonly<Record<string, string | undefined>> = Bun.env): string | undefined {
  return localOnly ? undefined : env.COVE_TEST_DATABASE_URL?.trim() || undefined;
}

async function applySchema(db: SqlDatabase): Promise<void> {
  const result = await ensureSchema(db, { files: loadSchemaFiles(), clock: fakeClock() });
  if (!result.ok) throw new Error(`the test database's schema could not be made: ${result.refusal.error} ${result.refusal.message}`);
}

async function createPglite(cleanup: AsyncDisposableStack, loadDataDir?: Blob): Promise<PGlite> {
  const pglite = await PGlite.create({ extensions: { pg_trgm: pgTrgm }, ...(loadDataDir === undefined ? {} : { loadDataDir }), relaxedDurability: true });
  cleanup.defer(() => pglite.close());
  return pglite;
}

async function pgliteTemplates() {
  await using cleanup = new AsyncDisposableStack();
  const pglite = await createPglite(cleanup);
  const emptyTemplate = await snapshotPglite(pglite);
  await applySchema(await connectPglite(pglite, cleanup));
  return { emptyTemplate, schemaTemplate: await snapshotPglite(pglite) };
}

async function snapshotPglite(pglite: PGlite): Promise<Blob> {
  await pglite.exec("checkpoint");
  return await pglite.dumpDataDir("none");
}

async function openPglite(template: Blob): Promise<TestDatabase> {
  await using cleanup = new AsyncDisposableStack();
  const pglite = await createPglite(cleanup, template);
  const db = await connectPglite(pglite, cleanup);
  return lease(db, cleanup.move());
}

async function connectPglite(pglite: PGlite, cleanup: AsyncDisposableStack): Promise<SqlDatabase> {
  const dir = await mkdtemp(join(tmpdir(), "cove-db-test-"));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, ".s.PGSQL.5432");
  const server = new PGLiteSocketServer({ db: pglite, path });
  await server.start();
  cleanup.defer(() => server.stop());
  const db = openDatabase({ path, max: 1 });
  cleanup.defer(() => db.close());
  // Listening only proves the socket is bound. Finish the SQL handshake before handing it to the test.
  await db.query("select 1");
  return db;
}

async function createServerDatabase(url: string, template: string, cleanup: AsyncDisposableStack) {
  const target = new URL(url);
  const name = `cove_test_${randomUUID().replaceAll("-", "")}`;
  target.pathname = `/${name}`;
  await onServer(url, (admin) => admin.query(`create database ${name} template ${template}`));
  cleanup.defer(() => onServer(url, (admin) => admin.query(`drop database ${name} with (force)`)));
  return { name, url: target.toString() };
}

async function openServer(url: string, template = "template0"): Promise<TestDatabase> {
  await using cleanup = new AsyncDisposableStack();
  const target = await createServerDatabase(url, template, cleanup);
  const db = openDatabase({ url: target.url, max: 4 });
  cleanup.defer(() => db.close());
  return lease(db, cleanup.move());
}

function lease(db: SqlDatabase, cleanup: AsyncDisposableStack): TestDatabase {
  let closing: Promise<void> | undefined;
  const close = () => (closing ??= cleanup.disposeAsync());
  return { db, close, [Symbol.asyncDispose]: close };
}

async function onServer(url: string, run: (admin: SqlDatabase) => Promise<unknown>): Promise<void> {
  const admin = openDatabase({ url, max: 1 });
  try {
    await run(admin);
  } finally {
    await admin.close();
  }
}
