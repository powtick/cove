// Measures importing a large synthetic history (bridge.import@1), listing it
// and opening sessions from it. Not part of the gate (a small run is, in
// tools/bench/test/import.test.ts):
//
//   bun tools/bench/import.ts [--sessions 1000] [--lines 20000] [--store sqlite|memory] [--open 1] [--file <path>] [--no-batch]
//
// --no-batch hides the SQLite store's writeBatch, so the driver writes one
// statement at a time (what a store without it gets).
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MemoryStore } from "@agent-bridge/conformance";
import { SqliteStore } from "../dev/src/store/index.js";

import { runImportBench } from "./src/import.js";

const args = process.argv.slice(2);
const option = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1]! : fallback;
};
const sessions = Number(option("sessions", "1000"));
const lines = Number(option("lines", "20000"));
const open = Number(option("open", "1"));
const kind = option("store", "sqlite");
const dir = mkdtempSync(join(tmpdir(), "abp-bench-"));
const file = option("file", join(dir, "bench.sqlite"));
const batch = !args.includes("--no-batch");
/** The store, or one whose `writeBatch` is hidden (`--no-batch`); methods bound once, so the shim costs no allocation per call. */
const sqlite = () => {
  const store = new SqliteStore(new Database(file, { create: true }));
  if (batch) return store;
  const bound = new Map<PropertyKey, unknown>();
  return new Proxy(store, {
    get: (target, key) => {
      if (key === "writeBatch") return undefined;
      if (!bound.has(key)) {
        const value: unknown = Reflect.get(target, key);
        bound.set(key, typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value);
      }
      return bound.get(key);
    },
  });
};

let peak = 0;
const sample = () => {
  peak = Math.max(peak, process.memoryUsage().rss);
  return peak;
};
const sampler = setInterval(sample, 20);
Bun.gc(true);
const baseline = process.memoryUsage().rss;
try {
  console.log(
    `${sessions} sessions × ${lines} lines (${((sessions * (lines + 1) * 192) / 1e9).toFixed(2)} GB of history), store: ${kind}${kind === "sqlite" ? ` (${file}${batch ? "" : ", one write at a time"})` : ""}`,
  );
  const result = await runImportBench({
    sessions,
    lines,
    open,
    store: () => (kind === "memory" ? new MemoryStore() : sqlite()),
    memory: sample,
    heap: () => {
      Bun.gc(true);
      return process.memoryUsage().heapUsed;
    },
    log: (line) => console.log(`  ${line}`),
  });
  const mb = (n: number) => `${Math.round(n / 1e6)} MB`;
  console.log(
    `  memory (peak resident so far): baseline ${mb(baseline)}, after import ${mb(result.memory!.afterImport)}, after decoding ${mb(result.memory!.afterDecode)}, after paging ${mb(result.memory!.afterOpen)}`,
  );
  console.log(
    `  heap after a full collection: after import ${mb(result.heap!.afterImport)}, after decoding ${mb(result.heap!.afterDecode)}, after paging ${mb(result.heap!.afterOpen)} (the client holds every paged turn)`,
  );
  console.log(JSON.stringify({ sessions, lines, store: kind, ...result, memory: { baseline, peak: sample(), ...result.memory } }));
} finally {
  clearInterval(sampler);
  rmSync(dir, { recursive: true, force: true });
}
