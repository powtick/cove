# Packages

The SDK. Every package is pure computation: no processes, PTYs, sockets, file access, timers or clocks. Products supply the I/O through the interfaces in `@agent-bridge/bridge`, their own `Store` among them (checked with the store suite of `@agent-bridge/conformance`; the dev tool's [SQLite store](../tools/dev/src/store/) is one); `@agent-bridge/conformance` reads fixtures through an interface the caller supplies.

| Package | Responsibility |
| --- | --- |
| [`@agent-bridge/protocol`](protocol/) | Wire types as zod schemas with runtime validation, the method table and categories, capability keys, error codes, the reducer, JSON Schema export, byte helpers |
| [`@agent-bridge/wire`](wire/) | The 8-byte frame codec and JSON-RPC 2.0 messages |
| [`@agent-bridge/term`](term/) | OSC 7501, key encoding (legacy and the Kitty keyboard protocol) and paste, terminal mode tracking, screen snapshots, the VT parser interface |
| [`@agent-bridge/raw`](raw/) | `raw.jsonl` and asciicast v2: export, exchange and fixture formats; the terminal log entry |
| [`@agent-bridge/adapter`](adapter/) | The adapter contract: `defineAgent`, manifests and the version policy, requirements and `resolveProfile`, hook, record file and screen sources, decoder and step machine helpers |
| [`@agent-bridge/client`](client/) | `ClientEngine`, the client sync engine (restore a cached replay base with `restoreSession`, check readiness with `isSessionSynced`, standard commands, generic extension `request`, `hosts/changed` and `_<ns>/…` notifications) |
| [`@agent-bridge/bridge`](bridge/) | `BridgeEngine` (the bridge as a pure state machine, with the terminal mux), `Bridge` (its driver), and `ShippedStore` (a store kept at the aggregator, from an outbox) |
| [`@agent-bridge/aggregator`](aggregator/) | `AggregatorEngine` (several bridges shown to clients as one, `bridge.hosts@1`, with mirrors, and the stores of hosted bridges, `bridge.hosted_store@1`) and `Aggregator` (its driver) |
| [`@agent-bridge/conformance`](conformance/) | Capability suites, fixtures, decoder golden tests, bridge replay, the store suite and `MemoryStore`, hosted stores in memory (`hostedStores`, `MemoryOutbox`), client cases |

For interaction receipts, `@agent-bridge/protocol` exports `RESOLUTION_OUTCOMES`, `RESOLUTION_ROUTES` and `RESOLUTION_CANCEL_REASONS`. These lists describe the values this version knows. The corresponding wire fields accept other strings.

For a targeted background stop, `@agent-bridge/adapter` provides [`stopInTaskMenu`](adapter/src/task-menu.ts). It remembers the empty prompt before typing and clears its own unfinished command before submission. If lookup fails or times out after submission, it sends Escape once unless the original empty prompt has returned. This also covers menus that keep the input box visible. It waits for a changed screen with an empty prompt. Cancellation, local typing and other dialogs prevent further keystrokes.

Dependencies point one way only:

```text
protocol ← term, wire, raw ← adapter ← client, bridge, adapters/* ← conformance
                          protocol, wire, bridge ← aggregator ← conformance
```

`client` does not depend on `adapter`; `bridge` imports no concrete adapter; adapters depend only on `protocol`, `term` and `adapter`. `aggregator` depends on `protocol`, `wire` and `bridge` (the `Store` interface, the timeline and page shaping its mirrors share with the bridge) and on no adapter; `conformance` tests it with several echo bridges. Each package declares its workspace dependencies in `package.json` and as project references in `tsconfig.build.json`; the build fails on an import that is not referenced.

Each package builds to plain ESM with `.d.ts` in `dist/` and runs on Node, Bun and in browsers. All packages are private until the first release.
