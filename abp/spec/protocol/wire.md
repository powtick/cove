# Wire protocol

A client and a bridge talk over one ordered byte stream that the product provides (a WebSocket, a pipe, a relay). ABP defines what goes over it: binary frames that carry JSON-RPC 2.0 messages and terminal bytes. This document covers the frames, `initialize` and the capability negotiation in both directions, the table of methods and their categories, `ping`, the error model, ids, timestamps and extension methods. The types are the zod schemas in `@agent-bridge/protocol` (JSON-RPC and framing in `@agent-bridge/wire`); their JSON Schema is in [`schema/`](../../schema/).

Related: [sessions.md](sessions.md) · [timeline.md](timeline.md) · [sync.md](sync.md) · [input.md](input.md) · [interactions.md](interactions.md) · [terminal.md](terminal.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## Frames

Every frame is an 8-byte header followed by the payload.

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | Version, `1` |
| 1 | 1 | Kind: `1` JSON-RPC, `2` terminal output, `3` terminal input |
| 2 | 2 | Channel, big-endian; `0` for JSON-RPC frames |
| 4 | 4 | Payload length in bytes, big-endian |

- Kind `1` carries one JSON-RPC message as UTF-8 JSON. Kind `2` carries bytes the terminal program wrote (bridge to client). Kind `3` carries bytes to write to the terminal program (client to bridge). Terminal bytes never travel inside JSON-RPC messages.
- Frame boundaries need not match the transport's messages. The receiver reads frames from the byte stream as it arrives.
- A receiver skips frames of a kind it does not know.
- A frame with an unknown version, or a payload longer than `max_frame_payload` (see [Limits](#limits)), is a fatal stream error: the stream cannot be resynchronized, and the connection is closed.
- One JSON-RPC frame holds exactly one message. **Batches are not supported.** A JSON array gets one error response with `id: null`, code `-32600` and `data.name = "batch_not_supported"`; the connection stays open.
- **Channels belong to a connection.** The bridge assigns one when a client attaches to a session's terminal (`session/subscribe` with `terminal: true`, `terminal/attach`, or `terminal/take_control` without an attachment), and names it in the answer. Channels run from 1 to 65535 and are never reused within a connection, because frames about different sessions are not ordered against each other. Attaching again to the same session detaches the old channel and gives a new one.
- Terminal input frames (kind `3`) are numbered implicitly on each (connection, channel), from 1 and increasing by 1 per frame. The number is not in the header. The bridge uses it to report dropped input ([terminal.md](terminal.md)).

### JSON-RPC

Messages follow JSON-RPC 2.0, with these rules:

- Request ids are strings or integers. Fractional ids and integers outside the safe range are rejected.
- Members a receiver does not know are ignored.
- A request for a method the receiver does not know gets `-32601` (`method_not_found`).
- A notification the receiver does not know is ignored. ABP defines no client-to-bridge notifications.
- The bridge sends one request to clients, `ping`, and expects the empty result. Everything else it sends is a notification or a response.

## initialize

`initialize` is the first request on a connection. Before it, the bridge answers only `ping`; any other request gets `-32001` (`not_initialized`). A second `initialize` gets `-32600` (`invalid_request`).

The parameters are `InitializeParams` ([`schema/InitializeParams.json`](../../schema/InitializeParams.json)):

- `protocol_versions`: the protocol versions the client speaks, preferred first. Until the first dated release the only version is `draft` ([versioning.md](../versioning.md)).
- `client`: `ClientInfo`, a name and an optional version, for logs and display.
- `capabilities`: the client capabilities, that is what the client can consume (see below). Absent means none.

The bridge picks the first version in the client's list that it also speaks. When there is none, it answers `-32007` (`unsupported_version`) with the versions it speaks in `data.supported`.

The result is `InitializeResult` ([`schema/InitializeResult.json`](../../schema/InitializeResult.json)):

- `protocol_version`: the version picked.
- `server`: `ServerInfo`, the bridge's name and version, for logs and display.
- `host`: the bridge instance (`Host`, see [sessions.md](sessions.md#the-session-object)). Products with a single bridge may leave it out.
- `capabilities`: the bridge capabilities, for example `bridge.sessions@1`.
- `connection.id`: the id the product gave this connection. It is for logs, and lets a client recognize itself in `SessionStatus.typing.conn` and in a terminal's `controller`. ABP does not know who is behind a connection ([scope.md](../scope.md)).
- `limits`: the limits on this connection.

### Limits

`Limits` ([`schema/Limits.json`](../../schema/Limits.json)). The defaults are the bridge's defaults; the product may configure other values.

| Field | Meaning | Default |
| --- | --- | --- |
| `max_frame_payload` | Largest frame payload the bridge sends or accepts, in bytes | 16 MiB |
| `max_input_bytes` | Combined size of all parts of one prompt, sub-agent message, steer, command or action | 256 KiB |
| `ping_interval_ms` | Idle time after which the bridge sends `ping` | 25 000 |
| `ping_timeout_ms` | Silence after which the bridge closes the connection | 60 000 |
| `max_ext_bytes` | Largest `ext` of one call, serialized | 16 KiB |

### Example

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocol_versions": ["draft"],
    "client": { "name": "atrium-desktop", "version": "1.4.0" },
    "capabilities": { "session.status@1": {} }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": {
    "protocol_version": "draft",
    "server": { "name": "atrium-bridge", "version": "0.9.0" },
    "host": { "id": "host-7f3a", "name": "Workstation" },
    "capabilities": {
      "bridge.sessions@1": {},
      "bridge.lifecycle@1": {
        "agents": [{ "id": "claude-code", "name": "Claude Code", "config": [], "support": "supported" }]
      }
    },
    "connection": { "id": "conn-42" },
    "limits": {
      "max_frame_payload": 16777216,
      "max_input_bytes": 262144,
      "ping_interval_ms": 25000,
      "ping_timeout_ms": 60000,
      "max_ext_bytes": 16384
    }
  }
}
```

## Capabilities in both directions

Capabilities come at three levels. The wire form of a capability map is described in [capabilities/README.md](../capabilities/README.md).

| Level | Where | Example |
| --- | --- | --- |
| Bridge | `capabilities` in the `initialize` result | `bridge.sessions@1` |
| Session | `Session.capabilities`, updated by `session_updated` ([sessions.md](sessions.md)) | `session.prompt@1` |
| Client | `capabilities` in the `initialize` parameters | `stream.delta@1` |

A client capability says what the client can consume. This version defines two:

| Key | When the client declares it | When it does not |
| --- | --- | --- |
| `stream.delta@1` | It receives streamed text, `session/item_stream` ([timeline.md](timeline.md#streamed-text)) | Nothing is streamed; it gets the numbered `item_updated` when the item settles |
| `session.status@1` | It receives transient status, `session/status` ([sessions.md](sessions.md#where-state-like-fields-live)) | Nothing is sent; the snapshot has no `status` |

The bridge remembers what each connection declared. When a card says a capability needs the client's declaration, the bridge sends the events or fields it covers only to connections that declared it, and degrades for the others as the card's `degradation` says. This is the only thing that differs between connections: every connection gets the same session objects, summaries, interactions and numbered events.

## Methods

Each method needs the capability named in the table. A bridge capability (`bridge.*`) is checked against the `initialize` result; any other against the session. When it is absent the bridge answers `-32003` (`capability_missing`) with the key in `data.capability`. It never tries something close instead. `interaction/respond` is checked against the capability for the interaction's kind.

Each client method also has exactly one category (see [Method categories](#method-categories)).

### Client to bridge

| Method | Capability | Category | See |
| --- | --- | --- | --- |
| `initialize` | none | `read` | [above](#initialize) |
| `ping` (either side) | none | `read` | [ping](#ping) |
| `sessions/list`, `sessions/watch` | `bridge.sessions@1` | `read` | [sessions.md](sessions.md#the-session-list) |
| `sessions/import` | `bridge.import@1` | `lifecycle` | [sessions.md](sessions.md#sessionsimport) |
| `session/create`, `session/resume`, `session/close` | `bridge.lifecycle@1` | `lifecycle` | [sessions.md](sessions.md#session-methods) |
| `session/adopt` | `session.adopt@1` | `lifecycle` | [sessions.md](sessions.md#sessionadopt) |
| `session/fork` | `session.fork@1` | `lifecycle` | [input.md](input.md) |
| `hosts/list` | `bridge.hosts@1` | `read` | [sessions.md](sessions.md#aggregators) |
| `session/subscribe`, `session/unsubscribe`, `session/history` | none (`filter` needs `sync.filter@1`, `fold` needs `history.fold@1`, `terminal: true` needs `terminal.view@1`) | `read` | [sync.md](sync.md) |
| `session/turn` | `history.fold@1` | `read` | [sync.md](sync.md) |
| `session/set_meta` | `session.meta@1` | `configure` | [sessions.md](sessions.md#sessionset_meta) |
| `session/prompt` | `session.prompt@1` (attachments `input.attachments@1`, file references `input.mentions@1`) | `prompt` | [input.md](input.md) |
| `session/steer` | `session.steering@1` | `prompt` | [input.md](input.md) |
| `session/interrupt` | `session.interrupt@1` | `interrupt` | [input.md](input.md) |
| `session/agent_message` | `session.agent_message@1` | `prompt` | [input.md](input.md#sub-agent-messages-and-background-stops) |
| `session/background_stop` | `session.background_stop@1` | `interrupt` | [input.md](input.md#sub-agent-messages-and-background-stops) |
| `input/cancel`, `input/resume` | `session.queue@1` | `prompt` | [input.md](input.md) |
| `input/update`, `input/move`, `input/send_now` | `session.queue_edit@1` | `prompt` | [input.md](input.md) |
| `session/rewind` | `session.rewind@1` | `configure` | [input.md](input.md) |
| `session/set_config` | `session.config@1` | `configure` | [input.md](input.md) |
| `session/command` | `session.commands@1` | `configure` | [input.md](input.md) |
| `session/action` | `session.actions@1` | `configure` | [input.md](input.md) |
| `interaction/respond` | by kind: `interaction.permission@1`, `interaction.question@1`, `interaction.plan_approval@1`, `interaction.form@1`, `interaction.dialog@1` | `answer` | [interactions.md](interactions.md) |
| `interaction/approve_edited` | `interaction.edit_input@1` | `answer` | [interactions.md](interactions.md) |
| `interaction/release` | `interaction.release@1` | `answer` | [interactions.md](interactions.md) |
| `item/content` | `item.full_content@1` | `read` | [timeline.md](timeline.md#truncating-large-output) |
| `terminal/attach` | `terminal.view@1` | `read` | [terminal.md](terminal.md) |
| `terminal/detach` | none | `read` | [terminal.md](terminal.md) |
| `terminal/resize`, `terminal/take_control` | `terminal.input@1` | `terminal.write` | [terminal.md](terminal.md) |
| `_<ns>/<method>` | decided by the product | decided by the product | [Extension methods](#extension-methods) |

`METHODS` in `@agent-bridge/protocol` is the method table: for each method its parameters, its result, the capability it needs and its category. Everything else is derived from it: the variants of `Command` ([`schema/Command.json`](../../schema/Command.json)), one per method; `COMMAND_RESULTS`, each method's result type (`InitializeResult`, `SubscribeResult`, `InputReceipt`, …); `METHOD_CAPABILITY`; and `METHOD_CATEGORIES`. Every method's parameters and result have a schema file in `schema/`: the type's own name when the protocol exports it (`CreateParams`, `SubscribeResult`, `InputReceipt`, `EmptyResult`, …), otherwise a name derived from the method (`session/close` takes `SessionCloseParams`, `sessions/watch` answers `SessionsWatchResult`).

### Bridge to client

| Notification | Sent when | See |
| --- | --- | --- |
| `session/event` | A numbered event of a subscribed session (`EventEnvelope`) | [sync.md](sync.md), [timeline.md](timeline.md#events) |
| `session/reset`, `session/synced` | A subscription must start over, or a replay is complete | [sync.md](sync.md) |
| `session/status` | Transient status changed; only to clients that declared `session.status@1` | [sessions.md](sessions.md#where-state-like-fields-live) |
| `session/item_stream` | Streamed text; only to clients that declared `stream.delta@1` | [timeline.md](timeline.md#streamed-text) |
| `sessions/changed` | The session list changed; only to connections that watch it (`bridge.sessions@1`) | [sessions.md](sessions.md#the-session-list) |
| `hosts/changed` | An aggregator's upstream changed state (`bridge.hosts@1`) | [sessions.md](sessions.md#aggregators) |
| `terminal/state` | The size or the controller of an attached terminal changed (`terminal.view@1`) | [terminal.md](terminal.md) |
| `terminal/input_dropped` | Terminal input frames did not reach the terminal (`terminal.input@1`) | [terminal.md](terminal.md) |
| `_<ns>/<method>` | An extension notification; clients ignore the ones they do not know | [Extension methods](#extension-methods) |

`NOTIFICATIONS` in `@agent-bridge/protocol` maps each notification to the type of its parameters, each with a schema file named the same way (`EventEnvelope`, `HostsChangedParams`, …).

Write methods that surely produce a record carry an `ext` field, which ABP stores and returns verbatim. Which methods have one, and where it lands, is in [overview.md](../overview.md#ext-stored-verbatim).

### Method categories

ABP does not authorize anyone. It does not know who is behind a connection, it never cuts what it sends per connection, and neither a bridge nor an aggregator ever answers `forbidden`. Deciding who may do what is the product's job, in front of ABP. To make that easy, ABP gives every client method one category, and the product writes its rules per category.

`METHOD_CATEGORIES` in `@agent-bridge/protocol` holds the table; [`schema/method-categories.json`](../../schema/method-categories.json) is the same table for other languages.

| Category | Meaning | Methods |
| --- | --- | --- |
| `read` | Read only: lists, subscriptions, history, originals, watching the terminal | `initialize`, `ping`, `sessions/list`, `sessions/watch`, `hosts/list`, `session/subscribe` (also with `terminal: true`), `session/unsubscribe`, `session/history`, `session/turn`, `item/content`, `terminal/attach`, `terminal/detach` |
| `prompt` | Send input or edit the queue | `session/prompt`, `session/steer`, `session/agent_message`, `input/cancel`, `input/resume`, `input/update`, `input/move`, `input/send_now` |
| `answer` | Answer interactions | `interaction/respond`, `interaction/approve_edited`, `interaction/release` |
| `interrupt` | Interrupt a turn or stop background work | `session/interrupt`, `session/background_stop` |
| `configure` | Change the session: settings, metadata, rewind, commands, agent actions | `session/set_config`, `session/set_meta`, `session/rewind`, `session/command`, `session/action` |
| `lifecycle` | Create, resume, close, adopt, fork, import | `session/create`, `session/resume`, `session/close`, `session/adopt`, `session/fork`, `sessions/import` |
| `terminal.write` | Write to the terminal | terminal input frames (kind `3`), `terminal/resize`, `terminal/take_control` |

- Every client method has exactly one category. Conformance checks that the table covers every method in `Command`.
- The category enum is open. Extension methods (`_<ns>/…`) are classified by the product.
- The text of a `session/prompt` that starts with `/` is also a slash command ([input.md](input.md)). A product that wants to treat every command as `configure` looks at that prefix.
- `terminal.write` can do everything: whoever can type into the terminal can approve with a key, press Ctrl-C or type any command. Products give it only to those who may do everything.
- A product that refuses a request answers `-32008` (`forbidden`) with the refused category in `data.category`, so clients have one error name to recognize. ABP never sends it.

## ping

`ping` has empty parameters and an empty result. Either side may send it.

- When nothing has passed in either direction for `ping_interval_ms` (default 25 000), the bridge sends `ping` to an initialized connection.
- When nothing has arrived from the client for `ping_timeout_ms` (default 60 000), the bridge closes the connection (the `client_close` output).
- Clients SHOULD do the same, to find half-open connections. A heartbeat of the product's transport does not replace it.
- The bridge answers `ping` before `initialize` too.

A bridge pushing notifications or terminal output continuously may never be idle, yet it still closes a silent client. An [aggregator](sessions.md#aggregators) therefore sends `ping` on each upstream link after one interval without sending bytes, even while it is receiving data. The control link and each client's upstream connection use the shorter of the aggregator's interval and the bridge's `ping_interval_ms` for that connection. The [store link](sessions.md#hosted-stores) uses the same host's control interval because `store/open` carries no limits.

## Errors

Error codes are coarse; the stable detail is `data.name`, a snake_case name. Every ABP error carries `data`, an `ErrorData` ([`schema/ErrorData.json`](../../schema/ErrorData.json)):

- `name`: the stable error name. The set is open: a receiver treats a name it does not know by the class of its code.
- `retryable`: sending the same request again may succeed. Absent means false.
- `message`: more detail for people. It is not stable; do not match on it.
- `capability`: for `capability_missing`, the missing capability key.
- `category`: for `forbidden`, the method category the product refused.
- `supported`: for `unsupported_version`, the versions the bridge speaks.
- `current`: for conflicts and some failed preconditions, the current state (an interaction's resolution, an input's receipt, the session's `state` for `not_idle`).

The codes and names are provisional until the first dated protocol version. `ERROR_NAMES` in `@agent-bridge/protocol` lists them.

| Code | Class | `data.name` |
| --- | --- | --- |
| -32700, -32600, -32601, -32602, -32603 | JSON-RPC's own | `parse_error`, `invalid_request`, `batch_not_supported`, `method_not_found`, `invalid_params`, `internal` |
| -32001 | Not initialized | `not_initialized` |
| -32002 | Not found | `unknown_session`, `unknown_turn`, `unknown_item`, `unknown_interaction`, `unknown_input`, `unknown_subagent`, `unknown_task` |
| -32003 | Capability missing | `capability_missing` |
| -32004 | Precondition failed | `not_idle`, `not_working`, `not_live`, `already_live`, `only_background`, `task_not_stoppable`, `interaction_pending`, `dialog_open`, `input_draft`, `command_interactive`, `command_unknown`, `action_unavailable`, `queue_full`, `input_not_editable`, `epoch_changed`, `not_resumable`, `invalid_target`, `preview_stale`, `persist_not_confirmed`, `attachment_unavailable`, `truncated_by_agent`, and names a capability card adds |
| -32005 | Input aborted | `dialog_gone`, `timed_out`, `unexpected`, `rejected`, `local_input` |
| -32006 | Cannot be done | `no_terminal`, `adapter_failed`, `read_only_session` |
| -32007 | No common version | `unsupported_version` |
| -32008 | Refused by the product | `forbidden` (never sent by ABP) |
| -32009 | Temporarily unavailable | `store_failed`, `session_loading`, `agent_unreachable`, `launch_failed`, `host_unreachable` (`retryable: true`) |
| -32010 | Conflict | `already_resolved`, `interaction_resolving` (`retryable: true`), `stale_request`, `idempotency_mismatch`, `not_controller` |

- `not_idle` is the answer to `session/prompt` with `when_busy: "reject"` while the agent works; `data.current` is the session's `state`.
- A name a capability card adds belongs to -32004.
- An invalid request gets an error response and leaves the connection open. Only the fatal frame errors above and the ping timeout close it.

```json
{
  "jsonrpc": "2.0",
  "id": 7,
  "error": {
    "code": -32003,
    "message": "the session lacks session.steering@1",
    "data": { "name": "capability_missing", "capability": "session.steering@1" }
  }
}
```

## Ids

| Id | Made by | Shape | Rules |
| --- | --- | --- | --- |
| Session | The bridge, with the generator the product injects | UUIDv7, lowercase with hyphens | Never the agent's own id. External and imported sessions get one too. `uuidV7(ms, random)` in `@agent-bridge/protocol` builds one from values the caller supplies. |
| Turn, item, interaction | The adapter's decoder | Opaque string | Derived from native ids or from raw record numbers. The same records decoded by the same decoder version give the same ids. Ids may differ between epochs ([sync.md](sync.md)). |
| Input | The client | Opaque string, a UUID is suggested | Unique within the session. It is also the input's idempotency key ([input.md](input.md)). |
| Idempotency key | The client | Opaque string | The same key returns the first result; the same key with other parameters gives `idempotency_mismatch` ([input.md](input.md)). |
| Connection, host | The product | Opaque string | A host id is globally unique and stable across restarts of the same bridge instance. |
| Run | The product (its terminal id), else derived by the bridge | Opaque string | A new agent process gets a new run id ([sessions.md](sessions.md#the-session-object)). |
| Occurrence | The bridge | Opaque string | Changes every time the same interaction appears again (new content, shown again) ([interactions.md](interactions.md)). |

## Timestamps

- Every timestamp is RFC 3339 in UTC, ending in `Z`, with at most millisecond precision: `2026-11-30T10:00:00.123Z`.
- Fields holding one end in `_at`. Durations are integer milliseconds in fields ending in `_ms`.
- Where the agent's record carries a time, that time is used. Otherwise the time is when the bridge observed the record (`observed_at`), from the product's clock. ABP never reads the system clock.

## Extension methods

- Extension methods are named `_<ns>/<method>`. The namespace rules are in [overview.md](../overview.md#extension-points).
- For a request, the bridge first checks that the connection is initialized and that the product registered the method; an unregistered method gets `-32601`. When the parameters have a `session`, that session must exist (`unknown_session` otherwise). Then the bridge hands the call to the product (`extension_call`) and passes the product's result or error back unchanged.
- The product decides the category of its extension methods.
- The bridge may also send `_<ns>/<method>` notifications. Clients ignore the ones they do not know.
- How an aggregator routes extension methods is in [sessions.md](sessions.md#aggregators).
