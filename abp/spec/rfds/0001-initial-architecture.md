# RFD 0001: Initial architecture

- Status: Draft
- Created: 2026-11-29
- Capability cards: `session.steering@1` (example, draft)

## Elevator pitch

Coding agents each have their own session format, their own way of running (in a terminal, through an SDK, behind their own server) and their own way of asking the user for things. ABP defines one bridge between any of these agents and any number of clients, without replacing the agent's native session: raw data is kept verbatim, a unified semantic view is derived from it, and clients act only on declared capabilities. ABP does all of the logic; the product that embeds it only does I/O.

## Status quo

A tool that wants to show or drive coding agents from more than one place today has to:

- scrape each agent's terminal output, or read each agent's session files in their own format, or speak each agent's SDK or server protocol;
- write agent-specific logic in every client;
- choose between keeping the agent's native session (and its tooling) and getting structured data;
- rebuild the same bridge machinery — numbering, replay, hook handling, input timing — in every product.

Each such tool repeats the work, and none of it is testable without running the real agents.

## What we propose

### Three planes

1. **Terminal plane**: raw terminal bytes; many clients may attach to one terminal. The product stores the output with times; asciicast v2 is the export format.
2. **Raw record plane**: the agent's native data, verbatim and append-only: session record lines, hook payloads, OSC 7501 reports, SDK and JSON-RPC messages in both directions.
3. **Semantic plane**: unified entries an adapter derives from raw records. Each carries provenance (decoder, decoder version, source records) and can be recomputed.

### Session sources

`terminal`, `sdk`, `app-server`, `acp`, `runtime`. The source says how the bridge reaches the agent; it never changes during a session.

### ABP does the logic, the product does the I/O

Everything that touches the outside world belongs to the product: PTYs, storage, ports and sockets, the network, starting processes, watching files. Everything else is in ABP: what differs between agents lives in adapters, the rest in the bridge engine and the protocol.

- **`BridgeEngine`** is a pure state machine. Each input (a session opened, terminal bytes, a screen snapshot, a hook request, a file read, agent bytes, client bytes, the time) returns the outputs the product carries out (store a record, read a file, write to a terminal, send to an agent or a client, answer a hook, notify the product). It performs no I/O, reads no clock, generates no random values, reports bad input as outputs instead of throwing, and uses serializable data at its boundary (ids as strings, bytes as `Uint8Array`), so inputs and outputs have a JSON form and a run can be recorded and replayed.
- **`Bridge`** is the driver products use. It calls six interfaces the product implements — `Store`, `AgentFs`, `Terminals`, `Clients`, `AgentLinks`, `Clock` — carries out outputs in order and feeds results back in. It performs no I/O itself.
- The bridge logic lives entirely in the engine: the session table; per-session numbering of raw records and events; decoding and fan-out to subscribers; `initialize`, `session/subscribe` with snapshots and in-memory replay after `after_seq`, the input methods; capability and card precondition checks; running adapter step machines (paste and keys encoded for the terminal's current modes, RPC requests paired with responses, waits and timeouts on `tick`); OSC 7501 scanning and terminal mode tracking; hook checks and recording; tailing session record files; framing agent connections.

### Storage

The specification fixes semantics, not format: verbatim, `seq` strictly increasing per session, append-only, range reads. Products use SQLite, Postgres, files or anything else. `raw.jsonl` and `term.cast` are the export, exchange and fixture format. A conformance suite checks a product's store against the four rules.

### Hooks

Adapters ship the hooks their agent needs: the complete configuration for the product's endpoint and token, how each hook supports capabilities, and both delivery forms — install into the agent's settings (idempotent, marked entries only, the user's own hooks untouched) or pass at launch. The product forwards every hook request unfiltered; the bridge checks the token, refuses record paths outside the agent's own directories, records every hook verbatim, decodes what it needs and answers "no decision" by default. Hooks from sessions the product did not start are observed read-only or ignored, as configured.

### Adapters

One `defineAgent({...})` call declares everything about an agent:

- `id`, `name`, and a manifest of supported and tested versions;
- `forms`: one facet per access form. A terminal facet has raw sources (hooks, session record files, OSC 7501), a decoder, an optional screen parser, step machines per input kind (`prompt`, `steer`, `interrupt`, `respond`) and an optional launch spec. A structured facet (`sdk`, `appServer`, `acp`) has a launch spec, a framing, an optional handshake, a decoder and step machines using `rpc` and `send` actions;
- `capabilities`: each capability with what it requires (`terminal.write`, `screen`, `agent.link`, `transcript`, `hook:<event>`, `input:<kind>`).

The bridge resolves capabilities per session with one generic function: a capability is offered only for tested agent versions and only when every requirement holds. An input kind without a step machine, a hook that is not installed or a terminal that cannot be typed into withholds whatever depends on it; adapters write no narrowing logic. Reusable step machines (`pasteAndSubmit`, `answerDialog`, `sendKeys`, `rpcRequest`, `sendMessage`, `sequence`) cover the common cases. Adding an agent touches only `adapters/<agent>/` and `fixtures/<agent>/`.

A launch spec is data — program, arguments, environment, working directory, framing — saying what to run. Where and how it runs (locally, in a container, over SSH) is the product's choice; for a remote agent the product opens the connection and tells the bridge which adapter to use, and the bridge starts the handshake.

### Capabilities

- On the wire a capability map: key `capability.id@major`, value the parameter object (`{}` when none, absent when unsupported).
- One capability card per capability: structured YAML with `id`, `version`, `status`, `summary`, `owner`, `requires`, `params_schema` (JSON Schema), `preconditions`, `methods`, `events`, `contract`, `adapter_obligations`, `client_guidance`, `errors`, `degradation`, `fixtures`. The card is the single source for documentation, SDK types, conformance tests, runtime validation rules and the compatibility matrix.
- Contracts use a fixed grammar: `applies_when`, `given`, `when`, `expect`, `forbid`, `within`, `match`.
- A session may narrow capabilities, never widen them. Capabilities change through `capabilities_update`.
- Clients decide only from capabilities; agent names are for display; agent-specific logic stays in adapters.

### Versions

- **SDK version**: npm semver; the only one integrators look at.
- **Protocol version**: named by release date (`draft` until the first); each pins a fixed set of capability versions.
- **Capability version**: bumped to `@2` only for semantically incompatible changes.

Within a major: add, never remove; unknown fields ignored; enums open with `_` reserved for extensions; every item carries fallback text. Agent CLI versions are known only to adapters.

### Input

Actions: `paste` (optionally bracketed), `keys` (logical keys), `waitFor` (condition and timeout), `rpc`, `send`. A step machine is `step(observation) -> do(actions) | wait(condition, timeout) | done(result) | abort(reason)`, and confirms a dialog is still shown before pressing keys that answer it.

### Transport

JSON-RPC 2.0 messages inside 8-byte-header binary frames that also carry the terminal plane. Events are numbered per session; clients sync from a snapshot and apply events in order with the same reducer the bridge uses. A client attaches to a session's terminal plane by subscribing with `terminal: true` and gets the frame channel in the snapshot.

### Clients

Every client language has a native implementation — TypeScript (`@agent-bridge/client`), Swift (`AgentBridgeKit`), others later — with types generated from `schema/` and the sync engine implemented natively. Language-neutral cases in `spec/client-cases/` (bytes in, outputs and state out) keep them in step; the TypeScript engine runs them in CI.

### Implementation

A TypeScript monorepo built with Bun; packages are plain ESM with `.d.ts` and run on Node and in browsers:

```text
protocol ← term, wire, raw ← adapter ← client, bridge, adapters/* ← conformance
```

| Package | Holds |
| --- | --- |
| `@agent-bridge/protocol` | Types with runtime validation, the reducer, JSON Schema export |
| `@agent-bridge/wire` | Frame codec, JSON-RPC 2.0 messages |
| `@agent-bridge/term` | OSC 7501, key and paste encoding, terminal modes, screen snapshots, the VT parser interface |
| `@agent-bridge/raw` | `raw.jsonl` and asciicast v2 |
| `@agent-bridge/adapter` | `defineAgent`, facets, capability resolution, step machines |
| `@agent-bridge/client` | `ClientEngine` |
| `@agent-bridge/bridge` | `BridgeEngine` and `Bridge` |
| `@agent-bridge/conformance` | Fixtures, golden tests, bridge replay, store suite, client cases |
| `@agent-bridge/adapter-*` | One package per agent |

Types are zod v4 schemas: one definition gives the TypeScript type, tolerant runtime parsing (unknown fields stripped, unknown variants kept, malformed known variants degraded to unknown) and the JSON Schema in `schema/`, with no separate generation step for TypeScript. zod is the only runtime dependency.

### Change process

Before the first dated protocol version, the protocol and capability cards change directly. After it, changes to the wire or to what a capability means need an RFD first. RFDs move Draft → Preview → Completed. Capability cards move draft → preview → stable → deprecated, and every capability has a card at all times.

## Shiny future

- A client written once works with every agent that has an adapter, and lights up features as capabilities appear.
- A product embeds the bridge by writing I/O only: a store, file reads, PTYs, sockets. It gets numbering, replay, hooks, input timing and agent support for free, and can still build its own features on ABP's events.
- Adapter changes are tested offline against recorded fixtures; a new agent version is a new fixture directory and a manifest update; a new agent is a new `defineAgent` call.
- The semantic view of old sessions improves whenever a decoder improves, because raw records are kept.
- Products choose their own transport, storage and process model; ABP fits under any of them.

## Implementation plan

1. Repository: spec, cards, RFD process; protocol types with runtime validation and JSON Schema checked in CI; wire format; client engine and reducer; bridge engine and driver; terminal computations; export formats; adapter contract with capability resolution and step machines; conformance (golden tests, bridge replay, store suite, client cases, an end-to-end fake agent); Claude Code and Codex adapters with hook configuration and launch specs. (This RFD.)
2. Card tooling: validate cards against a card schema; generate docs and constants from cards.
3. First real fixtures (scrubbed recordings made with `Bridge.onInput`) and the first decoder: Claude Code, terminal form.
4. Input step machines for that form and the first declared capabilities.
5. Swift client: types from the schema, a native sync engine, passing the client cases.
6. First dated protocol version.

## FAQ

### What alternatives were considered?

- **Making one agent's SDK or server protocol the common protocol.** Rejected: it would not cover terminal sessions, and it ties every client to one agent's model of a session.
- **Only scraping terminals.** Rejected: loses the structured data agents already write, and makes every feature depend on screen layouts.
- **Only reading session files.** Rejected: no way to drive the agent, no live state for dialogs.
- **Translating agent sessions into a new session format owned by the bridge.** Rejected: the agent's own tools (resume, history) would stop seeing the session. ABP keeps the native session and derives a view.
- **Feature flags or agent-name checks in clients.** Rejected: every client would grow per-agent code. Capabilities with cards keep that knowledge in one place.
- **Leaving the bridge logic to products, with ABP as a set of loose helpers.** Rejected: numbering, replay, capability checks, input timing and hook handling would be rewritten, differently, in every product.
- **An SDK with built-in I/O (its own storage, HTTP server, process management).** Rejected: products differ in runtimes, platforms, storage and process models; a core that only computes works under all of them and is easy to test.
- **One shared core compiled for every client language.** Rejected for clients: the client engine is small, and native implementations held together by shared cases are simpler to build and debug on each platform than a cross-language binding.

### Why keep raw records if we have semantic items?

Decoders have bugs and agents change their formats. With the raw records and the decoder version on each item, the semantic plane can be recomputed instead of being lost.

### Why date-based protocol versions?

A date says when a set of capability versions was cut and orders naturally. Semantic meaning lives in capability majors instead.

### Why zod?

One schema gives the TypeScript type, runtime validation with the protocol's tolerance rules, and JSON Schema export. A JSON-Schema-first library would make the schema primary but leave defaults, unknown-variant fallback and field stripping to hand-written code.

### Why does the bridge answer hooks immediately?

A hook that waits blocks the agent, and some hooks run before a dialog is shown to the person at the terminal. Waiting for a remote answer is an open question, not a default.

## Open questions

- Which machine a session runs on: a `host` field on sessions, and globally unique session ids (UUIDv7 or ULID).
- `session/list` and notifications when sessions appear and disappear.
- `session/create` and `session/close`, so clients can start structured sessions.
- Rules for extension method names starting with `_`.
- Extension points of the bridge engine: custom methods (`MethodExtension`) and sessions whose events the product produces itself or gathers from other machines (`SessionProvider`, also covering the `runtime` source).
- An optional mode where a permission hook waits for an answer from a remote client.
- Whether hooks passed with `--settings` are merged with the user's own hooks or replace them (to be measured per agent).
- Decoding the agent SDK form: speak its stream-json directly, or let the product run the official SDK and pass the messages in.
- Final numeric JSON-RPC error codes (provisional ones are listed in the overview).
- Propagating W3C Trace Context through requests and events.
- How clients ask for the raw record plane and for recomputed items.
- Arbitration between several clients typing into or resizing one terminal, and replaying terminal state to late attachers.

## Revision history

- 2026-11-29: Initial draft.
- 2026-11-30: Bridge engine and driver, adapter contract with capability requirements, storage rules, hook delivery, client cases.
