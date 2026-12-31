# Conformance

Conformance tests are offline and deterministic: no network, no real agents, no wall clock. Their inputs are recorded fixtures, scripts and byte streams. `@agent-bridge/conformance` performs no I/O; it reads fixtures only through a `FixtureFs` the caller passes in. `bun test` runs every suite below in this repository.

## Suites

| Suite | Input | What it checks | Where |
| --- | --- | --- | --- |
| Capability suites | The adapter's `AgentScript`, run on a scripted `World` (bridge, store, files and clients in memory) | The behavior rules of each capability card, one test per rule. A case runs only when the adapter declares its card and the script has what the case needs; otherwise it is skipped with the reason. | `packages/conformance/src/capabilities/`; `capabilityCases(script)` gives the cases for one adapter |
| Decoder golden tests | A scenario's `raw.jsonl` | The decoded items equal `expected.items.jsonl`. Decoding the same records twice gives the same ids. The decoder's timers run as in the bridge: before each record it is ticked up to the record's time, deadline by deadline. | `runDecoderGolden()` in `packages/conformance/src/golden.ts` |
| Bridge replay | A scenario's `bridge.jsonl` | The engine's outputs are the ones recorded: it stores exactly `raw.jsonl`, ends with `expected.state.json`, and its terminal log exports to `term.cast`. Its writes to the agent (terminal bytes, hook replies, agent messages) equal `expected.writes.jsonl` byte for byte. | `runBridgeReplay()` in `packages/conformance/src/golden.ts` |
| Client cases | Byte streams from a bridge, in `spec/client-cases/` | After every step, three invariants hold: an input is neither lost nor duplicated; a resolved interaction never becomes pending again; the same events give the same state. Client engines in every language must pass every case. | `spec/client-cases/`, written by `tools/fixtures/client-cases.ts`; `runClientCase()` runs them on the TypeScript engine |
| Store suite | The product's `Store`, a fresh empty one per case (also one kept at an aggregator: `hostedStores({ hubStore })`) | The four storage rules (verbatim, ordered, append-only, range reads), plus the summary table overwritten by id and filtered, the timeline projection, events read per epoch, copies that do not change what is stored, batches (`writeBatch`) stored all or none; with thousands of records, turns and summaries (`volume`), and writes to many sessions at once. | `storeSuite(make, { volume })` in `packages/conformance/src/store-suite.ts`; `MemoryStore` is a reference store; the dev tool's SQLite store (`tools/dev/src/store/`) passes it on `bun:sqlite` and on `node:sqlite` |
| Protocol static checks | `@agent-bridge/protocol`, `spec/`, `schema/` | Every exported schema, and every method's parameters and result, every notification's and every capability's parameters, have a named, described JSON Schema. The check for unconstrained schemas follows schema-valued keywords. Literal values and examples may contain `true`. Every type a spec type table names or a spec links to has a file in `schema/`. Every card with parameters names their schema in `params_schema`, as `CAPABILITY_PARAMS` does, and lists only that schema's fields. | `packages/protocol/test/serde.test.ts`, `packages/conformance/test/repository.test.ts` |
| Adapter static checks | The adapter's `defineAgent` | A hooks file of an agent that only runs command hooks (Codex, agy) never gets an `http` entry; installing twice changes nothing; uninstalling leaves nothing. To come with the real adapters: every native record type appears in the adapter's exhaustive table of how each type is handled, so a new type fails the test; every dialog option that writes configuration is marked `persists`. | `hookConfigProblems()` in `packages/conformance/src/protocol-checks.ts` |

Capability suites use TypeScript. Echo has a hand-written script. Each real agent has a script driven by its recorded scenarios (`adapters/<agent>/test/script.ts`, built with the `ScriptKit` of `@agent-bridge/conformance`). Its methods play slices of the recordings into the `World`, with the native ids, record files and texts of each case. Cases are skipped when the adapter does not declare the card for the recorded version or the script lacks a required method. `adapters/<agent>/test/cases.json` keeps the expected outcomes and `packages/conformance/test/agent-scripts.test.ts` checks them. `agentScripts` loads fixtures through the file system and module loader the caller passes in. Each entry includes the `script` alongside its cases so the same recordings can exercise a launch through the trust dialog to the first delivery.

Echo and the fixture scripts read the most recent submitted prompt from the terminal writes. A carriage return inside a paste represents a newline, including the break before an `Attachment:` line. A carriage return at the end of a write submits the input or a preceding menu selection. `lastTyped` takes a `readonly string[]` with one entry per terminal write so it can distinguish those cases.

Client cases cover, among others: catching up by replay and by snapshot, the six reset reasons, events of another epoch not taken as duplicates, `session/item_stream` chunks dropped when their sequence numbers do not line up, the newer `rev` winning, late answers, and inputs in the `unknown` state never resent.

Behavior that does not depend on a particular agent has no recorded scenario:

- `ext` echo (including decoding again from raw records after a new epoch), `typing`, and the terminal rules of the built-in `shell` adapter are tested with echo, and with `shell` plus scripts.
- [Delivery and retry tests](../packages/conformance/test/retry.test.ts) advance the echo clock through the write timeout and late confirmation window. They check that a match four minutes after the write releases the queue, that the deadline respects a longer configured timeout and that identical text at expiry leaves the queue paused.
- [Aggregator heartbeat tests](../packages/conformance/test/aggregator-ping.test.ts) keep a bridge pushing summaries and session events past its receive timeout. They also check ping replies, silence, reconnecting with a ping in flight and a store link following its host's shorter interval across reconnects.
- The aggregator (`bridge.hosts@1`) is tested with several echo bridges: a `Hub` in `@agent-bridge/conformance` puts several `World`s behind one aggregator in memory, cuts them off and brings them back, and `hubCases()` (`packages/conformance/src/capabilities/hosts.ts`) checks the merged list and its stream, forwarding, events and cursors, terminal channels, hosts going away with and without a mirror, mirrors catching up, starting over and outliving the aggregator, extension routing and the capability union. `hubCases({ store })` runs them with the mirror on a product's store: the packages run them on `MemoryStore`, and the dev tool on its SQLite store, on `bun:sqlite` and on `node:sqlite`.
- Hosted stores (`bridge.hosted_store@1`) are tested with echo bridges whose stores are kept at an aggregator: `hostedStores()` gives `World`s a `ShippedStore` on an outbox in memory, shipping to an aggregator that keeps the data in a product's store, so the store suite runs through the store link and every capability case runs with the bridge's store at the aggregator (`packages/conformance/test/hosted-store.test.ts`); `hostedStoreCases({ store })` (`packages/conformance/src/capabilities/hosted.ts`) runs hubs with hosted hosts: disconnects in the middle of shipping, records shipped twice, batches split and stored together, the aggregator or the host restarting while the other is away, reads while the host is away, events pushed as they are stored. The dev tool runs them with the aggregator's store on SQLite, on `bun:sqlite` and on `node:sqlite`. Recording without decoding while a store cannot be read is in `packages/conformance/test/recording.test.ts`, the shipped store on its own in `shipped.test.ts`.
- Races between clients are covered by echo and scripts (see the note under the scenario table): `packages/conformance/src/capabilities/races.ts` (two clients prompting, answering, taking control or creating at once; retries with an `input_id` or an idempotency key; a client cut off and coming back with its cursor; an epoch change while a client is away).
- Restart recovery is covered by `packages/conformance/src/capabilities/restart.ts` on every agent's script: a new bridge on the same store and files (`World.restart`), the sessions opened again with their specs. With a product's `WorldStores` (`capabilityCases(script, { stores })`) a restart opens the store again: the dev tool's tests close its SQLite database file and open it with a new connection between the two bridges.

## Fixtures

Directory listings in a bridge replay are matched to outstanding requests for the recorded path. When replaying a recorded product restart with a newer decoder, successful store reads use the data and decoder version that the replay wrote before the restart. Turn pages for an epoch the replay created also come from its own projection. This keeps rewind and fork positions consistent when a change adds numbered events. Recorded responses still determine when each read completes.

For a complete, single client RPC frame, replay uses the preview token returned to that connection for the same session, operation, epoch and target turn. The bridge's `previewTargetKey` identifies the target for replay. Live confirmations require the exact token. A reply to a pending screen interaction uses the replay's id for the same session, rule and occurrence ordinal. These references include event or raw record numbers that can shift as the decoder changes. The recorded choice, input, timing and expected bytes written to the agent stay fixed.

The stored-fork upgrade fixture starts with a Claude Code fork last decoded by `claude-code/terminal@1.1.0`. Its epoch 1 head, first event and archived raw records are supplied by the fixture. Only that event carries the fork origin. The conformance test checks the requested event range and the first event written in epoch 2. A client then subscribes through the wire and reads the rebuilt projection, including both archived messages and a new prompt. The fixture stays with the conformance tests across agent recording updates. [Stored fork fixture](../packages/conformance/test/fixtures/claude-code/2.1.322/fork-decoder-upgrade/meta.json)

The [decoder upgrade tests](../packages/conformance/test/decoder-upgrade.test.ts) reattach a live terminal with a tested version and with a known untested version allowed to write. They check the first stored event, the client snapshot and summary, and a prompt reaching the terminal. A hosted store starts offline with the creation time only in the summary. Reconnection recovers the latest run and decodes a prompt recorded during the gap once. A damaged event page leaves the earlier pages' run and launch settings intact. A temporarily unreachable summary is retried, while a damaged summary produces a warning and lets the session open. Other cases cover a changed policy, explicit version, read-only terminal and cleared run.

The client sees `version_unknown` among the reasons for withholding `session.prompt@1` on a cold open, a different run without a reported version, or an observed external session. For a known untested version in range, the default policy withholds prompts with `untested_version`. Both cases report `agent.support = untested`.

Each recorded scenario is one directory:

```text
fixtures/<agent>/<version>/<scenario>/
  meta.json               agent, agent_version, source, description; optional cols, rows, home, hook_token, config, restarts, session
  raw.jsonl               raw records, one per line
  bridge.jsonl            bridge inputs as the product recorded them, one per line
  term.cast               the terminal plane, asciicast v2
  screens/                screen snapshots, *.json
  inputs.json             input script for step machine tests
  expected.items.jsonl    items the decoder must produce, one per line
  expected.state.json     session snapshot after replaying bridge.jsonl
  expected.writes.jsonl   what replaying bridge.jsonl writes to the agent, one output per line
```

`<agent>` is the adapter's agent id, `<version>` the agent version the scenario was recorded with, and `<scenario>` a name from the table below. [fixtures/README.md](../fixtures/README.md) describes how to record, scrub and run fixtures. Echo's fixtures are synthetic: `tools/fixtures/echo.ts` writes them by driving a bridge with scripted inputs. The real agents' fixtures are recorded with `bun run record` ([tools/dev/README.md](../tools/dev/README.md#recording-fixtures-bun-run-record)), which knows each agent only through its profile, `adapters/<agent>/test/record.ts`.

A bridge replay builds its engine from the fixture: `home` and `hook_token`, the bridge settings in `config` (a recording that let clients create sessions needs `lifecycle`, for example), a new engine on the same store at each position in `restarts` (the product restarted there), and the session named by `session` (default: the first one opened) as the one whose records are compared. A recorder builds its bridge the same way (`replayEngineOptions` in `@agent-bridge/conformance`), or the replay does not reproduce what it recorded. `cols` and `rows` say the size of the terminal it recorded in; a fixture-driven script opens its sessions at that size.

### Decoder excerpts

An excerpt contains just `meta.json`, `raw.jsonl` and `expected.items.jsonl`. The Claude Code 2.1.358 excerpts cover a multiline bracketed paste (`pasted-input`), two pastes surrounding an image (`pasted-image`), and two overlapping writes with the second delivered on the next turn (`prompt-and-steer`). The last also drives the bridge retry and `input/send_now` test in [delivery.test.ts](../adapters/claude-code/test/delivery.test.ts).

## Standard scenarios

These scenarios are recorded for Claude Code, Codex and agy, in their terminal form. A capability that depends on a scenario is declared for an agent only once that scenario is recorded and passes.

- ✅ recorded; ⚠️ recorded under conditions or in part, or not yet possible (the cell says which); ❌ cannot be recorded; — does not apply. The cells are what the recordings in `fixtures/` showed (each fixture's `meta.json` has its `notes`).
- What a client does goes through the bridge wherever the session offers the capability: the adapter's step machines carry it out (Claude Code since step 5, Codex since step 6). For an agent without them, the recordings do it at the terminal, as the step machine will do it, and the client's own request is recorded where the bridge already answers it.
- ★ marks the scenarios needed by features that are new in phase 1 with this contract.
- Permission scenarios are recorded with launch arguments that override the user's global allow rules, and only in a scratch directory.

| Scenario | New | What it records | Claude Code 2.1.358 | Codex 0.180.0 | agy 1.6.7 |
| --- | --- | --- | --- | --- | --- |
| `prompt-and-answer` |  | One ordinary turn: a prompt and an answer | ✅ | ✅ | ✅ |
| `tool-call` |  | The agent runs a command | ✅ | ✅ | ✅ |
| `file-edit` |  | The agent creates a file and changes it | ✅ new text and a structured patch | ✅ shell commands | ✅ new text and replacement fragments |
| `apply-patch` |  | One call modifying, moving, adding and deleting files, then an attempt to delete a binary file | — | ✅ four changes and a separate failed edit without text | — |
| `permission-allow` |  | A permission request a client allows (one recording answered by hook, one by keys) | ✅ a client: allow once through the held hook; then an option that does more (switch to auto mode) by keys | ✅ keys (`y`); only with `-a on-request -s read-only` and a prompt that asks to escalate (0.167 has no `untrusted`) | ✅ keys on the dialog (`1` once, `2` for this conversation); only in the default mode, reached with Shift+Tab after agy turned auto mode on |
| `permission-deny` |  | A permission request a client denies | ✅ a client denies with a reason through the held hook (the turn goes on) | ✅ Esc, which also interrupts (`Interrupt` hook) | ✅ `4` (No) interrupts the turn. A tool step records the denial without a `Stop` hook. The dialog cannot accept the client’s reason. |
| `permission-terminal-first` |  | Answered at the terminal first; the client's answer arrives late | ✅ the client's late answer: `already_resolved` | ✅ | ✅ |
| `permission-hold-expire` |  | The hook is held until its budget runs out, then the terminal dialog takes over | ✅ held 570 s, released with no decision; the client then answers by keys | ❌ | ❌ no permission hook |
| `question` |  | A question (single choice; where possible also multiple choice, several questions, free text) | ✅ a client through the held hook: single choice, several choices, two questions with free text | ⚠️ asynchronous questions take a new prompt, nested questions take a number at the terminal | ✅ one choice, several choices (toggled), two questions with free text (`Write-in...`) |
| `plan-approval` |  | Plan mode writes a plan and a client approves it (options 1 and 2 once each; check that the next mode is chosen at the same time) | ✅ a client by keys (options 2, then 1) | ✅ `Implement this plan?` menu at the end of a plan; `/plan` may first ask for a model and effort | ✅ the review panel (`/artifact`), `y`; agy then asks to review its walkthrough the same way |
| `steer-while-working` |  | Input added while the agent works | ✅ a client's `session/steer`, taken at the next tool boundary | ✅ Enter | ✅ Alt+M |
| `steer-long-tool` |  | Input added during a tool call longer than 15 seconds (check that acceptance allows a longer wait and that the item appears only when the input is merged) | ✅ a client's `session/steer` | ✅ | ✅ the input joins the running turn. The recorded command continues in the background after its 10 s wait and wakes a new turn when it finishes |
| `todo-update` |  | The agent updates its to-do list (confirm the record shape before settling `Session.todos`) | ⚠️ only with `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` (`TaskCreate`, `TaskUpdate`); `session.todos@1` only when the records show the tool, ABP does not set the variable (D49) | ⚠️ `update_plan` when available, covered by the capability script and unavailable in the recorded model | ✅ `update_steps`, checked off across three calls; `session.todos@1` once the records show the tool |
| `queue` |  | Another input sent while the agent works, delivered after the turn ends | ✅ a client's prompt held by the bridge during a turn without a tool call, sent after it | ✅ Tab | ✅ |
| `interrupt` |  | A running turn interrupted | ✅ a client's `session/interrupt` | ✅ | ✅ Esc, OSC `idle` and a `CANCELED` step without `Stop` |
| `interrupt-with-background` |  | Interrupted while a background task runs | ✅ a client's `session/interrupt` | ✅ | ✅ |
| `resume` |  | The same session continued after the agent exited | ✅ | ✅ | ✅ the first message waits until agy signed in (its hooks load then) |
| `compaction` |  | Manual compaction | ✅ | ✅ | ✅ |
| `clear` |  | The context cleared (the native id changes) | ✅ | ⚠️ no hook runs for the new thread | ✅ |
| `rewind` |  | One turn rewound in the TUI (the decoder reports the rewind, the bridge starts a new epoch) | ✅ the record shows nothing until the next message (see `edit-resend`) | ✅ hooks move to the new segment file | ✅ |
| `subagent` |  | The agent starts a sub-agent | ✅ | ✅ with gpt-6-luna low | ✅ its own conversation and file, followed from the call |
| `background-wake` |  | A background task ends and wakes a new turn | ✅ | ⚠️ a finished background terminal does not wake the agent | ✅ the task's message wakes a turn of the system |
| `usage-limit` |  | The usage limit is reached | ❌ not exposed | ⚠️ not reached on demand | ⚠️ not reached on demand |
| `error` |  | A tool fails; an API error too, where one can be triggered | ⚠️ a failing tool only | ⚠️ a failing tool only | ⚠️ a failing tool only |
| `startup-dialog` |  | The trust dialog on first entering a directory | ✅ | ✅ | ✅ |
| `external-session` |  | A session the user started is discovered, read-only | ✅ global hooks in its (isolated) settings | ✅ global hooks | ✅ global hooks |
| `local-typing` |  | Remote input is held back while someone types locally; also the screen with leftover text in the input box (`input_draft`) | ✅ | ✅ | ✅ |
| `session-end` |  | The agent exits | ✅ `/exit` | ✅ `/quit` | ✅ `/quit`, no hook |
| `untested-version` |  | A version outside the tested list; write capabilities are narrowed | ✅ the product reports `2.1.358-untested` | ✅ | ✅ |
| `create-session` | ★ | A client creates a session with a first input | ✅ the first input typed by the bridge once the agent is ready | ✅ as Claude Code | ✅ |
| `close-session` | ★ | Closing: `detach` and `terminate` once each (the keys for a normal exit) | ✅ `terminate` types `/exit` | ✅ | ✅ |
| `adopt-external` | ★ | A client takes over a session the user started, after it exits | ✅ adopted after its process exited, resumed under the bridge | ⚠️ as Claude Code | ✅ |
| `bridge-restart` | ★ | The product restarts: live terminals are reattached, exited sessions resumed | ✅ | ✅ | ✅ |
| `import-history` | ★ | Sessions already on the machine are imported, and one is decoded into a timeline when opened | ✅ one directory per project, classified as a directory and listed | ⚠️ one session skipped, none newly imported in this run | ✅ five conversations imported from the isolated home, with the directory name as the id |
| `set-mode` | ★ | The permission mode switched (once in place, once by restart and resume) | ✅ a client's `session/set_config` (Shift+Tab, confirmed by the status line); resume with `--permission-mode` | ✅ `/permissions` and resume with `-a` and `-s` | ✅ Shift+Tab; resume with `--mode` |
| `set-model` | ★ | The model switched; **check that the user's global configuration is unchanged** | ✅ a client's `session/set_config` restarts with `--model` (in place it would save the default); configuration unchanged | ✅ the client switched models in place with the picker, configuration unchanged | ✅ restart with `--model`; configuration unchanged |
| `set-effort` | ★ | The reasoning effort switched; check the global configuration the same way | ✅ a client's `session/set_config` through the `/model` picker's `s` (this session only); configuration unchanged | ✅ picker; configuration unchanged | ✅ restart with the model id of another effort; configuration unchanged |
| `slash-command` | ★ | A client runs `/compact` and other commands | ✅ a client's `session/command compact` | ✅ as Claude Code | ✅ |
| `commands-list` | ★ | The command list: built-in commands, skills, custom command files | ✅ `/` menu with a project command file | ✅ `/` menu with a live terminal and the `/ps` listing | ✅ the `/` menu shows five entries and 39 more. Filtering with `/hel` omits the workflow file |
| `attach-file` | ★ | An ordinary file with a space in its name | ✅ one `Attachment:` line, no file contents, client upload reference retained | ✅ as Claude Code | ✅ as Claude Code |
| `attach-image` | ★ | An input with one image | ✅ a client's prompt with an image the product stages; its path pasted alone becomes `[Image #1]` | ✅ as Claude Code | ✅ the pasted path is attached |
| `mention-file` | ★ | An input that refers to a file with `@` (check whether a completion menu opens) | ✅ a client's prompt with a file part (`@notes.txt`) | ✅ | ✅ |
| `rewind-remote` | ★ | A client rewinds one turn (preview, confirm; for Claude Code, once more with "restore code") | ✅ a client rewinds twice: the conversation only, then with the files (keep.txt back to the first turn's) | ✅ a client rewinds with files kept | ✅ `/rewind`; files stay (chat only) |
| `edit-resend` | ★ | Rewind, then send an edited input | ✅ a client's rewind with `resend` | ✅ a client's rewind with `resend` | ✅ |
| `fork` | ★ | Fork at the latest point; then try from an earlier turn | ✅ a client forks at the latest point, then from the first turn (the new process rewinds) | ✅ a client forks at the latest point (`codex fork`), then from the first turn (the new process rewinds); the fork shows the turns before the fork point, read from the original's files (D66) | ✅ `/fork` in a process resumed on the original; from the latest turn and the first |
| `plan-feedback` | ★ | At plan approval, the option that tells the agent what to change, with feedback | ✅ a client: the option that takes feedback, with the text | ✅ a client: `Tell Codex what to change` (`No, stay in Plan mode`, then the feedback as a message, the client's) | ✅ a client: `Tell agy what to change` (`n` in the review panel, Escape if it remains open while idle, then the client's feedback as a message) |
| `mcp-form` | ★ | A form request from an MCP server | ✅ a client's values typed into the form (its hook runs before the form, so it is not held) | ⚠️ one-time tool approval, then editable fields cancelled at the terminal | ⚠️ agy cancels the request without a form |
| `trust-dialog-remote` | ★ | The trust dialog of a new directory answered by a client (with `allow_persist`); also a directory trusted in advance | ✅ a client trusts it (`allow_persist`; refused without it) | ✅ a client trusts it with `allow_persist` | ✅ |
| `permission-edit` | ★ | Approval with changed arguments (the hook returns the changed arguments; Tab edits them in the dialog) | ✅ a client's `interaction/approve_edited` through the held hook (`updatedInput`); Tab only adds an instruction | ❌ | ❌ |
| `permission-release` | ★ | A held request handed back to the terminal and answered there | ✅ a client releases the held hook; answered at the terminal | — | — |
| `goal` | ★ | A goal set and cleared (first confirm the agent has goals) | ✅ a client's `set_goal` and `clear_goal` actions | ⚠️ 0.167.0–0.177.4 `/goal <objective>`, `/goal clear`; 0.179 and 0.180 disable goals in new chats and `/goal` selects a model for persistent mode, so the scenario is skipped | ❌ no goals |
| `review` | ★ | The review command, to see the shape of the records it produces | ✅ a client's `review` action | ✅ `/review` asks for a preset first | ❌ no review command |
| `prompt-suggestion` | ★ | The suggested prompt in the input box after a turn (read from the screen by its dim style) | ✅ with `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=1` for that launch (D51) | ❌ | ❌ |
| `local-command-output` | ★ | The output of a local command (for example `/cost`) | ✅ `/context` (`/cost` opens a panel and writes nothing to the record) | ✅ `/status` (account details scrubbed) | ✅ `/usage` |
| `large-output` | ★ | A very large tool output, and fetching the original | ✅ the record keeps 30 000 characters; the whole output is read from the file it saved | ✅ | ✅ agy cuts the output itself |

`usage-limit` and API errors cannot be triggered on demand. Decoder tests may use constructed records for them, but no capability that depends on them may be declared.

Several clients answering at once, late answers and not resending `unknown` inputs do not depend on a real agent; the echo adapter with scripts covers them.

## Background work and child agents

The [protocol tests](../packages/protocol/test/background.test.ts) check the wire types. The [bridge tests](../packages/conformance/test/background.test.ts) use synthetic observations to check counts, retention, wake propagation, direct addressing, capability narrowing and idempotency. They provide no evidence about an agent's terminal. The [capability cases](../packages/conformance/src/capabilities/background.ts) check the seven background cards through a subscribed client. For each scenario the adapter script plays the recording in two parts. `start` stops at the live work, before the change under test. `finish` supplies the outcome, including the response to a pending write when the case sends one. A declaration without a recording fails. Set `midTurnDelivery` when a notification can arrive during a foreground turn. The [suite tests](../packages/conformance/test/background-cases.test.ts) exercise the checks with synthetic data, including deliberate identity, routing and stop-scope errors.

For a recorded write the script identifies the command in `inputs.json` and the corresponding screen in `bridge.jsonl`. It starts with the preceding screen. Before each new frame it compares all terminal writes so far with the recorded actions, ignoring bracketed paste delimiters. It checks once more after the final frame. Individual stop selects the last eligible launch so an earlier sibling can expose a wrong selection or bulk cancellation.

For `session/agent_message` the case supplies its own text. The script substitutes that text in both the recorded screens and the child record. The case checks for it under the chosen child's launch item.

The seven cards have nine cases. The terminal scripts run the cases covered by their declarations and delivery modes. A skip in `cases.json` records the missing capability or condition. See [terminal support](../adapters/README.md#background-work-in-terminal-sessions) for the supported scopes.

| Recording profile | Additional observations |
| --- | --- |
| All three | `background-multiple` has two live shell commands at the first foreground stop. Each has its own completion. `subagent-parallel` and `subagent-nested` capture concurrent work and a grandchild. |
| Claude Code | `permission-subagent` records a refusal. The replay also closes the session before that refusal to check cancellation of the child request. `steer-with-image` sends a queued message with text and a PNG through `input/send_now` while a foreground tool runs. It checks the steer, its image reference and the empty queue. `subagent-message` includes the task view, a queued message and a follow-up after completion. The monitor series, shell failure, mid-turn delivery, recent results and separate stop scenarios include the terminal inputs and outcomes. |
| Codex | `subagent-message` records the parent's relay and the direct queue refusal. `permission-subagent` follows the request into the child and cancels it. `permission-subagent-allow` grants it once from the parent. Background terminals provide output and bulk stop, with no wake on completion. |
| agy | `subagent-resume` uses a second process only on a completed child in the isolated lab. The restart and settings change rule it out for directing live work. `permission-subagent-allow` checks the parent's shortcut. The schedule series captures timed delivery and both cancellation paths. Sub-agents have no `ask_question` tool from 1.6.0, so `question-subagent` is skipped and its 1.5.32 recording stays as a legacy regression sample in the adapter tests. The shared CLI server flags `--server` and `--no-server` do not affect the terminal launch. |

Use the following evidence to verify each declaration.

| Scenarios | Evidence required |
| --- | --- |
| `subagent`, `subagent-parallel`, `subagent-nested` | Parallel children, repeated names, stable ids and a grandchild linked to its direct parent. Check depth when provided. A child still running after its parent turn stays in the session index with no history loaded. |
| `subagent-message` | Direct delivery to the chosen child, a message queued while running and a subsequent delivery under the same id. A parent-model relay cannot qualify. |
| `permission-subagent` | The same interaction and occurrence in parent and child views. A hook supplies the child id or the screen is unambiguous. Ambiguity leaves ownership absent. |
| `question-subagent` | Replay the child's question both before and after the parent turn completes. In both orders the question must stay pending until the recorded answer. Check the events because the final snapshot alone can hide an earlier cancellation. |
| `subagent-cancelled` | Distinguish permission denial from the later explicit cancellation naming that child. The child ends without creating a second wake for the same notification. |
| `subagent-background` | A child returns while its shell and monitor are still running. Match each queued completion to its own launch before the agent removes it for delivery to the child. Keep the outer command running. |
| `background-multiple`, `background-output`, `background-failure`, `background-settled` | Match task and tool item ids without requiring command text, observe activity by list membership and check terminal states, handle unavailable output, preserve exit codes and bound recent results. |
| `background-large-output` | agy wraps the command result in a truncation notice. Verify that the preview alone supplies the exit code and last line, the task leaves the running list and its tool call ends with the same failure. |
| `background-wake`, `background-wake-mid-turn` | An idle delivery starts a system turn with a visible event. Match the wake kind and compare task ids when both are present. A mid-turn delivery produces just the event. Where completion cannot wake a turn, verify that no new turn was created. |
| `subagent-interrupt`, `subagent-kill` | A parent model can interrupt a child. This alone does not establish direct stop. |
| `background-id-probe` | Give `/tasks` the oldest native id. Check the selected first row against launch order. The argument does not select that id. |
| `background-truncated` | Stop the middle of three identical clipped rows from the list and confirm the killed id and restored prompt. |
| `background-identical` | Two identical terminal commands have distinct execution ids. Only an explicit bulk stop is supported. The transcript completions can precede the acknowledgement in the same terminal frame. |
| `background-terminate` | Close a session with two active tasks using `session/close`. Check the actual terminal writes and the cancellation evidence for both ids. |
| `subagent-stop`, `background-stop`, `background-stop-all` | Verify exact target, changed statuses and unaffected work. Exercise single and bulk scopes separately. |
| `monitor-start`, `monitor-event`, `monitor-stop`, `monitor-expire` | Visible deliveries update the count and last event. Expiry and cancellation settle the monitor. |
| `schedule-identical`, `schedule-parallel` | Three cron rows share the same summary. Match the middle cancellation and the newest cancellation to the native tool step even when the displayed times coincide. |
| `schedule-timer`, `schedule-cron`, `schedule-cancel` | Check the prompt and next delivery. A one-shot ends after delivery, a recurring schedule continues and cancellation ends it. |
