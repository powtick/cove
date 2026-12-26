# Overview

ABP (Agent Bridge Protocol) lets any number of clients show and drive one coding-agent session, whichever agent runs it. This document gives the terms, the scope and the principles; the details are in the documents linked from [README.md](README.md).

## Terms

- **Agent**: a coding agent with its own native session format (Claude Code, Codex, agy, …).
- **Product**: software that embeds ABP. It owns everything with side effects: PTYs, processes, storage, sockets, the network, accounts, and its own features. Examples call it Atrium.
- **Host**: a bridge instance, the product process that runs one bridge. `HostInfo` describes it.
- **Bridge**: the part of the product that speaks ABP to clients. Its logic is ABP's `BridgeEngine`; the product supplies the I/O through the `Bridge` driver's interfaces.
- **Client**: anything that shows or drives a session through the bridge: a desktop app, a phone, a web page, another program. A session may have any number of clients at once.
- **Adapter**: pure translation code for one agent, one `defineAgent({...})` call, with a facet per access form.
- **Source**: how the bridge reaches the agent. `terminal` (a terminal it observes and may type into, plus the agent's own records, hooks and screen) is the only form implemented so far.
- **Aggregator**: a bridge that merges the sessions of several hosts so they look like one bridge to clients ([sessions.md](protocol/sessions.md)).

## What ABP does

ABP does two things:

1. **Translation**: it turns one agent session into the common model (sessions, turns, items, interactions, inputs, status).
2. **Many clients**: it keeps every client connected to the same session consistent.

Everything else belongs to the product. At most ABP gives the product a slot it carries verbatim (`ext`, see [Extension points](#extension-points)) or knowledge without policy (where an agent's hooks live, which category each method falls in).

**ABP names only facts it saw itself**: operations it carried out (create, resume, fork, rewind, …); the agent's native records (session records, hooks, OSC reports, the screen); and the results of I/O the product did for it (working directory, host, terminal size, local keystrokes). What a product relays (who, through which channel, for which task, spawned by which session) goes into `ext`. ABP has no field for it: it cannot check it, and it should not define those ideas for the product.

To place a new feature, ask in order:

1. Is it needed with one machine, one person and one client? Then it is translation, in ABP.
2. Do several clients attached to one session need a common rule to see the same thing? Then it is multi-client, in ABP.
3. Does it exist only because of several people, several machines, several hubs, or product features (tasks, schedules, chat, memory, files)? Then it belongs to the product.

[scope.md](scope.md) places every known feature by these questions.

| ABP | The product (not ABP) |
| --- | --- |
| Wire protocol: frames, JSON-RPC methods, events, errors | Transport: ports, WebSocket, relays, TLS |
| Common model: sessions, turns, items, interactions, inputs, status | Accounts, pairing, authentication, authorization and interception (by the method categories), end-to-end encryption |
| Sync: cursors, snapshots, pages, resume, resets | Push notifications, unread counts, notification rules |
| What inputs mean: receipts, the queue, idempotency, first answer wins | Storage format and medium (it only keeps the `Store` guarantees) |
| Capability cards and how capabilities are derived | Starting processes, PTYs, reading and writing files, watching files |
| The adapter contract (adding an agent touches one place) | File browsing, git, worktrees, previews, commits |
| The bridge engine's inputs and outputs | Session groups, pinning, ordering, search indexes, deleting data |
| The terminal plane's multi-client rules; "typing" on the semantic plane | Machine directories, pairing, heartbeats, sleep |
| Several hosts as one: an aggregator's merging, mirrors, hosted stores and extension method routing | Which hosts an aggregator manages, and who may use them |
| `ext` stored and returned verbatim | People and business data: authorship, channels, task ids, requesters, spawn relations, members, owners, per-person permissions and statistics (in `ext`, interpreted by the product) |

Some of these were argued over and are settled this way:

- Authorship, channel, task id and requester belong to the product, in `ext`.
- A session spawned by an orchestrator is, for ABP, a plain create; the relation goes into the `ext` of `session/create`. `Session.parent` is only for parent and child sessions the agent's own records state.
- A message a product forwards between sessions has `origin: "client"`, with its source in `ext`. `origin: "agent"` with `from` is only for messages a decoder reads from native records.
- An aggregator's merging, mirrors, hosted stores and extension method routing belong to ABP.
- `typing`, `input_draft` and archiving (`session/set_meta { archived }`) belong to ABP: they are multi-client state.

## Architecture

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

ABP does the logic; the product does the I/O. No package starts a process, opens a socket, reads a file, reads the clock or draws random numbers: inputs arrive as values, outputs are values the product carries out, time comes in as a parameter, and ids come from a generator the product injects. See [bridge.md](bridge.md).

## The three planes

- **Terminal plane**: the bytes between a terminal program and its terminal. Many clients may attach at once, each on a channel of its own; the rules for the picture on attach, the size and remote input are in [terminal.md](protocol/terminal.md). The product stores the output with its arrival time, unless it keeps no terminal log (`terminal_log` in [bridge.md](bridge.md)); asciicast v2 (`term.cast`) is the export format. The wire never interprets these bytes.
- **Raw record plane**: everything the agent produced and everything the bridge did for clients, stored verbatim and append-only, numbered by a per-session `seq`. Channels: `transcript` (a record of the agent's own session file), `hook`, `osc` (OSC 7501 reports), `screen` (a parsed dialog or state), `input` (inputs and answers the bridge carried out, with their `ext`), and `sdk` and `rpc` for structured sources. `raw.jsonl` is the export format.
- **Semantic plane**: turns, items and interactions derived from raw records by the adapter's decoder. Decoders are deterministic, so the semantic plane can be recomputed: a new decoder version re-decodes the raw records into a new epoch ([sync.md](protocol/sync.md)).

## Capability gating

- Every behavior a client can see belongs to a capability card in [capabilities/](capabilities/). No card, no capability.
- Capabilities have three levels:
  - **bridge**: `capabilities` in the `initialize` result, for example `bridge.sessions@1`;
  - **session**: `Session.capabilities`, which changes during the session's life through `session_updated`;
  - **client**: what a client says in `initialize` it can consume; the bridge degrades what it sends on that connection.
- Clients decide behavior from capabilities only. `agent.id` is for display.
- A method whose capability is absent fails with `capability_missing`; the bridge never tries something close instead.
- A capability an agent cannot offer is not declared. It appears in `Session.withheld` with reason names such as `not_supported_by_agent`, `version_unknown`, `untested_version` or `hook_missing`.

## Unknown fields and values

Whatever a receiver does not know, it ignores or degrades. It never fails on it.

| Received | Handling |
| --- | --- |
| an unknown field | ignored |
| an unknown value of an open enum | kept, and treated as the enum's fallback value (every open enum names one: `ToolKind` falls back to `other`, the session activity to `unknown`) |
| an unknown item type | kept verbatim; its `fallback` text is shown |
| an unknown event type | advances the cursor and changes nothing |
| an unknown interaction kind | its `prompt` and option labels are shown; if it cannot be answered, the client says to answer it at the terminal |
| an unknown capability key | ignored |
| an unknown notification | ignored |
| an unknown request method | answered with JSON-RPC error `-32601` |

New behavior that may be ignored (a new item type, a new optional display field) is added directly. New behavior that would go wrong if ignored is never a new field on an old method: it is a new method or a new capability, and a sender uses it only when the other side declared it. For example, approving a tool call with edited input is `interaction/approve_edited` under `interaction.edit_input@1`, because an old bridge that ignored an edited-input field on `interaction/respond` would approve the original input.

## Extension points

| Extension point | Name | Rule |
| --- | --- | --- |
| method | `_<ns>/<method>` | The bridge passes it to the extension the product registered; without one it answers `-32601`. |
| capability | `_<ns>.<feature>@<major>` | Never conflicts with a standard capability. |
| enum value | `_<ns>.<value>` | Receivers treat it as the enum's fallback value. |
| item type, event type | `_<ns>.<type>` | As for unknown types. |
| private data on an object | `ext`, keys `_<ns>` | Any wire object may carry it; receivers ignore keys they do not know. |

`<ns>` starts with a lowercase letter, followed by lowercase letters, digits and `_` (no `-`). Whoever uses it picks it; ABP keeps no registry.

### `ext` stored verbatim

Everything a product relays travels in `ext`:

- Only write methods that surely produce a record have an `ext` field, and it lands verbatim on that record (table below). Methods that may produce no record have none, so nothing has to guess later where it belongs.
- ABP does not read, change or merge it: each landing place has exactly one writer, the call that made it. The one merge is `Session.ext`, which has several writers and merges by namespace key.
- Its size is limited by `max_ext_bytes` in `Limits` (16 KiB by default); a larger `ext` fails with `invalid_params`.
- It survives a replay: the raw records the bridge writes for clients' actions (inputs and answers on the `input` channel) carry the call's `ext`, and the decoder copies it into what it produces. A new decoder version re-decodes into a new epoch and `ext` is still there.
- Input typed at the local terminal and records the agent made itself have no `ext`.

| Method | Where `ext` lands |
| --- | --- |
| `session/prompt`, `session/steer`, `session/command`, `session/action` (only together with `input_id`); the `first_input` of `session/create`, `session/resume` and `session/fork`; the `resend` of `session/rewind` | `PendingInput.ext` and `InputReceipt.ext`; once delivered, the `ext` of the `user_message` item; when the input opened a new turn, also `Turn.ext` |
| `interaction/respond`, `interaction/approve_edited` | the interaction's `resolution.ext` |
| `session/create`, `session/fork` | the new session's `Session.ext` |
| `session/create`, `session/resume`, `session/adopt`, `session/fork` | handed to the product with the `launch` output |
| `session/set_meta` | writes `Session.ext`: merged by namespace key; a `null` value removes the key |
| `session/interrupt`, `session/close` (terminate) | the first interrupt request on `Turn.interrupt.ext` or the termination request on `Session.close.ext` |
| `session/agent_message`, `session/background_stop`, `session/set_config`, `session/rewind` (other than `resend`), `sessions/import`, `input/*`, `interaction/release`, `terminal/*` and `session/action` without `input_id` | no `ext` field |

The `ext` inside `first_input` and `resend` belongs to that input, separate from the method's own `ext`.

## Update semantics

Updates have two shapes, both strongly typed, never a deep merge:

- **Whole replacement**: events that update a turn, an item, an interaction or a pending input carry the whole object. Objects with a `rev` increment it on every change; a client drops an update whose `rev` is not greater than the one it holds, which keeps the newer copy when history pages and live events interleave.
- **Top-level patch**: `session_updated` carries a `SessionPatch`. For each top-level field: absent means unchanged, `null` means cleared, a value replaces the whole field (objects such as `state` and `capabilities` too, never key by key).

`ext` is the one exception: it merges by namespace key, and a `null` value removes that key, because one object may have several writers.

## Invariants

The protocol guarantees these, and conformance tests them after every step of every scenario, for every client:

1. An input a client sent is either in the timeline or in the pending list with a definite state. It never disappears and never appears twice.
2. An interaction that ended (answered, withdrawn, expired) never becomes pending again.
3. The same snapshot plus the same events gives every client the same state.
4. Remote bytes written to a terminal are never written again because a client reconnected.

## What ABP contains

| Package | Contents |
| --- | --- |
| `@agent-bridge/protocol` | the wire types as zod schemas, the method table and categories, capability keys, the reducer |
| `@agent-bridge/wire` | frames and JSON-RPC |
| `@agent-bridge/term` | VT parsing interface, screens, key encoding (including the Kitty keyboard protocol), OSC 7501 |
| `@agent-bridge/raw` | `raw.jsonl` and asciicast v2 |
| `@agent-bridge/adapter` | the adapter contract and its shared helpers ([adapter.md](adapter.md)) |
| `@agent-bridge/bridge` | `BridgeEngine`, the terminal mux, the `Bridge` driver and the shipped store ([bridge.md](bridge.md)) |
| `@agent-bridge/client` | the client engine; clients in other languages pass the same [client cases](client-cases/) |
| `@agent-bridge/aggregator` | `AggregatorEngine` and its driver: several bridges as one, with mirrors, and the stores of hosted bridges ([sessions.md](protocol/sessions.md#aggregators)) |
| `adapters/*` | one adapter per agent, plus `echo` (a scripted test agent) and `shell` (a plain terminal without an agent) |
| `@agent-bridge/conformance` | capability suites, golden replays, the store suite, client cases ([conformance.md](conformance.md)) |

Packages depend only downward: `protocol ← term, wire, raw ← adapter ← client, bridge, adapters/* ← conformance`; `aggregator` builds on `bridge` (it uses its `Store` interface, timeline and page shaping) and sits below `conformance`.

ABP contains no store for a database: a product writes its own `Store` and checks it with the store suite ([bridge.md](bridge.md#a-products-store)). A machine may keep none at all: its bridge ships its writes from an outbox to the aggregator, which keeps them in the product's store ([bridge.md](bridge.md#a-shipped-store), [sessions.md](protocol/sessions.md#hosted-stores)).
