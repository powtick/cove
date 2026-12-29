# Tools

Developer tooling that is not part of the SDK. Tools may read and write files and use Bun, unlike the packages.

| Directory | Purpose |
| --- | --- |
| [`codegen/`](codegen/) | `bun run schema`: generate `schema/` from the zod schemas; `bun run codegen`: generate the Swift types and their test samples from `schema/` (`--check` only compares, for CI) |
| [`fixtures/`](fixtures/) | Generators for the synthetic test data: `bun tools/fixtures/echo.ts` writes the echo fixtures in `fixtures/echo/1.0.0/`, `bun tools/fixtures/client-cases.ts` writes the client cases in `spec/client-cases/` |
| [`package-check/`](package-check/rules.ts) | `bun run check:packages`: package code uses no Node or Bun module, does no I/O and reads no clock or randomness, and each package imports only what the layering allows, declared in `package.json` and `tsconfig.build.json` (AGENTS.md) |
| [`node-smoke/`](node-smoke/smoke.mjs) | `bun run smoke:node` (after `bun run build`): import every built package on Node (24 or newer), run the capability cases on echo, the aggregator's cases, the client cases and the echo fixtures, all on `MemoryStore` |
| [`dev/`](dev/) | `bun run dev <agent>`: run an agent in your terminal with the bridge behind it, its own [SQLite store](dev/src/store/) and a client WebSocket; `bun run dev aggregate <address>...`: several of them behind one aggregator. `bun run test:node-sqlite` (after `bun run build`) runs the store on `node:sqlite` |
| [`bench/`](bench/) | `bun tools/bench/import.ts`: measure importing a large synthetic history (`bridge.import@1`), listing it and opening sessions from it; a small run is in the gate |

## Import benchmark

`bun tools/bench/import.ts [--sessions 1000] [--lines 20000] [--store sqlite|memory] [--open 1] [--no-batch]` makes a history of echo session files (one finished turn per line, every line 192 bytes, generated as it is read: no disk, little memory), imports it through a `Bridge` with the store chosen (`sqlite`: the dev tool's store on a database file in a temporary directory), lists it page by page, has the bridge open `--open` sessions (read, decode and store the file, with a connection subscribed that takes nothing), subscribes to them and pages back to their first turn, then opens one more session with its client subscribed, which gets every event of the decoding live. It prints the time of each step, the file reads, the peak resident memory and the heap after a full collection. `--no-batch` hides the SQLite store's `writeBatch`. `tools/bench/test/import.test.ts` runs it small in the gate and checks what it measures, not how fast.

Measured on one machine (1000 sessions × 20 000 lines, 3.84 GB of history):

| | before this step | now, SQLite |
| --- | --- | --- |
| `sessions/import` | 55 s, 59 000 reads, 3.8 GB read | 3.3 s, 2000 reads, 131 MB |
| `sessions/list`, 20 pages of 50 | 65 ms | 46 ms |
| Opening a session of 20 000 turns | 4.1 s (memory store) | 3.2 s (12.2 s one write at a time) |
| 399 history pages back to the first turn | 43 s | 2.3 s |
| Opening a session of 20 000 turns with the client subscribed (every event live) | 57 s, 53.5 s of it in the client engine | 5.0 s, 1.8 s in the client engine |
| Peak resident memory after the import | 833 MB | about 420 MB |

The Swift client has the same measurement of a client, `TimelineCostTests` in `swift/AgentBridgeKit` (see [`swift/README.md`](../swift/README.md)): with `ABP_SWIFT_BENCH=20000` and a release build, applying the events of 20 000 turns takes 0.15 s (before the draft, 5000 turns took 31 s and 20 000 did not finish in 26 minutes); through the engine, decoding included, they take 2.4 s (100 s before the package had its own JSON parser, D86), and 399 history pages 11 s (52 s), most of it merging each page in front of the whole timeline.

## Fixture and client case generators

The [closed input case](../spec/client-cases/closed-inputs.json) covers a failed steer, a retryable prompt, cancellation and duplicate events.

The [background delivery case](../spec/client-cases/background-deliveries.json) exercises a schedule wake followed by a monitor event in the same turn. Both client engines read the task and child indexes with no prior turns loaded.

Both generators write files into the repository and are run by hand after a change that alters their output; commit what they write.

- `fixtures/upgrade.test.ts` exercises the upgrade decisions with the smoke recording and the scenario each check needs. The candidate write test includes the recordings for the declared background cases, including every individual stop kind. The repository fixture suite replays every recording. The upgrade check replays decoder excerpts against their expected items and compares the recorder scenarios across versions. The offline capability comparison adds only the candidate release to a temporary copy of the tested list. Other versions keep their normal write policy.
- `bun tools/fixtures/expected.ts <agent> [scenario…]` updates expected items and state. Add `--raw` to regenerate the selected scenarios' `raw.jsonl` journals from their recorded `bridge.jsonl` inputs. Review the diff against the recording.
  When the Claude Code decoder version changes, run `bun tools/fixtures/expected.ts claude-code` and then `bun tools/fixtures/expected.ts claude-code --raw fork`. The `fork_history` records in `fork/raw.jsonl` embed the parent items' `decoder_version`. The first command leaves that journal untouched.
- [`fixtures/echo.ts`](fixtures/echo.ts) drives a bridge with the echo adapter through scripted scenarios (`terminal-turn`, `rewind`) on the conformance `World`. Per scenario it writes `meta.json`, the bridge's inputs as `bridge.jsonl`, the exported `raw.jsonl` and `term.cast`, the decoder's items as `expected.items.jsonl`, the timeline at the end as `expected.state.json`, and the writes to the agent as `expected.writes.jsonl`. Echo is a fake agent, so these are synthetic; a real agent's expected files are written from its recordings.
- [`fixtures/client-cases.ts`](fixtures/client-cases.ts) holds each client case as steps, runs it once through the TypeScript `ClientEngine` to fill in the expected outputs and final snapshots, checks what the case is about, and writes `spec/client-cases/<case>.json`. Other client engines must produce the same outputs.

After checking a changed native gesture, `bun tools/fixtures/expected.ts <agent> --writes <scenario…>` regenerates the selected expected terminal writes from bridge replay. Inspect the diff against the recording.
