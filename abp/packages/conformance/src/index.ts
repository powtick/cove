/**
 * Conformance tooling for the Agent Bridge Protocol.
 *
 * - Fixtures: load `fixtures/<agent>/<version>/<scenario>/` through a
 *   caller-supplied {@link FixtureFs} (this package performs no I/O).
 * - Decoder golden test: `raw.jsonl` → decoder → `expected.items.jsonl`.
 * - Bridge replay: `bridge.jsonl` → `BridgeEngine` → `raw.jsonl`,
 *   `expected.state.json`, `term.cast`.
 * - Store suite: checks a product's `Store` keeps the storage rules;
 *   {@link MemoryStore} is a reference store.
 * - Client cases: language-neutral cases for client engines.
 * - A scripted {@link World} (bridge, store, files, clients in memory) and
 *   the capability suites that run on it, per adapter.
 */

export * from "./capabilities/index.js";
export * from "./client-cases.js";
export * from "./compare.js";
export * from "./fixture.js";
export * from "./golden.js";
export * from "./hosted.js";
export * from "./hub.js";
export * from "./memory-store.js";
export * from "./protocol-checks.js";
export * from "./store-suite.js";
export * from "./world.js";
