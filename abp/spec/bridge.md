# Bridge and product

The bridge is the part of a product that speaks ABP to clients. Its logic is `BridgeEngine`, a pure state machine: every input (terminal bytes, a hook request, a file read, client bytes, the time) returns the outputs the product must carry out. The `Bridge` driver connects the engine to interfaces the product implements (`Store`, `AgentFs`, `Terminals`, `Clients`, `AgentLinks`, `Clock` and a few optional ones) and carries the outputs out in lanes. This document specifies that boundary: the engine's inputs and outputs, what the store must guarantee, the product interfaces, the lanes, the method category table the product authorizes with, the configuration and the session id generator. The architecture is in [overview.md](overview.md); the wire is in [protocol/](protocol/) ([wire.md](protocol/wire.md), [sessions.md](protocol/sessions.md), [timeline.md](protocol/timeline.md), [sync.md](protocol/sync.md), [input.md](protocol/input.md), [interactions.md](protocol/interactions.md), [terminal.md](protocol/terminal.md)); capabilities are in [capabilities/](capabilities/); the store suite and bridge replays are in [conformance.md](conformance.md); the boundary of ABP is in [scope.md](scope.md); the adapter side is in [adapter.md](adapter.md).

The types named here live in [`@agent-bridge/bridge`](../packages/bridge/src/): configuration, inputs and outputs in [`types.ts`](../packages/bridge/src/types.ts), the product interfaces and the driver in [`driver.ts`](../packages/bridge/src/driver.ts), the engine in [`engine.ts`](../packages/bridge/src/engine.ts). The zod schemas and TypeScript interfaces are the single source; types that cross a language boundary are listed in `BRIDGE_SCHEMAS` and generated into [`schema/`](../schema/) (`BridgeConfig.json`, `BridgeInput.json`, `BridgeOutput.json`, …).

## ABP does the logic, the product does the I/O

- No package performs I/O: no processes, PTYs, sockets, HTTP, file reads or writes, timers or file watching. Inputs arrive as values; outputs are returned values the product carries out.
- Time comes in as a parameter: `now_ms` on inputs, or the product's `Clock` in the driver. Nothing reads a clock or draws random values. Session ids come from a generator the product injects; other ids come from the caller or are derived deterministically.
- `BridgeEngine` never throws on bad input. A bad input becomes an output: an `error` notice for the product, or a JSON-RPC error for a client. Its boundary uses serializable data only: ids are strings, bytes are `Uint8Array` (base64 in JSON), everything else is JSON. A whole bridge run can therefore be recorded as inputs and replayed.
- The `Bridge` driver performs no I/O either: it only calls the interfaces the product implements.
- The bridge imports no concrete adapter. The product passes the adapters it supports (`adapters: [...]`); the bridge never branches on an agent's name.

## The engine

`BridgeEngine` is constructed with `BridgeOptions`: the `BridgeConfig` settings (see [Configuration](#configuration)), the `adapters` (definitions made with `defineAgent`), the session id generator `ids` (see [Session ids](#session-ids)) and how terminal pictures are drawn, `terminalPicture` and `drawTerminal` (see [Terminal pictures](#terminal-pictures)).

`handle(input)` takes one `BridgeInput` and returns the `BridgeOutput`s to carry out, in the order they must happen. Named shorthands (`openSession`, `terminalOutput`, `hookHttp`, `clientBytes`, `tick`, …) call it. `applyPlan(plan)` asks the product to apply a configuration plan. Queries give the engine's current view: `session(id)`, `profile(id)` (the resolved capabilities), `sessions()`, `inputs(id)` (pending inputs), `openInteractions(id)`, `status(id)` (the transient status), `lastScreen(id)` (the latest applied terminal frame) and `terminalQuirks(id)` (how the product's terminal emulator treats the agent's queries; see [adapter.md](adapter.md#kitty-keyboard-protocol-and-terminal-queries)).

The engine keeps the session table and each session's timeline; numbers raw records and events (`{epoch, seq}`); runs the adapters' decoders and step machines; holds pending inputs and the input queue; settles interactions first come, first served; answers clients over JSON-RPC; carries the terminal plane through its terminal mux; scans terminal output for OSC 7501 and tracks terminal modes; checks, records and holds hooks; reads session record files; and keeps the summary table and the timeline projection current. Timeouts (step machine waits, agent requests, held hooks, unconfirmed inputs, record polling, client pings) advance on `tick`. The input queue waits while the screen shows an unsent draft. With `session.queue@1`, the default queue policy also puts a new prompt behind that draft.

The first interrupt action is stored on its turn as `interrupt` with `at` and optional request `ext`. Decoder updates preserve this receipt through an unknown or confirmed end. A terminate request is stored as `close` on the session and its summary until the next successful launch, and so is how the process ended (`exit`: exit code, signal and last line), when the product passes it to `closeSession`. Both receipts keep their own extensions independently of those of the original input or session.

On each update to a completed turn the engine checks [open interactions](protocol/interactions.md#states) against the session's child index. An exact owner id with status `running` keeps the request open. A later index entry reporting completion, failure or cancellation withdraws any remaining requests from that child. This works even if the client has no history loaded or the parent turn never changes again.

### Inputs

Every input that reports something happening now carries `now_ms`.

| Input | From the product | Meaning |
| --- | --- | --- |
| `open_session` | `SessionSpec` | Start bridging a session, or bridge it again after a restart. |
| `session_loaded`, `session_load_failed` | answer to `load_session` | Where the session's stored streams end (`SessionHead`), or why they could not be read; a failed session is dropped. |
| `session_facts` | its own I/O | Facts found while the session runs: `native_id`, `transcript_path`, `agent_version`, `workspace`, `facts`. Only facts from the product's own I/O (versions, paths, the branch); business data goes into `ext`. |
| `forget_session` | its own features | The product deleted the session's data. The bridge closes the session and announces its removal (`sessions/changed` with `remove`). |
| `close_session` | its process handling | The agent process (its terminal) ended. |
| `raw_read`, `events_read`, `turns_read`, `history_read_failed` | answers to `read_raw`, `read_events`, `read_turns` | A page of stored raw records, events or the projection, or why it could not be read; `unavailable` when the store cannot be reached for now ([Recording while the store cannot be read](#recording-while-the-store-cannot-be-read)). |
| `store_failed` | the driver | A store append or write of the session failed: which output, for an event its `epoch` and `seq`, for projection writes the rows (`rows`), and the reason. What depended on it was not sent ([Store failures](#store-failures)). |
| `summaries_listed`, `summaries_list_failed` | answer to `list_summaries` | A page of the summary table or the failure reason. Set the optional `unavailable` flag to `true` only when the store is temporarily unreachable. |
| `terminal_output` | the PTY | Bytes the terminal program wrote. |
| `terminal_resized` | the PTY | The PTY has this size now. |
| `terminal_view_resized` | the local window | The product's local window for the terminal has this size (for `resize_policy: "local_first"`), separate from the PTY's size. |
| `screen` | its terminal emulator | A complete display frame as a `ScreenSnapshot`. |
| `local_input` | the local terminal | Someone typed at the local terminal. The product writes those keys itself; the bridge holds remote input and step machines for a moment. |
| `session_hook` | a product-authenticated channel | The product binds the caller to an open session and supplies its id and the raw hook body. An unknown session gets 404. |
| `hook_http` | its hook endpoint | A hook request (`HookRequest`: headers and body, verbatim) with the product's `hook_id`. Answered with exactly one `hook_response` with the same id, possibly later. |
| `file_changed` | file watching, if any | A file the bridge reads may have changed. If a read or stat of that file is in progress, the bridge checks the file again once the operation finishes, even if it fails. |
| `file_read`, `file_read_failed` | answer to `read_file` | The bytes at an offset (fewer than asked means end of file), or why not. |
| `file_stat`, `file_stat_failed` | answer to `stat_file` | A file's size and platform identity, or why not (for example no such file). Also the size of a staged attachment. |
| `dir_listed`, `dir_list_failed` | answer to `list_dir` | The file names in a directory, or why not. |
| `agent_bytes`, `agent_closed` | a structured connection | Bytes from the agent connection; the connection closed. |
| `take_over_terminal` | the product verifies and attaches an observed agent's live terminal | Names its `session`, matching `native_id`, `run`, writable `terminal`, and optional product `ext`. Preserves its history and recalculates capabilities. A terminal address inherited by a shared background service does not identify its caller's terminal. Reattaching fills missing extension namespaces and keeps saved ones. See [bridge.terminal_takeover@1](capabilities/bridge.terminal_takeover@1.yaml). |
| `launch_result` | answer to `launch` | Whether the agent started, the product's id of the new process (`run`), the terminal it runs in (`TerminalSpec`), or the reason it did not start. The create or fork confirmation stays pending until this answer. |
| `attachment_staged` | answer to `stage_attachment` | Where the agent can read an uploaded file (`path`), or no path when it could not be staged ([Attachments](#attachments)). |
| `plan_applied` | answer to `apply_plan` | Whether a configuration plan was applied. |
| `extension_result` | answer to `extension_call` | The result of an extension method, or a JSON-RPC error object. |
| `client_connected`, `client_bytes`, `client_closed` | a client transport | A client connected, sent bytes, or disconnected. |
| `client_drained` | a client transport | Everything sent to the client so far was taken by its transport; a client paused for backpressure gets a fresh terminal picture. |
| `store_connected` | the store link | A remote store can be reached again: sessions recording without decoding (or waiting to retry a projection rebuild) retry reading history at once without waiting for `tick`. |
| `update_capabilities` | the product | Dynamic bridge capabilities (`lifecycle` / `import`) changed (for example, an agent was installed or its auth state changed): recomputes bridge capabilities and pushes `hosts/changed` to initialized clients when they differ. |
| `tick` | its timer | Time passed. |

The engine option `adapterFacts` supplies host-wide adapter facts such as a custom configuration directory. History discovery uses them, and each session can override them in `SessionSpec.facts`.

Each `screen` wakes step machines waiting for a redraw. The product MUST supply complete frames. During synchronized output (`CSI ? 2026 h` through `CSI ? 2026 l`), keep forwarding `terminal_output` and resizes and answering [terminal queries](protocol/terminal.md#terminal-queries-who-answers) immediately. Withhold `screen`, including on attachment and resize, until the frame ends. Never repeat the previous picture to fill the gap. A read can split a marker or contain the end of one frame and the start of another. Preserve every completed picture before any further output, even a clear between frames. On registration, skip a picture already supplied by live output. If an end marker never arrives, the emulator MUST bound the wait and publish the current picture at expiry. A command that exited before attachment has already produced its final picture.

The product may send `terminal_output` and `screen` between `launch` and `launch_result`. The bridge logs the bytes once in arrival order and tracks modes from the first byte, including escape sequences split across the launch result. Each launch starts with fresh modes and a fresh [terminal picture](#terminal-pictures). Existing client channels stay attached across a relaunch.

The bridge keeps the latest startup screen with its observation time and terminal log position. Once the launcher confirms the terminal, the bridge applies that screen before dispatching queued input. A failed launch or a result without a terminal discards the pending picture and modes. A writable terminal is required for any reply to an early OSC 7501 probe.

Each launch starts with unknown activity. The session decoder keeps the transcript and input ledger. Activity decoded from hooks or transcript records during launch survives terminal confirmation. If the new process reports `working` over OSC 7501 and the decoder suppresses the repeated state, the bridge still holds queued input even when the prompt looks ready. A matching `idle` or `done` releases that hold. Decoded activity, running turns and open interactions take precedence.

`SessionSpec` describes a session the product starts bridging. Its `id` is a UUIDv7 from the product's generator, the same id again after a restart. `agent` is the adapter id and `source` the access form. `terminal` (a `TerminalSpec`: whether the bridge may write, the size, whether the product feeds screen snapshots, whether a local window shows it) is present when the session runs in a terminal the product owns. `reattach` names the run of a terminal that outlived a restart; `external` marks a session started outside the product, which is bridged read-only; `installed_hooks`, `transcript_path`, `agent_version`, `facts` and `native_id` pass what the product already knows.

### Outputs

| Output | Answered with | Meaning |
| --- | --- | --- |
| `load_session` | `session_loaded` | Read where the session's stored streams end. |
| `read_raw` | `raw_read` | Read raw records with `seq` in `[from, to]`. |
| `read_events` | `events_read` | Read events of an epoch with `seq` in `[from, to]`. |
| `read_turns` | `turns_read` | Read a page of the timeline projection. |
| `store_raw`, `store_event`, `store_term` | | Append a raw record, an event envelope, a terminal log entry (none with `terminal_log: false`). |
| `store_turn`, `store_item`, `store_interaction` | | Write the latest version of a turn, item or interaction into the projection of an epoch. |
| `begin_epoch` | | A new epoch starts, decoded by `<name>@<version>`: store its events and projection from now on. |
| `store_cursor` | | Remember where reading a session record file stands (`FileCursor`). |
| `put_summary` | | Overwrite the session's row in the summary table. |
| `list_summaries` | `summaries_listed` | Query the summary table (`SummaryQuery`). |
| `read_file` | `file_read` | Read up to `length` bytes at `offset`. |
| `stat_file` | `file_stat` | Size and platform identity of a file; also asked for a staged attachment when `input.attachments@1` sets a size limit for its kind (`image_max_bytes`, `file_max_bytes` or `max_bytes`). |
| `list_dir` | `dir_listed` | List a directory the adapter named. |
| `terminal_write` | | Write bytes to the session's terminal. `durable` marks the first write of an input: it waits until the input's `sending` state is stored. |
| `terminal_display` | | Apply the controller’s colors and cell size independently of PTY resizing. |
| `terminal_resize` | | Resize the session's terminal. |
| `agent_send` | | Write bytes to the agent connection. |
| `client_send` | | Write bytes (one frame) to a client. `session` names the session the frame is about; `durable` marks a frame that carries stored state. |
| `client_close` | | Close a client connection. |
| `hook_response` | | The HTTP response to a hook request: exactly one per `hook_http` or `session_hook`, not necessarily in the same call. |
| `launch` | `launch_result` | Start the agent in a new terminal (`bridge.lifecycle@1`): the `LaunchRequest`, the adapter's `LaunchSpec`, the `workspace` id from `session/create` (the product resolves it to the working directory), the `ext` of the call that caused it (create, resume, adopt, fork) and `external_auth: true` when `session/create` asked the product to supply credentials. A restart to apply a setting has no `ext`; its `LaunchRequest.config` holds the changed setting and the current values of other settings that apply by `restart` or were declared as launch options. The gap between runs is `starting`, not `exited`; if launch fails the session becomes `exited` ([input.md](protocol/input.md#settings-model-effort-permission-mode-sessionconfig1)). |
| `stop_agent` | | End the agent process: a normal exit (the adapter's `exit` step machine) did not finish within `exit_timeout_ms`, or there is none. |
| `stage_attachment` | `attachment_staged` | Put an uploaded file (`ref`) where the agent can read it, before an input that carries it is typed ([Attachments](#attachments)). |
| `apply_plan` | `plan_applied` | Ask the user, then write a configuration change (`InstallPlan`). |
| `extension_call` | `extension_result` | A client called an extension method the product handles. |
| `notify` | | Tell the product's own features (a `BridgeNotice`, below). |

Notices (`BridgeNotice`):

| Kind | Meaning |
| --- | --- |
| `event` | A numbered event (`session`, `epoch`, `seq`, `event`), for the product's own features such as push notifications. |
| `session_opened`, `session_closed` | A session is bridged, or no longer bridged (with a reason). |
| `diagnostic` | A structured diagnostic ([adapter.md](adapter.md#diagnostics)). The bridge's own codes include `store_failed` (a store append failed, [Store failures](#store-failures)) and `events_unreadable` (a session's stored events could not be read, so its raw records are decoded again). |
| `error` | Something was wrong with an input, or carrying out an output failed; the engine carried on. A stable `code` (`invalid_input`, `unknown_session`, `adapter_failed`, `load_failed`, `io_failed`, …), a message, and the session or connection concerned. |

## Storage

ABP specifies what storage must guarantee, not its format. The product picks the technology and writes its own `Store` ([A product's store](#a-products-store)). An aggregator's mirrors keep their copies in a `Store` with the same guarantees ([sessions.md](protocol/sessions.md#mirrors)). A bridge may also keep no store of its own and have its aggregator keep it ([A shipped store](#a-shipped-store)). The `Store` interface is in [`driver.ts`](../packages/bridge/src/driver.ts); its data types (`SessionHead`, `FileCursor`, `TurnPage`, `SummaryQuery`, `SummaryPage`) are in [`types.ts`](../packages/bridge/src/types.ts).

| Methods | Carry out | What they hold |
| --- | --- | --- |
| `appendRaw`, `readRaw` | `store_raw`, `read_raw` | the raw records of a session |
| `appendEvent`, `readEvents` | `store_event`, `read_events` | the event envelopes of a session, per epoch |
| `appendTerm`, `readTerm` | `store_term` | the terminal log of a session (`TermEntry`: output bytes and resizes with their times) |
| `beginEpoch` | `begin_epoch` | the current epoch and the decoder that produced it |
| `head` | `load_session` | where every stream ends |
| `writeCursor` | `store_cursor` | the read positions of session record files |
| `putTurn`, `putItem`, `putInteraction`, `readTurns` | `store_turn`, `store_item`, `store_interaction`, `read_turns` | the timeline projection |
| `putSummary`, `listSummaries` | `put_summary`, `list_summaries` | the session summary table |
| `writeBatch` (optional) | several of the writes above, of one session | the same, in one go: all of them or none |

A store MUST guarantee:

1. **Verbatim.** What is appended is read back unchanged.
2. **Ordered.** Per session and stream (events: per epoch), `seq` strictly increases. An append that does not increase it is rejected.
3. **Append-only.** Raw records and the terminal log are never rewritten, and raw records are never deleted. The terminal log MAY be deleted, for example by a product that sets `terminal_log` to `false`: nothing is decoded from it, and only `readTerm` and the `term.cast` export lose what it held. Events and the projection of an older epoch MAY be deleted once a newer epoch began.
4. **Range reads.** Any `seq` range can be read back, in order. Ranges (`SeqRange`) are inclusive; an open end is unbounded.
5. **Projection.** `putTurn`, `putItem` and `putInteraction` overwrite by (session, epoch, id). `readTurns` returns the latest `limit` turns with `pos` below `before_pos`, oldest first, with their items and interactions, and says whether there are more before them.
6. **Summaries.** `putSummary` overwrites by session id. `listSummaries` filters by host, workspace and archived state (`archived` absent means both) and pages newest `last_activity_at` first, with a page token. The token is the store's own; the bridge passes it on as it is.
7. **Batches.** A store that has `writeBatch(session, writes)` carries the writes out in order, each checked by the rule of its method, and stores all of them or none (one transaction). It resolves once they are stored.

`head` returns a `SessionHead`: the last raw record `seq`, the current epoch, the last event `seq` of that epoch, the last terminal log `seq` (each 0 when there is none), the cursors of the session's record files by path, and the `decoder` given to the current epoch's `beginEpoch`. A session the store has never seen has the empty head (`EMPTY_HEAD`).

A `FileCursor` holds the bytes read so far (`offset`), the fingerprint of the file's first record (`ident`), the platform file identity (`file_id`) and the role the file is read in (`role`, as its raw records are labelled; absent for the main record file), so reading resumes after a restart, in the same role, and a replaced file is noticed ([adapter.md](adapter.md#session-record-files)).

Cursor keys that start with `abp:` are ABP's own bookkeeping, not paths: a store keeps them like any other cursor, and the bridge never follows them as files. `abp:undecoded` holds, in `offset`, the first raw record that the current epoch's stored events do not cover (0, or absent, when they cover all of them); the bridge writes it while it records without decoding ([below](#recording-while-the-store-cannot-be-read)).

`abp:created_at` keeps the session's creation timestamp in `ident` with `offset: 0`. Creation time is immutable and absent from `SessionPatch`. When reopening, an explicit `SessionSpec.created_at` takes precedence. On a decoder upgrade with `reattach`, if neither the spec nor the head supplies it, the bridge looks up the session's stored summary before starting the new epoch. A failed lookup with `unavailable: true` triggers [recording and retry](#recording-while-the-store-cannot-be-read). On any other lookup failure the bridge reports the warning `summary_unreadable`, uses the time the session was opened as its creation time and continues with the recovered run.

More rules:

- The projection is derived from the events and can be rebuilt from them. The bridge writes an event and its projection rows in the same lane, in order. History pages and snapshot windows are read from the projection ([sync.md](protocol/sync.md)). If a hosted session enters a new epoch while a subscription is reading its snapshot or replay, the aggregator reads the new projection and answers the same request ([hosted sessions](protocol/sessions.md#hosted-stores)).
- The bridge writes a session's summary when one of its summary fields changes, at most once per 250 ms per session (the last version wins), so the table can be up to 250 ms behind a session. Before it reads the table for `sessions/list`, the bridge writes every summary that changed since it was last written, whatever the window: a list is never behind the sessions the bridge has loaded, and summaries that did not change are not written again. The list information of a session that is not loaded comes only from the summary table.
- The store suite in `@agent-bridge/conformance` (`storeSuite`) checks these rules against any `Store`, also with thousands of records in a session (`volume`, 2000 by default), writes to many sessions at once, and batches; `MemoryStore` is a reference implementation in memory. `exportSession(store, session)` exports a stored session as `raw.jsonl` and `term.cast`, the exchange and fixture format.

### A product's store

ABP has no store for a product to keep its sessions in: the format and the medium are the product's. A product writes a `Store` for its own database and checks it with the store suite (`storeSuite`), then runs the capability cases with the bridge on it (`capabilityCases(script, { stores })`, whose `reopen` opens the same database again for the restart cases) and, behind an aggregator, its cases with the mirrors on it (`hubCases({ store })`).

Two stores show how. `MemoryStore` of `@agent-bridge/conformance` keeps everything in memory. The dev tool keeps its runs in a store on SQLite, [`tools/dev/src/store/`](../tools/dev/src/store/): a table per stream, the projection and the summary table as tables with the columns they are paged and filtered by, migrations, a keyset page token for the summary table, `writeBatch` as one transaction, and the database connection passed in, so it runs on `bun:sqlite` and on `node:sqlite` alike. It passes the store suite, and every capability case of echo and the aggregator's cases pass on it, restarts included (a new store on the same database file).

### A shipped store

A machine that should keep no database (a hub keeps everything and is the one thing backed up) runs its bridge on a `ShippedStore` (in [`shipped.ts`](../packages/bridge/src/shipped.ts)): a `Store` whose data an aggregator keeps, in the aggregator's own `Store` ([Hosted stores](protocol/sessions.md#hosted-stores)). The machine keeps the agents' record files and an outbox, and nothing else.

- **Durable when in the outbox.** A write (an append, a projection row, a cursor, an epoch, a summary, or a whole `writeBatch`) resolves once it is appended to the product's `Outbox`, so nothing reaches a client before it is in the outbox. Appends are checked first by the rules of their method (a `seq` that does not follow is refused, before the outbox); writes that come together go to the outbox in one append.
- **Shipped in order, trimmed once acknowledged.** Each batch is one outbox record with a number `n` that only grows (a batch larger than `recordBytes`, 1 MiB, becomes several records, `more` on all but the last, stored together by the aggregator). Records are shipped in `n` order over the store link, at most `window` (64) unacknowledged at a time, except that the records of one split batch go together (the aggregator stores them together and answers them once it has all of them); the aggregator answers each once it is stored. Every `checkpointEvery` (256) acknowledged records the store writes a checkpoint and the outbox drops what it covers; `flush()` does it at once.
- **Shipping again is harmless.** After a reconnect or a restart on either side, everything not acknowledged is shipped again, in order; the aggregator acknowledges what it has and never stores it twice.
- **Giving up.** When the aggregator will take no more of the machine's records (the machine left it), `discard()` drops what is not acknowledged: it writes a checkpoint that covers every record written so far, with the heads those records left, so nothing held back is shipped later and a session written again numbers after them.
- **Heads without the aggregator.** `head` is answered from the outbox: the checkpoint holds where every session's streams ended as of the last acknowledged record, and the records after it are applied on top. A bridge restarts on the outbox alone; `sessions()` names every session the machine stored anything for.
- **Reads go to the aggregator.** Raw records to decode again, events, the projection, the terminal log and the summary table are read over the store link, each after every write accepted before it (one still on its way to the outbox included) was shipped. While the link is down a read fails at once with `StoreUnavailableError`, and a session being loaded records without decoding until it can read ([above](#recording-while-the-store-cannot-be-read)). With a `clock`, `tick()` (called with the bridge's own tick) drops a link the aggregator has been silent on for `silenceMs` (60 s; it pings when it has nothing to say) and fails a read unanswered for `readTimeoutMs` (30 s) the same way.
- **A link given up is closed.** When the shipped store drops the link itself (a frame it cannot take, silence, a refused `store/open`, a send that failed), it calls the `close` the product passed to `connected`. Left open, the aggregator would wait out its own heartbeat before it asks for another link. `onError` gets a message and a `ShippedStoreError` whose `code` a product can log.
- **Summaries.** With `host` set, summary queries that name no host ask for this machine's sessions only.

The product implements the outbox, append-only and small (a file, for example):

| Member | Does |
| --- | --- |
| `read()` | What it holds when the product starts: the last checkpoint (opaque text) and the records appended since, oldest first. Called once. |
| `append(records)` | Appends records (`{ n, data }`, `data` one line of JSON) in order; resolves once they would survive a crash. |
| `checkpoint(text, through)` | Replaces the checkpoint, then drops the records with `n` at or below `through`; resolves once the checkpoint would survive a crash. Records may be dropped later: those at or below the checkpoint are skipped when read back. |

Calls never overlap. An outbox that loses a record the aggregator has not acknowledged loses that record; one that is lost whole loses the machine's heads, and a bridge that starts over on an empty outbox numbers from 1 again, which the aggregator would take for records it has: such a machine needs another host id.

Wiring, on the machine: `ShippedStore.open(outbox, { host, clock })`, then `new Bridge(engine, { store: shipped, … })` with `host` set in the bridge's configuration (the aggregator finds the machine's summaries by it). The store link is opened by the aggregator like its other links (`link_open` with `kind: "store"`); the product carries it to the machine and calls `connected(send, close)`, then `received(bytes)` for what arrives and `disconnected()` when it closes. A machine behind NAT dials the hub itself and carries the aggregator's links over that connection, the store link included; the product then tells the aggregator it can reach the machine (`Aggregator.retryUpstream`). [`examples/hosted.ts`](../examples/hosted.ts) shows both ends.

### Loading a session

- When a session is opened, the bridge asks only where its stored streams end (`load_session`) and continues numbering after them. A session the bridge creates itself (`session/create`, `session/fork`) has nothing stored: it starts a new log without reading a child head. For a decoder with `forkHistory`, the bridge reads the confirmed prefix from the parent in pages. It copies native attachment records into the child log, rebases their `raw:<seq>:<index>` references, and records the prefix in the child. Before queuing the first input and launching the child, it reads back the last projected event. A hosted store answers this read after committing the preceding writes, so a client can subscribe as soon as the fork is confirmed. The fork origin and history can then be replayed from the child alone.
- Nothing stored (epoch 0): the bridge begins epoch 1 with the whole session object as its first event. A [hosted timeline](protocol/sessions.md#hosted-stores) starts at sequence 0 of that epoch. If there are raw records but no events (an imported session, or lost events), it decodes the raw records into that epoch.
- When the decoder version changes, the bridge reads the first event for the session origin, begins a new epoch and decodes the raw records again ([sync.md](protocol/sync.md)). With `reattach` it first reads the old epoch in pages to find the latest run and agent. A launch can finish after the first event and a later launch can change the version. While the store is unreachable the bridge records new input and waits to start the epoch until it can read the saved events. If a page fails for another reason, the bridge continues with the session fields recovered from earlier pages.
- For a matching run and adapter, the bridge keeps the run's start time, fills missing host and workspace details, preserves the matching native identity, title and its source, launch settings and startup warning, and resolves the first event's capabilities using the running version and current write policy. The new decoder rebuilds activity and history from raw records. A different run or a cold open never inherits the saved version from these events.
- Otherwise history is read a page at a time (`history_page` records or events per read) and not kept in memory: raw records restore the decoder's state, then the current epoch's events rebuild the timeline. This happens at once for a session with a live source (a terminal, an agent connection, a terminal that outlived a restart), and for a session opened only to be looked at when the first input or client request for it arrives. Inputs and requests for a session wait until it is ready.
- The bridge includes the optional `session/create` title in the starting session and records it with its source (`auto` by default, or `user`) in a `meta` record. Re-decoding restores a user title before processing any agent titles.
- While rebuilding a timeline the bridge remembers the first user line for an untitled session. If no title was recorded, the recovery update publishes it as `auto`. A recorded title or an explicit clear discards the pending line. Listing cold sessions never loads history for a title.
- A resuming client that missed older events than the bridge keeps in memory is served from the store too.
- If the stored events of the current epoch cannot be read but the raw records can, the bridge reports the diagnostic `events_unreadable`, begins a new epoch and decodes the raw records into it.
- If the store cannot provide the rest of the history (`session_load_failed`, or the raw records cannot be read), the session is dropped and waiting requests are answered with an error. A store that cannot be *reached* for now is another matter: see below.

After a restart the product opens its sessions again with the same ids. It knows them from what it kept, or from the summary table, which has every session's id and agent (an imported session it never opened included). A terminal that is still alive is named in `SessionSpec.reattach`, and the bridge continues it: it resumes reading record files from the stored cursors, and hooks keep reaching the session through `X-ABP-Session`. For the same saved run and adapter, reopening without an explicit version reuses the recorded running version to resolve capabilities. The bridge never restarts an agent process by itself; what restart does to the session's state, pending inputs and interactions is in [sessions.md](protocol/sessions.md).

When the terminal still has queued input or a stored startup warning, the bridge starts a fresh `startup_timeout_ms` wait if the adapter requires a prompt. While the screen shows a dialog or a startup blocker, the wait continues even if the agent reports `activity: "working"`. Once the screen is clear of both, a ready prompt, `activity: "working"` or an active step machine rules out a startup wait and clears any warning. A queued fork waiting for the agent to become free and a step machine answering a startup dialog both leave the wait in place. The bridge checks activity after decoding the whole record because a dialog's system turn can briefly report `working` as it opens or closes. The queue stays paused until resumed.

- At each decoder upgrade, read the complete previous epoch in pages of at most `history_page` events, including on cold opens and forks. Retain only the latest open inputs and session facts between pages. A prompt held by the bridge may have no raw write yet. Only a complete stream can confirm what still needs delivery. Carry these inputs and the queue pause, whatever its reason, into the new epoch before decoding the raw journal.
- Reattachment preserves native rows without typing them. On exit only queued native rows return to the bridge. A promoted input becomes `unknown` and stays eligible for a late transcript match. After process exit, `input/resume` sends bridge-held inputs as what they were: a prompt from its stored parts, a command or an action from the `queued` record stored with it ([adapter.md](adapter.md#raw-records)). An action the session no longer offers fails with `action_unavailable`.
- A cursor that could not be stored has the file read again from the one that was; records stored already are skipped by where they start ([adapter.md](adapter.md#reading)).

A submitted write retains its ordinary deadline until the screen or an agent record acknowledges it. Hold following prompts and steers until confirmation or the [delivery deadline](protocol/input.md#delivery-and-idempotency). Only a terminal input or the first screen after reattachment can introduce a new local queue row. Otherwise reconcile unmatched previews with outstanding writes in order. When an older submission is uncertain, only a matching queue or steering preview can transfer a verified follower to native ownership. A conflicting or ambiguous preview leaves the follower’s deadline intact. Retire unmatched local previews once the agent is idle and the queue is empty.

A native row can disappear before its delivery is recorded. If disappearance alone suggested promotion, a matching queue row restores the input to `queued` at its screen position, ahead of held inputs, without typing again. Insert each new or returning row immediately after the preceding visible queued row, or at the front if there is none. Other rows may disappear in the same frame. A promotion key or a match in the steering area confirms promotion even when an old queue preview lingers. A group shortcut confirms the entire native queue, including rows whose promotion was only inferred. A single-row shortcut confirms only its target. Preserve that distinction through [delivery records](adapter.md#raw-records) on reattachment.

An inferred promotion can outlast its wait and become `unknown` while the agent still holds the row. A matching row in the queue or the steering area takes it back from there as well.

A tall draft or a long queue can leave the terminal no room for every row (`ScreenState.queue.clipped`). Rows after the last visible one stay `queued` while it lasts, and a prompt that left the composer joins them at the end. Whether they were taken is decided on the next screen that shows the whole queue, or by the agent's records.

During a native edit the bridge rechecks every targeted input before each step. A delivery or a local edit invalidates the operation before a recovered history entry can be cleared or submitted.

### Recording while the store cannot be read

A store kept elsewhere (a [shipped store](#a-shipped-store), whose data is at an aggregator) can take writes while its reads cannot be answered. Writes go to a local outbox, and reads need the other side. When a read fails with `StoreUnavailableError` (`isStoreUnavailable`), the driver sets `unavailable: true` on `history_read_failed` or `summaries_list_failed`. A session loading its history, including a summary lookup during a decoder upgrade, then **records**.

- Its sources are stored as they come and not decoded: hooks, OSC 7501 reports, screens and record file lines become raw records, terminal output and resizes go to the terminal log (if the bridge keeps one), numbered after what is stored. Nothing is lost, and the agent never waits for the bridge: hooks are answered at once and never held, OSC probes are answered, record files are read on from their cursors, each in the role its cursor names.
- Nothing is numbered on the semantic plane: the stored events cannot be read, so no event can follow them. Facts that change meanwhile (capabilities, `record: following`) are published once the session is ready.
- Before the first raw record it stores without decoding, the bridge writes the cursor `abp:undecoded` with that record's `seq`, so a restart in between knows which raw records the stored events do not cover.
- Requests for the session are answered with `store_failed` (`retryable: true`), at once; inputs that change the session (facts, the process ending) wait until it is ready.
- On `tick` the bridge tries to read the history again, after 1 s, then twice as long each time, up to 10 s; feeding `store_connected` (`Bridge.storeConnected()`) when a remote store finishes `store/open` resets the backoff and retries at once without waiting for `tick`. Once it can: raw records up to `abp:undecoded` prime the decoder, the epoch's events rebuild the timeline, what a restart changes is applied (as of the time the session was opened), then the recorded raw records are decoded in order into new events, with `abp:undecoded` moving on in the same writes as the events of each page, and set to 0 at the end. Records stored meanwhile are decoded after them, in order, and the session is ready.
- While stored raw records are decoded (also when a new decoder version decodes them again), records that arrive are stored and decoded after them, in `seq` order, never twice.
- A rebuild of the timeline for a rewind whose projection cannot be read is tried again on `tick` the same way; decoder output waits for it.
- The files of imported sessions are known from their stored cursors, so importing again skips them.

## The driver

`Bridge` (in [`driver.ts`](../packages/bridge/src/driver.ts)) wraps a `BridgeEngine` for products: `new Bridge(engine, io)`, where `io` is a `BridgeIo` holding the product's implementations.

| Interface | Members | For | Required |
| --- | --- | --- | --- |
| `Store` | see [Storage](#storage) | every stored stream and table | yes |
| `AgentFs` | `read(path, offset, length)`; `stat(path)`; `list(path)`; `write(path, data)` | session record files, history import, configuration plans | yes; `stat` and `list` are optional (without `stat` every stat fails; without `list` directories look empty) |
| `Clients` | `send(conn, bytes)`, `close(conn, reason)` | client connections | yes |
| `Clock` | `now()` | the time of every input | yes |
| `Terminals` | `write(session, bytes)`, `resize(session, cols, rows)`, optional `display(session, display)` | sessions in a terminal | for terminal sessions |
| `AgentLinks` | `send(session, bytes)` | structured connections | for structured sources |
| `Launcher` | `launch(session, request, spec, { workspace, ext, external_auth })`, `stop(session)` | `bridge.lifecycle@1` | when lifecycle is offered |
| `Attachments` | `stage(session, ref)`, resolving to the path the agent can read or `undefined` | uploaded files | when attachments are offered |
| `Plans` | `apply(plan)` | configuration changes the user agrees to (folder trust, hooks) | when plans are used |
| `Extensions` | `call(conn, method, params)` | extension methods the product handles | when `extensions` is configured |

- `Clients.send` resolves once the transport has taken the bytes and can take more. The driver measures backpressure by it: when a connection's queue empties after sending, it feeds `client_drained`.
- `AgentFs.read` returns fewer bytes at the end of a file, and nothing for a file that does not exist.
- An implementation that throws does not stop the bridge. A failed read, stat, listing, launch or plan is fed back as the matching `*_failed` input or a negative result; any other failure is reported as an `error` notice with the code `io_failed`.

Entry points: `openSession(spec)` (resolves once the head is read, and the history too for a live session; rejects when the session could not be opened), `closeSession`, `forgetSession`, `sessionFacts`, `onTerminalOutput`, `onTerminalResized`, `onTerminalViewResized`, `onScreen`, `onLocalInput`, `onHookHttp(request)`, `onSessionHook(session, body)`, `fileChanged`, `onAgentBytes`, `onAgentClosed`, `onClientConnected`, `onClientBytes`, `onClientClosed`, `tick()` (call it regularly, every few hundred milliseconds), `applyPlan(plan)`, and `idle()`, which resolves once every output, including those of the reads it led to, has been carried out. `onEvent(listener)` subscribes to notices. `onInput(recorder)` and `onOutput(recorder)` tap every engine input and output, in order: writing them as JSON lines records a session as a fixture that the conformance suite replays.

Hook requests: the driver numbers each request it receives (`hook_id` `h1`, `h2`, …), feeds it to the engine as `hook_http`, and resolves the promise `onHookHttp` returned when the `hook_response` with that id comes out. A product that authenticates the caller on its own channel can instead submit `session_hook` with `onSessionHook`. The bridge uses the named open session and its adapter. A native id in the body cannot select another session. Both paths share the same response and hold rules. For most hooks that is the same call; for a held hook it is later, when a client answered or the hold ended.

### Attachments

An input with image or file parts (`input.attachments@1`) is checked against the card's parameters when it is sent (`images`, `files`, `image_formats`, `file_formats`, `max_count`; otherwise `invalid_params`). Once it is `sending` and before anything is typed:

1. The engine outputs `stage_attachment` for each `ref`; the product puts the file where the agent can read it and answers `attachment_staged` with its path, or without one when it cannot.
2. For each attachment whose kind has a size limit (`image_max_bytes` for `image`, `file_max_bytes` for `attachment`, each falling back to `max_bytes`), the engine asks the size of the staged file with `stat_file` (`AgentFs.stat`). A size the product cannot tell is not checked.
3. If a file could not be staged or exceeds its size limit, the input fails with `attachment_unavailable` and the queue pauses; nothing is typed. Otherwise the staged paths are written into the input text the adapter's way (`composeInputText`, [adapter.md](adapter.md#step-machines)) and the input is typed.

Every input stages its attachments afresh: the product may have cleaned up an earlier copy.
When the decoder matches a recorded user message to that input, the message keeps the submitted attachment refs, names, and MIME types rather than the agent-local references. Messages typed in the terminal without a matched input keep the decoder's attachment metadata.

### Lanes

Outputs run in lanes. Each lane runs one output at a time, in the order the engine produced them; lanes run independently of each other.

| Lane | Carries |
| --- | --- |
| one per session | its store appends, projection writes, epoch starts, cursors, reads, summary writes, file reads, and the notices about it (`event`, `session_opened`, `session_closed`) |
| one per session, for the agent | its `terminal_write`, `terminal_display`, `terminal_resize`, `agent_send`, `launch` and `stop_agent` |
| one per client connection and session | the frames about that session, in order, without waiting for the client's other sessions |
| one per client connection | the frames about no session, and `client_close` |
| one global lane | outputs about no session (listing directories, the summary query, plans, extension calls) |

`diagnostic` and `error` notices are delivered at once, outside the lanes. `hook_response` resolves the pending hook request at once.

A slow session never holds up another one, and the frames about one session reach a client in order. Results that come back (a head, a history page, a file read, a launch result) are fed to the engine, and the outputs they produce are queued as a new batch on the same lanes, so a session's appends always arrive in `seq` order.

When the store has `writeBatch`, the writes of a session that one batch of outputs holds (appends, projection writes, epoch starts, cursors, up to the next output of the session's lane that is not a write) go to it together, as one task of the lane; the session's notices queued among them follow it. A database on disk then commits a long history in few transactions instead of one per write (decoding a session of 20 000 turns: about 3 s instead of 12 on the dev tool's SQLite store). The rules below hold for the whole batch.

**Nothing reaches a client before it is stored.** A `client_send` marked `durable` (an event, a snapshot, an answer) waits until its session's lane has carried out everything queued before it. If a store of the session failed in the same batch, or any store of the session failed between the frame being queued and being sent, the frame is dropped. A reply caught in that window is dropped too: the client's request times out and it asks again. The first `terminal_write` of an input (marked `durable`) waits and is dropped the same way, so an input is never typed before its `sending` state is stored. Terminal output frames keep their place among a session's frames but do not wait for stores.

### Store failures

When a store append or write fails, the driver feeds `store_failed` to the engine at once, so the frames the engine makes afterwards know about it. A batch (`writeBatch`) that fails stored none of its writes: the driver feeds one `store_failed` per kind of write in it, for events the last one (the lost `seq` furthest on), for projection writes every row of that kind.

- The engine reports the diagnostic `store_failed` with the output and, for an event, its `seq`.
- When an event of the current epoch (or the start of an epoch) was lost, the engine remembers the lost `seq` and sends `session/reset` with reason `gap` to the session's subscribers, who subscribe again and get a snapshot. Subscribers still catching up are not reset; their snapshot or replay starts over past the hole.
- An event that was not stored never reaches a client later either: a resume from a cursor before the lost `seq` gets a snapshot with `reset: "gap"` instead of a replay, and a replay or snapshot being read when the loss happens is taken again.
- A raw record, terminal entry, projection row, cursor or summary that was not stored gives the diagnostic and an `io_failed` notice; the bridge goes on, and what comes after is stored. A projection row that was not stored (named in `store_failed.rows`) is written again at its latest version: with the session's next writes, or on `tick` once a second has passed, then two, four… up to a minute while it keeps failing; a newer version written meanwhile makes it unnecessary. With `writeBatch` an event and its rows are stored together, so after a restart the projection never lags the stored events. A lost cursor has the file read again after a restart, without storing a record twice.
- A read that fails: a session whose head or raw records cannot be read while it loads is dropped (`load_failed`, `session_closed`), and the request waiting for it is answered with an error; stored events that cannot be read make it decode its raw records into a new epoch (`events_unreadable`); a snapshot, a history page or the session list whose rows cannot be read is answered with `store_failed` and `retryable: true`. These are tested in `packages/conformance/test/store-failures.test.ts`, `driver.test.ts` and `lanes.test.ts`, and for SQLite's own failures (a full database, a damaged row, a killed process) on the dev tool's store, in `tools/dev/test/sqlite.test.ts`.

## Method categories

ABP does not decide who may do what. There is no connection-level authorization in ABP: connections have no scopes, principals or filters, the data a connection receives is not trimmed per connection, and neither a bridge nor an aggregator ever answers `forbidden`. A product that needs authorization checks requests before it hands their bytes to the bridge (at its own entry point, for example a hub), and its clients hide what the product does not allow.

What ABP gives is a classification: every method a client may call has exactly one category, and the product writes its rules per category. The table is `METHOD_CATEGORIES` in [`protocol/src/methods.ts`](../packages/protocol/src/methods.ts) (with `METHOD_CATEGORY_NAMES`), also generated as [`schema/method-categories.json`](../schema/method-categories.json).

| Category | Means |
| --- | --- |
| `read` | look: lists, subscriptions, history, full content, viewing the terminal |
| `prompt` | send input, including direct sub-agent messages, or edit the queue |
| `answer` | answer interactions |
| `interrupt` | interrupt the running turn or stop background work |
| `configure` | change the session: settings, metadata, rewinds, commands, agent actions |
| `lifecycle` | create, resume, close, adopt, fork, import |
| `terminal.write` | write to the terminal: terminal input frames, resizing, taking control |

| Method | Category |
| --- | --- |
| `initialize` | `read` |
| `ping` | `read` |
| `sessions/list` | `read` |
| `sessions/watch` | `read` |
| `hosts/list` | `read` |
| `session/subscribe` (also with `terminal: true`) | `read` |
| `session/unsubscribe` | `read` |
| `session/history` | `read` |
| `session/turn` | `read` |
| `item/content` | `read` |
| `terminal/attach` | `read` |
| `terminal/detach` | `read` |
| `session/prompt` | `prompt` |
| `session/steer` | `prompt` |
| `session/agent_message` | `prompt` |
| `input/cancel` | `prompt` |
| `input/resume` | `prompt` |
| `input/send_now` | `prompt` |
| `interaction/respond` | `answer` |
| `interaction/approve_edited` | `answer` |
| `interaction/release` | `answer` |
| `session/interrupt` | `interrupt` |
| `session/background_stop` | `interrupt` |
| `session/set_config` | `configure` |
| `session/set_meta` | `configure` |
| `session/rewind` | `configure` |
| `session/command` | `configure` |
| `session/action` | `configure` |
| `session/create` | `lifecycle` |
| `session/resume` | `lifecycle` |
| `session/close` | `lifecycle` |
| `session/adopt` | `lifecycle` |
| `session/fork` | `lifecycle` |
| `sessions/import` | `lifecycle` |
| `terminal/resize` | `terminal.write` |
| `terminal/take_control` | `terminal.write` |
| terminal input frames (kind 3) | `terminal.write` (`TERMINAL_INPUT_CATEGORY`) |

- Every client method has exactly one category: the method table (`METHODS` in `@agent-bridge/protocol`) gives each one its category, and a method without one, or without a handler in the bridge, does not type-check.
- Categories are an open enum. Extension methods (`_<ns>/<method>`) are not in the table; the product classifies them itself.
- `session/prompt` text that starts with `/` is a slash command too ([input.md](protocol/input.md)). A product that wants every command treated as `configure` looks at the text.
- `terminal.write` can do everything: whoever can type into the terminal can approve with a key, press Ctrl-C or run any command. A product grants it only to whoever may do everything.
- A product that refuses a request answers with error -32008 `forbidden` and `data.category` set to the refused category ([wire.md](protocol/wire.md)), so every client recognizes one error name. ABP itself never sends it.

## Configuration

`BridgeConfig` ([`types.ts`](../packages/bridge/src/types.ts)) holds the engine's settings; the adapters and the id generator are passed next to them in `BridgeOptions`.

| Option | Default | Meaning |
| --- | --- | --- |
| `server` | required | How the bridge introduces itself in `initialize` (`ServerInfo`). |
| `host` | none | This bridge instance (`Host`), stamped on sessions and summaries. |
| `protocol_versions` | the current version | Protocol versions spoken, preferred first. |
| `hook_token` | none | Enables HTTP hook ingress and supplies its required `X-ABP-Token`. Without this option all `hook_http` requests return 401. |
| `hook_url` | none | Where the product receives hook requests. With a configured token, agents the bridge launches get the endpoint for that launch (`LaunchRequest.hooks`: the URL and `hook_token`); without it they start without per-launch hooks. |
| `home` | required | Home directory of the user the agents run as; adapters derive file locations from it. |
| `terminal_takeover` | false | The product identifies and attaches existing terminals and declares `bridge.terminal_takeover@1`. |
| `external_sessions` | `observe` | Hooks from sessions the product did not open: `observe` bridges them read-only, `ignore` drops them. |
| `installed_hooks` | every hook the agent requires | Hook events installed globally, by agent id. `SessionSpec.installed_hooks` overrides it per session. |
| `lifecycle` | none | Offer `bridge.lifecycle@1` for these agents (each with its installed version, why it is unavailable if it is, whether the product can supply `external_auth`, and its launch settings). The product carries out `launch` and `stop_agent`. |
| `import` | none | Offer `bridge.import@1` for these agents. The product lists directories and reads files when asked. |
| `extensions` | none | Extension methods (`_<ns>/<method>`) the product handles. Other extension methods answer -32601. |
| `strict_tested_only` | `false` | Refuse sessions of agent versions that are not tested, instead of bridging them read-only. |
| `ping_interval_ms` | 25 000 | Idle time after which the bridge pings a client. |
| `ping_timeout_ms` | 60 000 | Silence after which a client is closed. |
| `tail_turns` | 20 | Most turns in a snapshot by default. |
| `history_page_turns` | 20 | Turns per `session/history` page by default. |
| `max_item_text` | 64 KiB | Longest text of one bounded field, in bytes; a longer one keeps its start and its end. |
| `stale_after_ms` | 30 minutes | Evidence older than this marks the session state as possibly out of date, unless the agent's terminal still shows it. |
| `replay_max` | 500 | Most events replayed on a resume; more gives a snapshot. |
| `max_input_bytes` | 256 KiB | Largest input, all parts together. |
| `max_ext_bytes` | 16 KiB | Largest serialized `ext` of one call. |
| `input_retention` | 1000 | Inputs per session whose ids and states are remembered for idempotency. |
| `status_min_interval_ms` | 250 | Shortest interval between `session/status` notifications. |
| `idempotency_ttl_ms` | 10 minutes | How long idempotency keys are remembered. |
| `startup_timeout_ms` | off | For screen sources with `waitForPrompt`, hold prompts until the input box is ready after launch. Adapters can also verify each draft using the product's screen snapshots before submitting it. After this delay an unexplained wait sets `state.startup_blocked`. Recognized interactions restart the timer. |
| `delivery_timeout_ms` | 15 000 | An input without confirmation or acceptance within this interval becomes `unknown`. The wait from first acceptance and the [late confirmation window](protocol/input.md#delivery-and-idempotency) from the first `unknown` record each last up to 10 minutes or this interval if longer. A late match clears the input's own queue hold. |
| `queue_max` | 10 | Pending inputs the bridge holds per session. |
| `permission_hold` | `on` | Hold permission hooks for remote answers (the budget comes from the adapter). `off` makes every `hook_hold:` requirement fail. |
| `resize_policy` | `local_first` | Who decides the terminal size: the local window first, or the last client that acted (`controller`). |
| `history_page` | 500 | Raw records or events per store read while loading a session. |
| `rpc_timeout_ms` | 30 000 | How long a request to an agent may stay unanswered. |
| `transcript_poll_ms` | 2000 | How often session record files of live sessions are checked on `tick`; 0 turns polling off. |
| `read_chunk` | 65 536 | Bytes asked for per file read. |
| `max_frame_payload` | 16 MiB | Largest frame payload sent or accepted. |
| `terminal_high_water` | 1 MiB | Terminal bytes in flight to one client above which it skips output until it drains. |
| `terminal_replay_bytes` | 64 KiB | Recent terminal output kept for a picture replayed from output ([Terminal pictures](#terminal-pictures)). |
| `terminal_log` | `true` | Store each session's terminal output and sizes (`store_term`). With `false` nothing is stored and new raw records have no `term_seq`; clients see the terminal as before ([Storage](#storage)). |
| `local_input_hold_ms` | 1500 | How long a local keystroke holds the terminal for remote input and step machines. |
| `local_input_max_wait_ms` | 10 000 | How long a step machine waits for the local user before giving up with `local_input`. |
| `exit_timeout_ms` | 10 000 | How long a normal exit may take before the product is told to stop the process. |

## Terminal pictures

A client that attaches to a terminal, or catches up after it fell behind, gets a picture: a full reset, the modes the program set, then what redraws the screen ([terminal.md](protocol/terminal.md#the-picture-on-attach)). The product decides how it is drawn, with two options of `BridgeOptions`:

- `drawTerminal(session)`: the product's own picture, for a product that runs a full emulator for the terminal (a local window's, or a headless one). It returns everything that redraws the terminal on a freshly reset one: the scrollback, both screens, colors and styles, the cursor and the modes, at the output the product has given the bridge so far (it hands output to the bridge right after its emulator parsed it, so a picture and the output that follows it line up). The engine calls it synchronously, when it needs a picture; `undefined` falls back to `terminalPicture`.
- `terminalPicture`: `"screen"` (the default) redraws the latest screen snapshot without colors or scrollback, or replays recent output when there is no snapshot. `"replay"` replays recent output (at most `terminal_replay_bytes`) whenever there is some, for its colors and styles, and draws the screen snapshot only when there is none. Output replayed from the start reproduces the terminal; output cut at the limit starts at a line and can leave a full-screen program half drawn until it redraws.

## Session ids

Session ids are UUIDv7 strings from a generator the product injects: `Ids` in [`engine.ts`](../packages/bridge/src/engine.ts), a single `session()` method, passed to `BridgeEngine` as the `ids` option. ABP never generates random values. A session's id is separate from the agent's own session id (`native_id`), which may collide across hosts and change within one process.

- The engine calls the generator whenever it creates a session itself: `session/create`, a fork, `sessions/import`, and a hook from a session it does not know (with `external_sessions: observe`).
- Without a generator those requests fail with an internal error, and hooks from unknown sessions are answered but not bridged.
- Sessions the product opens itself get their id from the product (`SessionSpec.id`), from the same generator, and keep it across restarts.
- Every other id (turns, items, interactions, inputs) comes from a decoder or a client, or is derived deterministically.
