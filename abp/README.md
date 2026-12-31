<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/abp-mark-dark.svg">
    <img src="assets/brand/abp-mark.svg" alt="Agent Bridge Protocol" width="96" height="96">
  </picture>
</p>

# Agent Bridge Protocol (ABP)

ABP lets any number of clients show and drive one coding-agent session, whichever agent runs it, while the agent keeps its native session.

Start an agent in your own terminal the way you always do. A desktop app, a phone and a teammate's browser can follow the same session at the same time, see the conversation the terminal shows, answer its permission prompts and send it input. The agent's own session, history and resume keep working.

**Status: draft.** The protocol version is `draft` until the first dated release; anything may change until then. See [Status](#status).

## Why

Coding agents differ in where they keep their session, how they run and how they ask for permission. A tool that wants to show or drive them from more than one place has three options today, and each gives something up:

| Approach | What you lose |
| --- | --- |
| Drive the agent through its SDK instead of its terminal UI | The session is no longer the one the user sees; the agent's own resume may not see it either |
| Scrape the terminal | The structured data the agent already writes; every feature depends on screen layouts |
| Read the agent's session files | Any way to drive the agent; live state such as open dialogs |

And every client ends up with `if agent == ...` branches.

ABP keeps the native session and combines all three: the agent's own records are kept verbatim, a common model is derived from them, and clients act only on the capabilities a session declares. What differs between agents lives in one place, the adapter.

## How it works

**ABP does the logic; the product does the I/O.** The product is the software that embeds ABP (examples call it Atrium). It owns PTYs, processes, storage, sockets and its own features. ABP owns everything else: the wire protocol, the common model, keeping clients consistent, and one adapter per agent.

```text
                 agent (native session, native records)
       terminal bytes │   hooks │  record files │  screen
                      ▼         ▼               ▼
  ┌──────────────────────────── product ─────────────────────────────┐
  │  I/O only: PTY · hook endpoint · file reads · storage ·          │
  │            sockets · processes · its own features                 │
  │        │ inputs                                    ▲ outputs       │
  │        ▼                                           │               │
  │  ┌──────────────────────── ABP ──────────────────────────────┐    │
  │  │  Bridge (driver) ── BridgeEngine (pure state machine)      │    │
  │  │  terminal plane ─► raw record plane ─► decoder ─► semantic │    │
  │  │  adapters: one defineAgent() per agent                     │    │
  │  └────────────────────────────────────────────────────────────┘    │
  └──────────────────────────────┬────────────────────────────────────┘
                                 │ JSON-RPC 2.0 + terminal frames
                 ┌───────────────┼───────────────┐
              client A        client B        client C
```

`BridgeEngine` is a pure state machine: each call takes one input (terminal bytes, a hook request, a file read, client bytes, the time) and returns the outputs the product carries out (store a record, read a file, write to a terminal, send to a client, answer a hook). It never reads a clock or generates random values; ids come from a generator the product passes in. `Bridge` wraps it: it calls interfaces the product implements and feeds the results back.

Each session has three planes:

| Plane | Holds |
| --- | --- |
| Terminal | The bytes between the agent and its terminal. Many clients may attach, each on its own channel; the wire never interprets them. `term.cast` (asciicast v2) is the export format. |
| Raw record | What the agent produced (session record lines, hooks, OSC 7501 reports, parsed screens) and the inputs the bridge typed for clients. Verbatim, append-only, numbered per session. `raw.jsonl` is the export format. |
| Semantic | Turns, items and interactions, derived from raw records by the adapter's decoder. A new decoder version decodes the raw records again into a new epoch. |

Clients follow a session by cursor `{ epoch, seq }`: `session/subscribe` gives a snapshot, or a replay after the client's cursor, and the bridge tells a client to start over when the timeline was rebuilt or rewound. The `terminal` source (an agent in a terminal the product owns, plus its records, hooks and screen) is the only one specified so far; `sdk`, `app-server`, `acp` and `runtime` are named in the schema but not specified.

## ABP and the product

| ABP (this repository) | The product (your code) |
| --- | --- |
| Wire protocol, common model, sync, input semantics, capability resolution | Transport (WebSocket, pipes, relays), accounts, authentication |
| Per-agent hook configuration, install plans, hook checks | Serving the hook endpoint; asking the user before writing configuration |
| Where each agent keeps its records, which paths may be read, tailing | Reading bytes, listing directories, watching files |
| Key and paste encoding, OSC 7501, the terminal plane's multi-client rules | PTYs and terminal emulators |
| Launch specs: what to run for each agent | Running it: locally, in a container, over SSH |
| What a store must guarantee | Storage, in any technology |
| Method categories (`METHOD_CATEGORIES`) | Deciding who may call what |

The product implements the interfaces in `BridgeIo`: `Store`, `AgentFs`, `Clients` and `Clock` always; `Terminals`, `AgentLinks`, `Launcher`, `Attachments`, `Plans` and `Extensions` for the features that need them. Then it calls the entry points of `Bridge`: `openSession`, `onTerminalOutput`, `onScreen`, `onLocalInput`, `onHookHttp` (resolves with the HTTP response), `fileChanged`, `onAgentBytes`, `onClientConnected` / `onClientBytes` / `onClientClosed`, `tick`, and `onEvent` for its own features (a push notification when a turn ends, for example).

**Terminal output.** Pass bytes to `onTerminalOutput` as the emulator parses them. Call `onScreen` only for [complete display frames](spec/bridge.md#inputs). A synchronized repaint can span several reads, and one read can contain several frames.

**Hooks.** The adapter knows which hooks its agent needs and writes the complete configuration for the product's endpoint and token. It is delivered either at launch (the adapter's launch arguments; with `hook_url` set, the bridge asks for them whenever it launches an agent) or into the agent's configuration file, as an `InstallPlan` the product shows to the user before writing it; plans touch only entries marked as ABP's. The product forwards every hook request to `onHookHttp` unfiltered; ABP checks the token, refuses record paths outside the agent's directories, records the hook and answers "no decision", unless it holds a permission hook for an answer from a client.

**Storage.** ABP defines what a `Store` must guarantee, not how: records read back verbatim, `seq` strictly increasing, raw records append-only, any range readable, a terminal log only if the product wants one, plus a projection of the timeline and a summary table. `@agent-bridge/conformance` has a store suite and `MemoryStore`, an in-memory reference.

**Adapters.** Everything about one agent is one `defineAgent({...})` call: its versions, the capabilities it offers and what each requires, and one facet per access form with its raw sources, decoder, screen parser, input step machines and launch spec. The bridge resolves capabilities per session with one generic function. Adding an agent touches only `adapters/<agent>/` and `fixtures/<agent>/`; see [`adapters/README.md`](adapters/README.md).

**Clients.** Each language has a native client engine: TypeScript in `@agent-bridge/client`, Swift in [`swift/AgentBridgeKit`](swift/), a native port of the same engine. Types come from the JSON Schema in [`schema/`](schema/); behavior is pinned by the language-neutral cases in [`spec/client-cases/`](spec/client-cases/).

## Capabilities

Clients decide what to offer from capabilities only; the agent's name is for display.

```json
{ "session.prompt@1": {}, "session.steering@1": { "joins": "immediate" }, "terminal.view@1": {} }
```

- The key is `capability.id@major`; the value holds its parameters. A capability that is not offered is absent. A session lists the session capabilities it does not offer in `Session.withheld`, with reasons (`not_supported_by_agent`, `version_unknown`, `untested_version`, `hook_missing`, `read_only_terminal`, …).
- Bridge capabilities (`bridge.sessions@1`, `bridge.lifecycle@1`, `bridge.import@1`, `bridge.hosts@1`, `bridge.hosted_store@1`) are in the `initialize` result; session capabilities are in `Session.capabilities` and may change during the session; clients declare in `initialize` what they can consume (`session.status@1`, `stream.delta@1`).
- A method whose capability is absent fails with `capability_missing`.

Every capability has a [card](spec/capabilities/) listing its parameters, methods, errors and adapter requirements. For example, [background work](spec/protocol/sessions.md#background-work) can be observed independently of [direct messages and stop operations](spec/protocol/input.md#sub-agent-messages-and-background-stops). An adapter declares each capability only after its recorded scenarios pass.

## Versioning

| Version | Example | Who looks at it |
| --- | --- | --- |
| SDK | `0.3.1` (npm semver) | Integrators. Pin it; everything else follows. |
| Protocol | `2027-03-01` (release date; `draft` for now) | Client and bridge, once, in `initialize` |
| Capability | `session.steering@1`, card `1.2.0` | Clients, through the capability map |

Within a major version things are only added. Adapters interpret agent versions. By default the bridge withholds writes for unknown and untested versions. Products can opt into writes for known untested versions in the supported range. Details in [`spec/versioning.md`](spec/versioning.md).

## Using the SDK

The packages are not published yet; use them from this workspace. The snippets below are taken from [`examples/`](examples/), which is type-checked and run by `bun test`.

### In a client

`ClientEngine` is a state machine. You own the transport and the clock; it tells you what to send and what changed. When a failed or cancelled input leaves the pending list, `input_closed` (Swift `.inputClosed`) carries the last input before `session_changed`. Delivered messages appear on the timeline and retryable failures remain pending.

```ts
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";

// `session`, `transport` and `ui` are the client's own (see examples/client.ts).
// Declare what this client can show: transient status (who is typing, what the agent does).
const engine = new ClientEngine({ capabilities: { "session.status@1": {} } });

const handle = (outputs: ClientOutput[]): void => {
  for (const out of outputs) {
    switch (out.type) {
      case "send":
        transport.write(out.bytes);
        break;
      case "session_changed":
        ui.render(engine.session(out.session)!);
        break;
      case "terminal":
        ui.terminal(out.channel, out.bytes);
        break;
      case "resync": // missed events or a new epoch: subscribe again (after the cursor when given)
        handle(engine.command({ method: "session/subscribe", params: { session: out.session, ...(out.after ? { after: out.after } : {}), terminal: true } }));
        break;
      default:
        break;
    }
  }
};

handle(engine.initialize({ name: "my-client" }));
handle(engine.command({ method: "session/subscribe", params: { session, terminal: true } }));

const received = (bytes: Uint8Array) => handle(engine.onBytes(bytes)); // bytes from the bridge
const tick = (nowMs: number) => handle(engine.tick(nowMs)); // call regularly

// Offer steering only when the session declares it.
if ("session.steering@1" in (engine.session(session)?.session.capabilities ?? {})) {
  handle(engine.command({ method: "session/steer", params: { session, input_id: "steer-1", parts: [{ type: "text", text: "Also update the tests." }] } }));
}
```

### In a product

The product implements the I/O interfaces, passes the adapters it supports, delivers the hooks and calls the entry points.

```ts
import claudeCode from "@agent-bridge/adapter-claude-code";
import { Bridge, BridgeEngine } from "@agent-bridge/bridge";

const HOOKS = { url: "http://localhost:7777/abp/hooks", token: "generated-at-install" };

// `io` holds Atrium's implementations: store, fs, terminals, clients, its clock and id generator.
const engine = new BridgeEngine({
  server: { name: "Atrium", version: "1.0.0" },
  hook_token: HOOKS.token,
  hook_url: HOOKS.url, // agents the bridge launches get their hooks for that launch
  home: "/path/to/user",
  external_sessions: "observe", // sessions started outside Atrium are bridged read-only
  adapters: [claudeCode],
  ids: { session: io.newId }, // Atrium's UUIDv7 generator: ABP never makes up random values
});
const bridge = new Bridge(engine, { store: io.store, fs: io.fs, terminals: io.terminals, clients: io.clients, clock: { now: io.now } });

// Atrium's own features listen to ABP's events instead of parsing hooks.
bridge.onEvent((notice) => {
  if (notice.kind === "event" && notice.event.type === "turn_updated" && (notice.event as { turn: { status: string } }).turn.status !== "running") {
    io.push("Turn finished", notice.session);
  }
});

// Install the global command hooks first. The terminal environment identifies this session.
const launch = claudeCode.forms.terminal.launch!({ abp_session: sessionId, mode: "new", env: { ABP_HOOK_URL: HOOKS.url, ABP_HOOK_TOKEN: HOOKS.token }, cwd: "/path/to/repo" });

// Once the PTY runs: open the session and wire Atrium's I/O to the entry points.
await bridge.openSession({
  id: sessionId,
  agent: "claude-code",
  source: "terminal",
  agent_version: agentVersion,
  terminal: { writable: true, cols: 120, rows: 40, local_view: true },
});
// pty.onData((bytes) => bridge.onTerminalOutput(sessionId, bytes));
// window.onResize((cols, rows) => bridge.onTerminalViewResized(sessionId, cols, rows));
// http.post("/abp/hooks", async (req) => bridge.onHookHttp({ headers: req.headers, body: req.body }));
// ws.on("open" | "message" | "close", …) → bridge.onClientConnected / onClientBytes / onClientClosed
// watcher.on("change", (path) => bridge.fileChanged(path));
// setInterval(() => bridge.tick(), 500);
```

Before a step machine presses the keys that answer a dialog, it checks that the same dialog is still on screen and gives up otherwise, so a late answer from a phone never lands on another prompt.

## Status

The contract (protocol version `draft`) is implemented in every package:

- [x] Wire types as zod schemas, JSON Schema in `schema/`; frames and JSON-RPC; the client engine and the reducer
- [x] The bridge engine and its driver: sessions, sync, inputs and the queue, interactions and held hooks, record tailing, the terminal plane's multi-client rules, session lists, lifecycle, import
- [x] The adapter contract: manifests and the version policy, capability requirements, decoders, hooks, screens, step machines
- [x] Conformance: capability suites, decoder golden tests, bridge replay, the store suite, client cases
- [x] Capability cards for the core SDK and optional behaviors
- [x] The aggregator (`bridge.hosts@1`, [`packages/aggregator`](packages/aggregator/)): several bridges shown to clients as one, with mirrors that answer reads while a bridge is away; `bun run dev aggregate` puts dev bridges behind one
- [x] Hosted stores (`bridge.hosted_store@1`): a machine keeps no database, only an outbox (`ShippedStore`); the aggregator keeps its store, raw records and terminal logs included, and answers its sessions' reads, while the machine is away too; the machine never waits for the hub and restarts without it ([`examples/hosted.ts`](examples/hosted.ts))
- [x] The Swift client ([`swift/AgentBridgeKit`](swift/)): the client engine, the reducer, frames and JSON-RPC, a JSON parser and the types generated from `schema/`; it passes every client case. Swift has the client side only: the bridge, the aggregator, the adapters and the conformance suites are TypeScript.

Adapters:

- [x] `echo`: a scripted fake agent built only on the adapter contract. It exercises every capability that does not need a real agent and passes every capability suite.
- [x] `shell`: built in, for a plain terminal without an agent: the terminal plane and nothing else.
- [x] Claude Code (2.1.322, 2.1.336, 2.1.348, 2.1.353 and 2.1.358 tested), Codex (0.167.0, 0.177.3, 0.177.4, 0.179.0 and 0.180.0 tested) and agy (1.5.21, 1.5.30, 1.5.31, 1.5.32, 1.6.0 and 1.6.7 tested): the read and write paths of the terminal form, verified against recordings of the standard scenarios ([`adapters/README.md`](adapters/README.md)).

The standard scenarios are recorded for each agent ([`spec/conformance.md`](spec/conformance.md#standard-scenarios)).

## Documentation

| Document | Read it for |
| --- | --- |
| [`spec/overview.md`](spec/overview.md) | Terms, what belongs to ABP and what to the product, the planes, capability gating, extension points, invariants |
| [`spec/scope.md`](spec/scope.md) | Every known feature, placed in ABP or in the product |
| [`spec/protocol/wire.md`](spec/protocol/wire.md) | Frames, `initialize`, the method table, errors |
| [`spec/protocol/sessions.md`](spec/protocol/sessions.md) | The session object, session lists, lifecycle, aggregators |
| [`spec/protocol/timeline.md`](spec/protocol/timeline.md) | Turns, items, tool calls, streamed text, events |
| [`spec/protocol/sync.md`](spec/protocol/sync.md) | Cursors and epochs, snapshots and replays, history pages, resets |
| [`spec/protocol/input.md`](spec/protocol/input.md) | Prompts, pending inputs, the queue, steering, interrupt, rewind and fork |
| [`spec/protocol/interactions.md`](spec/protocol/interactions.md) | Permissions, questions, plans, forms; first answer wins; held hooks |
| [`spec/protocol/terminal.md`](spec/protocol/terminal.md) | The terminal plane: channels, size, remote input |
| [`spec/adapter.md`](spec/adapter.md) | The adapter contract |
| [`spec/bridge.md`](spec/bridge.md) | Between the bridge and the product: the `Store`, inputs and outputs, lanes |
| [`spec/conformance.md`](spec/conformance.md) | How behavior is tested; the standard scenarios |
| [`spec/capabilities/`](spec/capabilities/) | One card per capability |
| [`spec/client-cases/`](spec/client-cases/) | Cases every client engine passes |
| [`spec/versioning.md`](spec/versioning.md) | SDK, protocol, capability and agent versions |
| [`spec/rfds/`](spec/rfds/) | Requests for discussion, after the first dated protocol version |
| [`DECISIONS.md`](DECISIONS.md) | Decisions until then, and what was set aside |
| [`packages/`](packages/), [`adapters/`](adapters/) | What each package does; adapter status and how to add an agent |

## Repository layout

| Path | What it holds |
| --- | --- |
| [`spec/`](spec/) | The specification, capability cards, client cases, RFDs |
| [`schema/`](schema/) | JSON Schema generated from the zod schemas |
| [`packages/`](packages/) | The SDK: protocol, wire, term, raw, adapter, client, bridge, aggregator, conformance |
| [`adapters/`](adapters/) | One package per agent (`claude-code`, `codex`, `agy`), `echo`, `shell` and a template |
| [`fixtures/`](fixtures/) | Recorded scenarios replayed by the conformance tests |
| [`examples/`](examples/) | The code behind the examples above |
| [`swift/`](swift/) | Swift package `AgentBridgeKit`: the client engine, the reducer and the wire for Apple-platform clients |
| [`tools/`](tools/) | Schema generation, fixture and client case generators, the Node smoke test, the dev tool |
| [`assets/brand/`](assets/brand/) | Logo and brand guidelines |

## Building

Requires [Bun](https://bun.sh) 1.4 or newer. The packages are plain ESM with `.d.ts` files and run on Node 24 or newer as well (CI runs the Node checks on Node 26, the current LTS).

```sh
bun install
bun run format           # Biome: formatting and import order (writes)
bun run lint             # Biome: formatting, import order and lint rules (checks)
bun run check:packages   # package code: no I/O, clock, randomness or runtime APIs; the layering
bun run typecheck        # tsc over every package, test, example and tool
bun test                 # all tests, offline
bun run build            # ESM + .d.ts into each package's dist/
bun run schema --check   # schema/ is up to date (bun run schema rewrites it)
bun run codegen --check  # the generated Swift is up to date (bun run codegen rewrites it)
bun run smoke:node       # after the build: the packages on Node (24 or newer)
bun run test:node-sqlite # after the build: the dev tool's SQLite store on node:sqlite
```

CI runs these (all but `format`) when the packages change, and checks, builds and tests the Swift package (`swift format lint --strict`, warnings as errors) when it or its sources change.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Until the first dated protocol version, the protocol and the capability cards change directly in pull requests; after it, changes to the wire or to what a capability means need an RFD first. Agents working in this repository follow [AGENTS.md](AGENTS.md).

## License

[MIT](LICENSE).
