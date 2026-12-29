# Scope

ABP does two things:

1. **Translation**: it turns one agent session into the common model.
2. **Multiple clients**: it keeps every client connected to the same session consistent.

Everything else belongs to the product. At most, ABP gives the product a slot it carries verbatim (`ext`), or knowledge without policy (for example where an adapter's hooks are installed, or the method classification table that says which category each client method belongs to).

ABP only names facts it saw itself:

- operations it performed (create, resume, fork, rewind, …);
- the agent's native records (session record files, hooks, OSC 7501, the screen);
- results of the I/O the product does for it (working directory, host, terminal size, local keystrokes).

Information the product relays (who sent something, through which channel, for which task, derived from which session) goes into `ext`. ABP defines no fields for it, because it cannot check it and should not define those concepts for the product. The `ext` given to a write method is stored with the record that call produces and echoed back verbatim.

To place a feature that is not in the table, ask in order:

1. Does a single person on a single machine with a single client need it? Then it belongs to translation.
2. Do several clients connected to the same session need one shared rule to see the same result? Then it belongs to multiple clients.
3. Does it exist only because of several people, the management of several machines, several hubs, or product features (tasks, schedules, chat, memory, files)? Then it belongs to the product.

The aggregator is an ABP bridge in front of the bridges of several machines: it merges their session lists so that clients see one bridge. Merging, mirroring, hosting a machine's store and routing extension methods belong to ABP; which machines it covers, who may use them, and the database the hub keeps their data in belong to the product.

## Owners

| Owner | Meaning |
| --- | --- |
| phase 1 | Fully defined in the first contract. A feature that an agent cannot do stays in the contract: that agent does not declare the capability card, and the session lists the card in `withheld` with a reason such as `not_supported_by_agent`. |
| product | Belongs to the product; ABP does not handle it. Where the contract supports it (an `ext` slot, a stable field), the table says so. |
| out | Outside ABP's boundary, or impossible in meaning. |

## Features

| Feature | Owner | Where it lands and why |
| --- | --- | --- |
| session.adopt | phase 1 | `session.adopt@1`: once the process of an external session has exited, a terminal the product starts takes it over, keeping the same session id. For a running process the product may attach its terminal through `bridge.terminal_takeover@1` and keep the existing writer. |
| session.archive | phase 1 | `session/set_meta { archived }`, `archived_at`. Changes only ABP's summary table, and every client must agree on it. |
| session.auto_title | product | Generating a title calls a model, which is product I/O. A title the product generates goes in `Session.ext`, and the product's clients show it first. `title_source = "auto"` marks an initial title supplied at creation or taken from the first message. |
| session.cleanup | product | Reclaiming sessions is an operational choice of the product. |
| session.close | phase 1 | `session/close { mode: detach \| terminate }` in `bridge.lifecycle@1`. |
| session.create | phase 1 | `session/create` in `bridge.lifecycle@1`. The bridge outputs `launch`; the product starts the process. |
| session.delete | product | Deleting data is storage behavior. The product sends `forget_session`, and the session list sends `remove`. |
| session.floating | phase 1 | `Session.workspace` may be absent. |
| session.fork | phase 1 | `session.fork@1`, preview then confirm. Claude Code and Codex start another process with launch arguments; agy uses `/fork` in its TUI. |
| session.goal | phase 1 | A general mechanism: an entry with `key = goal` in `Session.extras`, set and cleared with `session/action` (`session.actions@1`). Declared by the agents that have it. |
| session.group | product | Grouping and ordering belong to the product. The contract keeps `workspace`, `host` and `parent` stable; the product's own grouping keys go in `Session.ext`. |
| session.handoff | product | The product assembles the context and sends it to another session. |
| session.history_scan | phase 1 | `bridge.import@1`: the adapter gives directory rules and a summary function (pure computation), and the product reads the files. An imported session is cold (no agent attached). |
| session.host | phase 1 | Optional `Session.host { id, name }`. |
| session.import | phase 1 | As session.history_scan: `sessions/import`. |
| session.list | phase 1 | `bridge.sessions@1`: `sessions/list`, `sessions/watch`, `sessions/changed`. |
| session.liveness | phase 1 | Part of `state.presence`; no separate method. |
| session.machine | product | Machine catalog, pairing, heartbeat and sleep belong to the product. The contract has only `host`; the aggregator's `hosts/list` reports only the state of its upstream connections. |
| session.meta | phase 1 | The fields of `Session`: workspace, configuration, times, source and so on. |
| session.multi_host | phase 1 | The `host` field plus globally unique UUIDv7 session ids. Combining several machines is the aggregator's job. |
| session.multi_machine | phase 1 | The aggregator, ABP in front of ABP: it combines the session lists of several machines and forwards session methods (`bridge.hosts@1`). A mirror kept per upstream answers read-only requests while that machine is offline. Extension methods are routed by `host` and `session`. |
| session.hosted_store | phase 1 | A machine that keeps no database: its bridge ships its writes from an outbox to the aggregator, which keeps its whole store (raw records and terminal logs included) and answers its sessions' reads, also while it is offline (`bridge.hosted_store@1`). The outbox and the hub's database are the product's. |
| session.pin | product | A list preference. |
| session.prompt_suggest | phase 1 | The ephemeral status `SessionStatus.suggestion`, read from the screen. Accepting it is sending a prompt. |
| session.rename | phase 1 | `session/set_meta { title }`. A title with `title_source = user` is not overwritten. |
| session.restart_resume | phase 1 | After a bridge restart, terminals that are still alive are reattached; sessions whose agent exited are marked `resumable` and continued with `session/resume`. |
| session.resume | phase 1 | `bridge.lifecycle@1`, keeping the same session id. |
| session.schedule | product | The product calls `session/prompt` on a schedule. `origin` is still `client`; who set the schedule and which scheduled job sent the input go in `ext`. |
| session.search | product | The product has the storage and the index. ABP keeps item ids stable and gives every item a `fallback`. |
| session.settle | product | A product marker. |
| session.sleep | product | Sleep policy belongs to the product. The contract has `presence = exited` and `resume`. |
| session.unread | product | Read state is per person and belongs to the product. |
| item.assistant_text | phase 1 | `agent_message { text, phase, delivery, questions }`. All three agents record it. |
| item.attachment | phase 1 | `user_message.attachments`, references only. Uploading belongs to the product. |
| item.cli_echo | phase 1 | Output of local commands is decoded into `notice { name: "command_output" }`. Clients do not parse the agent's tags. |
| item.command | phase 1 | `tool_call.kind = execute` with a `command` content block. |
| item.compaction | phase 1 | A `compaction` item. All three agents record compaction. |
| item.divider | phase 1 | `boundary` for clear, resume, fork and rewind. Purely visual separators are drawn by the client. |
| item.error | phase 1 | An `error` item; `ends_turn` defaults to true. |
| item.file_change | phase 1 | `tool_call.kind = edit` with a `diff` content block. When only a fragment is known, it carries the old and new text. |
| item.id | phase 1 | Item ids are derived from native ids and do not change on replay. |
| item.image | phase 1 | Attachments and `image` content blocks, references only. |
| item.parent | phase 1 | `Item.parent`; `Item.turn` is required. |
| item.plan | phase 1 | A `plan_document` item. For to-do lists see item.todo. |
| item.reasoning | phase 1 | `reasoning { text?, summary, redacted }`. Claude Code records a token count, and its progress notes as summaries; Codex and agy record a summary. |
| item.review | phase 1 | A general card item, `card { kind: "review" }` (an open enum). |
| item.subagent | phase 1 | `tool_call.kind = task` with `subagent`, the session index in `state.subagents` and nested items linked through `Item.parent`. |
| item.monitor, item.schedule | phase 1 | Stream events and scheduled prompts have distinct tool and background kinds. |
| item.system_event | phase 1 | `compaction`, `boundary`, `config_changed`, `notice`. |
| item.todo | phase 1 | `kind = todo` with a `todo` content block. On the session, `Session.todos` is always the latest list (`session.todos@1`). |
| item.tool_call | phase 1 | One normalized form: `kind`, `status`, `title` and content blocks. |
| item.usage | phase 1 | `Turn.usage`, `Session.context`, `Session.limits`. No item of its own. |
| item.user_message | phase 1 | `user_message { input_id, delivery, origin }`. Author and channel are put in the input's `ext` by the product and land in `Item.ext`. |
| item.web | phase 1 | `kind = fetch` or `web_search` with a `matches` content block. |
| stream.delta | phase 1 | The unnumbered notification `session/item_stream`, an optional capability. The terminal form does not produce it. |
| stream.truncate | phase 1 | The `Bounded` truncation marker. The original is fetched with `item/content` (`item.full_content@1`). |
| history.fold | phase 1 | `history.fold@1`: history pages folded by turn, expanded with `session/turn`. |
| history.paging | phase 1 | `tail_turns`, `has_more_before`, `session/history`, read from the Store's timeline projection. |
| input.attachment | phase 1 | `input.attachments@1`: images and files. The product uploads them and puts them where the agent can read them; the adapter turns them into the agent's own syntax. |
| input.delivery_receipt | phase 1 | `PendingInput`, `input_updated`. |
| input.draft_sync | product | Drafts stay in the client. |
| input.edit_resend | phase 1 | `session/rewind` confirmed with `resend`: rewind and resend in one step (`session.rewind@1`). |
| input.effort_switch | phase 1 | `session/set_config` (`session.config@1`), in the way that is safe for each agent. |
| input.interrupt | phase 1 | `session/interrupt { turn }`. |
| session.agent_message, session.background_stop | phase 1 | Direct child input and separately gated single-task and bulk command stops. |
| input.interrupt_queue | phase 1 | The agent sends queued messages or returns a draft on interrupt. The bridge reports verified returns to the caller. |
| input.mention | phase 1 | `input.mentions@1`: `InputPart.file`, which the adapter turns into `@path`. |
| input.mode_switch | phase 1 | `session/set_config`: cycle with Shift+Tab and confirm on the screen, or restart with launch arguments and resume. |
| input.model_switch | phase 1 | `session/set_config`, avoiding ways that write the agent's global default. |
| input.prompt | phase 1 | `session/prompt { input_id, parts, when_busy }`. |
| input.queue | phase 1 | `session.queue@1`; the agent queues busy prompts when its composer is available. Sending at once: `session.queue_edit@1`. |
| input.rewind | phase 1 | `session.rewind@1`, preview then confirm, driving the TUI's rewind picker. A rewind done by the user in the terminal starts a new epoch. |
| input.schedule | product | As session.schedule. |
| input.slash_command | phase 1 | `session.commands@1`: the command list and `session/command`. |
| input.steering | phase 1 | `session/steer`, with the parameter `joins`. |
| interaction.dialog | phase 1 | `interaction.dialog@1`, answered from a client. An option that writes the agent's configuration needs the client's explicit confirmation (`allow_persist`). |
| interaction.elicitation | phase 1 | `interaction.form@1`: form fields (a subset of field types), answered with `interaction/respond { values }`. |
| interaction.end_reason | phase 1 | `Resolution.outcome`, `by.route`, `default`. |
| interaction.hand_back | phase 1 | `interaction.release@1`: `interaction/release` hands the interaction back to the terminal, and a held hook answers "no decision" at once. |
| interaction.history | phase 1 | Interactions come with the snapshot and with history pages. |
| interaction.multi_device | phase 1 | The first answer wins. A late answer gets `already_resolved` with the resolution, and every client is told the interaction is closed. |
| interaction.permission | phase 1 | `permission`; options carry a `kind`. All three agents can be answered (by hook or by keys). |
| interaction.plan_approval | phase 1 | `interaction.plan_approval@1`, answered from a client (by keys; option 3 carries feedback text). |
| interaction.question | phase 1 | Several questions, single choice, multiple choice, free text, skipped questions. Claude Code prefers a held hook and falls back to keys on screen. Codex and agy use keys. |
| interaction.revoke | out | The answer has already gone to the agent, and none of the three agents can take one back. Impossible in meaning. |
| interaction.timeout | phase 1 | `expires_at` and `on_expire` are for display only. ABP never decides on its own. |
| interaction.undo | out | As interaction.revoke. |
| status.activity | phase 1 | The ephemeral notification `session/status`. |
| status.background | phase 1 | Active work and bounded recent completions in `state.background`. |
| session.background_wake | phase 1 | `Turn.wake` and a visible `background_event`. |
| status.background_work | phase 1 | The end of a turn is not the end of the work. |
| status.context_window | phase 1 | `Session.context`: from the session record for Codex, from the screen for agy, computed from usage for Claude Code. |
| status.cost | phase 1 | `TurnUsage.cost` holds only what the agent reports. A price the product estimates goes in `Turn.ext`. |
| status.goal | phase 1 | As session.goal. |
| status.liveness | phase 1 | `state.presence`, `fresh`. |
| status.rate_limit | phase 1 | `Session.limits`: from the session record for Codex, from the screen for agy. Claude Code does not expose it. |
| status.state | phase 1 | `presence`, `activity` and `turn` kept apart, `unknown` included. |
| status.unread | product | As session.unread. |
| status.usage_limit_continue | phase 1 | `error { name: usage_limit, resets_at }`. Continuing automatically when the limit resets belongs to the product. |
| terminal.attach | phase 1 | `session/subscribe { terminal: true }`, with an initial picture. |
| terminal.input | phase 1 | Frames of type 3. |
| terminal.input_arbitration | phase 1 | The local user goes first; dropped input is reported and never resent. |
| terminal.mirror | phase 1 | The terminal plane. |
| terminal.resize | phase 1 | The rules for who controls the size, `terminal/take_control`. |
| terminal.shell | phase 1 | A plain terminal without an agent: the built-in `shell` adapter, with only the terminal plane. Several clients attached to one shell need the shared input arbitration and size rules (question 2 above). |
| files.browse | product | File access belongs to the product. |
| files.diff | phase 1 | The diff of one edit is in its content block. A diff of the whole repository belongs to the product. |
| files.edit | product | File access belongs to the product. |
| files.follow | phase 1 | `tool_call.locations`. |
| files.preview | product | File access belongs to the product. |
| files.upload | product | Uploading belongs to the product. |
| git.checkpoint | product | File snapshots per turn are made by the product. |
| git.commit | product | git operations belong to the product. |
| git.status | product | The contract carries only `workspace.branch`. |
| git.worktree | product | The product manages worktrees. The contract has `workspace.worktree`. |
| sync.delivery_filter | phase 1 | `sync.filter@1`: a subscription can exclude item types. Filtered events are replaced by placeholders, so seqs stay continuous. |
| sync.idempotency | phase 1 | `input_id`, `idempotency_key`. |
| sync.model | phase 1 | A snapshot plus numbered events, `{epoch, seq}`. |
| sync.offline | product | An offline outbox belongs to the client. The contract only guarantees that `input_id` is idempotent. |
| sync.presence | product | Who is online belongs to the product. "Someone is typing in the terminal" is state shared by all clients: `SessionStatus.typing`. |
| sync.read_state | product | As session.unread. |
| sync.receipt | phase 1 | `input_updated`. |
| sync.reconnect | phase 1 | Missed events are replayed, or a new snapshot is sent; six reset reasons. |
| sync.shared_state | product | Sharing between people belongs to the product. Members, owners and per-person permissions are enforced by the product in front of ABP, using the method classification table; authorship goes in `ext`. |
| notify.push | product | Push notifications belong to the product. The signals that trigger them come from events. |
| notify.quick_answer | product | Answering from a notification belongs to the product. The contract guarantees that an interaction carries all its options and its `occurrence`. |
| notify.read_sync | product | As session.unread. |
| notify.rules | product | Notification rules belong to the product. |
| security.auth | phase 1 | The `auth` interaction, read-only. |
| security.device_key | product | Device keys belong to the product. |
| security.e2e | product | Encryption belongs to the product. Frames can be forwarded as opaque bytes. |
| security.hook_endpoint | phase 1 | The hook token and the check of record file paths. |
| security.pairing | product | Pairing belongs to the product. |
| security.relay_blind | product | Relays belong to the product. |
| security.revoke | product | Revocation belongs to the product. |
| security.scope | product | Authorization and interception belong to the product, in front of ABP, using the method classification table. ABP only exports the table; it does not enforce it. |
| security.scopes | product | As security.scope. |
| agent.a2a | phase 1 | Display: a message from another agent (a teammate, for example) written in the agent's native records is decoded as `user_message.origin = "agent"` with `from`. A message the product forwards between sessions is an ordinary `session/prompt` (`origin = "client"`) with its source in `ext`. Orchestration belongs to the product. |
| agent.automation | product | The product orchestrates with `session/prompt` and events. Source markers go in `ext`. |
| agent.extension | phase 1 | The `_<ns>` extension rules. |
| agent.orchestration | product | Orchestration (task ledger, delivery, reminders) belongs to the product. Which session or task a session was derived from goes in the `ext` of `session/create` and comes back in `Session.ext`. `Session.parent` is only for parent links in the agent's native records. |
| agent.parallel | phase 1 | Several sessions plus the session list. |
| agent.subagent_tree | phase 1 | `kind = task`, `Item.parent`, `Session.parent`. |
| config.accounts | product | Accounts belong to the product. |
| config.agent | phase 1 | Per-session settings through `session.config@1`; launch settings through the `config` of `session/create`. |
| config.hooks | phase 1 | The adapter provides install and uninstall plans; the product writes them once the user agrees. |
| config.mcp | product | The product configures MCP servers through launch arguments. |
| config.permissions | phase 1 | The permission mode is read and set through `session.config@1`. Editing the agent's rule files writes the user's configuration and belongs to the product. |
| config.plugins | product | Changing the agent's plugin configuration writes the user's configuration files, so it belongs to the product (once the user agrees). Commands and skills that plugins bring are shown through `session.commands@1`. |
| config.skills | phase 1 | With the command list of `session.commands@1` (`source: skill`). |
| browser.pane | product | An embedded browser is product UI and has nothing to do with bridging sessions. |
| debug.recording | phase 1 | Export to `raw.jsonl` and `term.cast`. |
| host.catalog | product | The machine catalog belongs to the product. The aggregator's `hosts/list` reports only the state of its upstream connections. |
| host.update | product | Upgrades belong to the product. |
| protocol.batch | phase 1 | JSON-RPC batches are forbidden. |
| protocol.capabilities | phase 1 | Capabilities at three levels (bridge, session, client), and `withheld`. |
| protocol.capability | phase 1 | Client-level capabilities; the bridge degrades per connection. |
| protocol.cursor | phase 1 | `{epoch, seq}`. |
| protocol.envelope | out | ABP stays with JSON-RPC 2.0 and defines no envelope of its own. |
| protocol.error | phase 1 | Coarse error codes plus `data.name`. |
| protocol.errors | phase 1 | As protocol.error: the table of error names. |
| protocol.extensions | phase 1 | `_<ns>/<method>`, `ext`. The `ext` of a write method is echoed verbatim. Through the aggregator, extension methods are routed by `host` and `session`. |
| protocol.idempotency | phase 1 | As sync.idempotency. |
| protocol.large_payload | phase 1 | `max_frame_payload`, paging by bytes. Attachments are uploaded by the product and do not travel in ABP frames. |
| protocol.liveness | phase 1 | `ping`. Managing connections beyond the heartbeat policy belongs to the product. |
| protocol.transport | product | Ports, WebSocket, relays and TLS belong to the product; ABP only defines the frames, which run over any ordered byte stream. |
| protocol.version | phase 1 | `initialize` negotiates the protocol version. |
| review.diff_comments | product | Review comments are sent as ordinary input. |

## Counts

| Owner | Features |
| --- | --- |
| phase 1 | 113 |
| product | 48 |
| out | 3 |
| total | 164 |
