// The dev tool's SQLite store on Node's own `node:sqlite`, to show it needs
// nothing from Bun (the tests next to this script run it on `bun:sqlite`):
//
//   bun run build && bun run test:node-sqlite
//
// The packages are imported from their `dist/` the way a Node consumer
// would; the store from its TypeScript sources, which Node runs with the
// types stripped. Then the store suite runs on it, every capability case on
// echo with the bridge keeping its sessions in it, the restart cases on a
// database file that is closed and opened again, the aggregator's cases
// with its mirrors in it, and with the stores it hosts in it (the store
// suite through the store link, and the hosted store's cases).
//
// Plain JavaScript on purpose: no TypeScript loader, no Bun.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

assert.equal(typeof globalThis.Bun, "undefined", "run this with node, not bun");
assert.ok(process.features.typescript, `Node 24 or later, which runs TypeScript with the types stripped, is required; this is ${process.versions.node}`);

// The store's modules import each other as `./driver.js`, the way TypeScript
// writes it; next to them is `./driver.ts`.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (error?.code !== "ERR_MODULE_NOT_FOUND" || !specifier.startsWith(".") || !specifier.endsWith(".js")) throw error;
      return next(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});

let conformance;
try {
  conformance = await import("@agent-bridge/conformance");
} catch (error) {
  assert.fail(`the packages are not built; run \`bun run build\` first (${error instanceof Error ? error.message : String(error)})`);
}
const { capabilityCases, echoScript, hostedStoreCases, hostedStores, hubCases, storeSuite } = conformance;
const { SqliteStore } = await import("../src/store/index.ts");

const check = async (what, c) => {
  try {
    await c.run();
  } catch (error) {
    assert.fail(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
};

// ------------------------------------------------------------ the store suite
let suite = 0;
for (const c of storeSuite(() => new SqliteStore(new DatabaseSync(":memory:")))) {
  await check(`store suite: ${c.name}`, c);
  suite++;
}

// ------------------------------- the bridge and the aggregator keeping sessions in it
const inMemory = { fresh: () => new SqliteStore(new DatabaseSync(":memory:")), reopen: (store) => new SqliteStore(store.db) };
const dir = mkdtempSync(join(tmpdir(), "abp-dev-node-sqlite-"));
let files = 0;
const onDisk = {
  fresh: () => new SqliteStore(new DatabaseSync(join(dir, `db-${++files}.sqlite`))),
  // The product restarted: the connection is gone, the file is opened again.
  reopen: (store) => {
    const path = store.db.location();
    store.db.close();
    return new SqliteStore(new DatabaseSync(path));
  },
};
let cases = 0;
let restarts = 0;
let hub = 0;
let hosted = 0;
try {
  for (const c of capabilityCases(echoScript, { stores: inMemory })) {
    if (c.skip !== undefined) continue;
    await check(`${c.card}: ${c.title}`, c);
    cases++;
  }
  for (const c of capabilityCases(echoScript, { stores: onDisk })) {
    if (c.skip !== undefined || !c.reopens) continue;
    await check(`on a database file: ${c.card}: ${c.title}`, c);
    restarts++;
  }
  for (const c of hubCases({ store: () => new SqliteStore(new DatabaseSync(":memory:")) })) {
    await check(`aggregator: ${c.title}`, c);
    hub++;
  }
  // A product's store that an aggregator keeps hosted bridges' data in.
  const hostedSqlite = hostedStores({ hubStore: () => new SqliteStore(new DatabaseSync(":memory:")) });
  for (const c of storeSuite(async () => {
    const store = hostedSqlite.fresh();
    await store.ready;
    return store;
  })) {
    await check(`hosted store suite: ${c.name}`, c);
    hosted++;
  }
  for (const c of hostedStoreCases({ store: () => new SqliteStore(new DatabaseSync(":memory:")) })) {
    await check(`hosted: ${c.title}`, c);
    hosted++;
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
assert.equal(cases, capabilityCases(echoScript).filter((c) => c.skip === undefined).length, "every capability case that runs on a MemoryStore ran on node:sqlite");
assert.ok(restarts >= 8, `the restart cases ran on a database file (${restarts})`);
assert.ok(hub >= 15, `the aggregator's cases ran (${hub})`);
assert.ok(hosted >= 25, `the hosted store's suite and cases ran (${hosted})`);

console.log(
  `node ${process.versions.node}: on node:sqlite the dev tool's store passed the store suite (${suite} cases), ` +
    `${cases} capability cases on echo, ${restarts} restart cases on a database file, ${hub} aggregator cases with its mirrors there ` +
    `and ${hosted} store suite and hosted store cases with the aggregator keeping hosted bridges' stores in it`,
);
