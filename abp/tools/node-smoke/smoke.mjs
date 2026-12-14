// Runs the built packages on Node, to show they need nothing from Bun.
//
//   bun run build && node tools/node-smoke/smoke.mjs
//
// Every package and adapter is imported from its `dist/` the way a Node
// consumer would (workspace dependencies resolve through the packages'
// `exports`). Then every capability case runs on the echo agent (through
// `Bridge`, a `MemoryStore` and `ClientEngine`s: snapshots and history pages,
// replays and epochs, idempotent inputs, the session list, the queue,
// first-answer-wins, the terminal plane, lifecycle, adopting and importing,
// the transient status, the plain shell, restart recovery, clients racing),
// the aggregator's cases run with several echo bridges behind it (its
// mirrors in a `MemoryStore`), the pieces both engines share run on their own
// (the client front's errors, the output pump's rules for frames that wait
// for stores, a catch-up that falls back to a snapshot), and the
// language-neutral client cases and the echo fixtures are replayed.
//
// Plain JavaScript on purpose: no TypeScript loader, no Bun.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

assert.equal(typeof globalThis.Bun, "undefined", "run this with node, not bun");
const major = Number(process.versions.node.split(".")[0]);
assert.ok(major >= 24, `Node 24 or later is required, this is ${process.versions.node}`);

// ------------------------------------------------------------------ imports
const modules = {};
for (const group of ["packages", "adapters"]) {
  for (const name of readdirSync(join(ROOT, group)).sort()) {
    const entry = join(ROOT, group, name, "dist", "index.js");
    if (!existsSync(join(ROOT, group, name, "package.json"))) continue;
    assert.ok(existsSync(entry), `${group}/${name} is not built; run \`bun run build\` first`);
    modules[`${group}/${name}`] = await import(pathToFileURL(entry).href);
  }
}
const imported = Object.keys(modules);
const { capabilityCases, echoScript, hostedStoreCases, hostedStores, hubCases, runClientCase, runFixtures, storeSuite } = modules["packages/conformance"];
const echo = modules["adapters/echo"].default;

// ------------------------------------------------- capability cases on echo
const ran = [];
for (const c of capabilityCases(echoScript)) {
  if (c.skip !== undefined) continue;
  try {
    await c.run();
  } catch (error) {
    assert.fail(`${c.card}: ${c.title}: ${error instanceof Error ? error.message : String(error)}`);
  }
  ran.push(c.card);
}
for (const card of [
  "protocol",
  "bridge.sessions@1",
  "bridge.lifecycle@1",
  "bridge.import@1",
  "session.adopt@1",
  "session.prompt@1",
  "session.queue@1",
  "session.status@1",
  "session.todos@1",
  "input.mentions@1",
  "interaction.permission@1",
  "history.fold@1",
  "session.rewind@1",
]) {
  assert.ok(ran.includes(card), `no case ran for ${card}`);
}

// ------------------------------------------------ the aggregator, with several echo bridges
let hubRuns = 0;
for (const c of hubCases()) {
  try {
    await c.run();
  } catch (error) {
    assert.fail(`aggregator: ${c.title}: ${error instanceof Error ? error.message : String(error)}`);
  }
  hubRuns++;
}
assert.ok(hubRuns >= 15, `the aggregator's cases ran (${hubRuns})`);

// ------------------------------------------------ a bridge whose store is kept at the aggregator
let hostedRuns = 0;
const hosted = hostedStores();
const hostedRun = async (what, run) => {
  try {
    await run();
  } catch (error) {
    assert.fail(`hosted: ${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
  hostedRuns++;
};
for (const c of storeSuite(async () => {
  const store = hosted.fresh();
  await store.ready;
  return store;
}))
  await hostedRun(`store suite: ${c.name}`, c.run);
for (const c of hostedStoreCases()) await hostedRun(c.title, c.run);
for (const c of capabilityCases(echoScript, { stores: hostedStores() })) if (c.skip === undefined && c.reopens) await hostedRun(`${c.card}: ${c.title}`, c.run);
assert.ok(hostedRuns >= 30, `the hosted store's suite and cases ran (${hostedRuns})`);

// ------------------------------------------------ what the bridge and the aggregator share
{
  const { BridgeEngine, CatchUp, OutputPump } = modules["packages/bridge"];
  const { AggregatorEngine } = modules["packages/aggregator"];
  const { encodeFrame, FrameDecoder, FrameKind } = modules["packages/wire"];
  const { utf8Decode, utf8Encode } = modules["packages/protocol"];
  // The client front: the same errors, byte for byte, from both engines.
  const bridge = new BridgeEngine({ server: { name: "t" }, hook_token: "t", home: "/path/to/user", adapters: [] });
  const aggregator = new AggregatorEngine({ server: { name: "t" } });
  const sent = (outputs) => outputs.flatMap((o) => (o.type === "client_send" ? new FrameDecoder().push(o.bytes).frames.map((f) => utf8Decode(f.payload)) : []));
  const frame = (text) => encodeFrame(FrameKind.Rpc, 0, utf8Encode(text));
  bridge.handle({ type: "client_connected", conn: "c1", now_ms: 0 });
  aggregator.handle({ type: "client_connected", conn: "c1", nowMs: 0 });
  for (const [text, expected] of [
    ['[{"jsonrpc":"2.0","id":1,"method":"ping"}]', '{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"batches are not supported","data":{"name":"batch_not_supported"}}}'],
    ['{"jsonrpc":"2.0","id":2,"method":"nope"}', '{"jsonrpc":"2.0","id":2,"error":{"code":-32601,"message":"unknown method nope","data":{"name":"method_not_found"}}}'],
    ['{"jsonrpc":"2.0","id":3,"method":"sessions/list"}', '{"jsonrpc":"2.0","id":3,"error":{"code":-32001,"message":"initialize first","data":{"name":"not_initialized"}}}'],
    ["{not json", undefined],
  ]) {
    const fromBridge = sent(bridge.handle({ type: "client_bytes", conn: "c1", bytes: frame(text), now_ms: 0 }));
    assert.deepEqual(sent(aggregator.handle({ type: "client_bytes", conn: "c1", bytes: frame(text), nowMs: 0 })), fromBridge, `the client front answers ${text} alike`);
    if (expected !== undefined) assert.deepEqual(fromBridge, [expected]);
  }

  // The output pump: a frame queued behind a store that fails is dropped, the engine hears of it, and a queue that sent drains.
  const done = [];
  const heard = [];
  let fail;
  const pump = new OutputPump({
    route: (o) => o.route,
    perform: (o) => {
      done.push(o.name);
      if (o.name === "w1") return new Promise((_, reject) => (fail = () => reject(new Error("disk full"))));
    },
    failed: () => undefined,
    storeFailed: (session, writes, reason) => heard.push(`store_failed ${session} ${writes.map((w) => w.name)} ${reason}`),
    drained: (conn) => heard.push(`drained ${conn}`),
  });
  const stepped = pump.submit([
    { name: "w1", route: { kind: "store", session: "s1", write: true } },
    { name: "after w1", route: { kind: "client", conn: "c1", lane: "conn:c1", after: "s1", frame: true } },
    { name: "hello", route: { kind: "client", conn: "c2", lane: "conn:c2", frame: true } },
  ]);
  await new Promise((r) => setTimeout(r, 0));
  fail();
  await stepped;
  assert.deepEqual(done, ["w1", "hello"], "the output pump drops a frame whose store failed");
  assert.deepEqual(heard, ["drained c2", "store_failed s1 w1 disk full"]);

  // A catch-up whose replay the store cannot serve answers with a snapshot instead.
  const log = [];
  const tl = { epoch: 1, seq: 9, recent: [], turns: { size: 0 }, known: () => undefined };
  const io = {
    tl,
    olderTurns: true,
    filtered: false,
    plan: (reset) => ({ cursor: { epoch: 1, seq: 9 }, tail: 20, reset }),
    readTurns: () => "r2",
    readEvents: (from, to) => {
      log.push(`read ${from}..${to}`);
      return "r1";
    },
    snapshot: (_page, plan, emptyBefore) => log.push(`snapshot ${plan.reset} ${emptyBefore}`),
    replay: () => log.push("replay"),
    event: () => log.push("event"),
    synced: () => log.push("synced"),
  };
  const catchUp = new CatchUp();
  catchUp.replay(io, { epoch: 1, seq: 3 });
  catchUp.eventsRead(io, "r1", []);
  assert.deepEqual(log, ["read 4..9", "snapshot cursor_expired 10"], "a catch-up falls back to a snapshot");
}

// ----------------------------------------------- client cases and fixtures
const casesDir = join(ROOT, "spec", "client-cases");
const cases = readdirSync(casesDir)
  .filter((f) => f.endsWith(".json"))
  .sort();
for (const file of cases) {
  assert.deepEqual(runClientCase(JSON.parse(readFileSync(join(casesDir, file), "utf8"))), [], `client case ${file}`);
}

const fixtureFs = {
  list(dir) {
    try {
      return readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() }));
    } catch {
      return undefined;
    }
  },
  read(path) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  },
};
const reports = runFixtures(fixtureFs, join(ROOT, "fixtures"), [echo]);
const echoReports = reports.filter((r) => r.id.agent === "echo");
assert.ok(echoReports.length > 0, "no echo fixtures found");
for (const report of echoReports) {
  for (const outcome of [report.decoder, report.bridge]) {
    assert.notEqual(outcome.kind, "fail", `${report.id.agent}/${report.id.version}/${report.id.scenario}: ${JSON.stringify(outcome)}`);
  }
}

console.log(
  `node ${process.versions.node}: imported ${imported.length} packages (${imported.join(", ")}); ` +
    `${ran.length} capability cases on echo, ${hubRuns} aggregator cases with several echo bridges, ${hostedRuns} store suite, hosted store and restart cases with the store kept at an aggregator, the client front, output pump and catch-up both engines share, ${cases.length} client cases and ${echoReports.length} echo fixtures passed`,
);
