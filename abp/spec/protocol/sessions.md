# Sessions

A session is one agent session that a bridge makes available to any number of clients. In the terminal form it follows the terminal, not the agent's own session id. This document describes the `Session` object, the session list and its change notifications, the methods that create, resume, close, adopt and import sessions, the state model, which state lives in the snapshot and which is transient, how `SessionPatch` updates a session, how sessions recover after a bridge restart, and how an aggregator makes several bridges look like one.

Related: [wire.md](wire.md) · [timeline.md](timeline.md) · [sync.md](sync.md) · [input.md](input.md) · [interactions.md](interactions.md) · [terminal.md](terminal.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## What a session is

- One ABP session is one bridged agent session. In the terminal form it follows the **terminal**. When the agent's own id changes inside one terminal process (`/clear`, a resume or fork inside the process), it is still the same ABP session; the timeline gets a `boundary` item ([timeline.md](timeline.md#item-types)).
- A plain terminal without an agent is a session too. `session/create { agent: "shell" }` starts one through the built-in `shell` adapter. It is listed like any other session, and the terminal plane's rules apply to it (initial picture, back-pressure, local user first, size; see [terminal.md](terminal.md)). It has no turns, items or interactions. It declares only `terminal.view@1` and `terminal.input@1`; every semantic capability is in `withheld` with `not_supported_by_agent`. Clients decide what to show from the capabilities (a session without semantic capabilities gets only a terminal view), never from `agent.id`.

## The session object

The type is `Session` ([`schema/Session.json`](../../schema/Session.json)). The fields below need a rule; the schema describes the rest.

| Field | Set by | Rule |
| --- | --- | --- |
| `id` | The bridge, with the generator the product injects | UUIDv7. Never the agent's own id, also for external and imported sessions ([wire.md](wire.md#ids)). |
| `host` | The product | The bridge instance the session lives on (`Host`). A host is a bridge instance, not a machine: one machine may run several (one per system account, for example). `host.id` is globally unique, because clients merge lists from several aggregators, and stays the same when the same bridge instance restarts. Products with a single bridge may leave it out. |
| `agent` | The adapter | `AgentInfo`: the adapter's agent id (`claude-code`), a display name, the version the agent reports, and `support` (`supported`, `untested`, `unsupported`; unknown values count as `untested`; see [versioning.md](../versioning.md#agent-versions)). For display only. |
| `source` | The product, when it opens the session | How the bridge reaches the agent. It never changes during the session. `terminal` is the only form specified. The other known values (`sdk`, `app-server`, `acp`, `runtime`) are reserved for structured forms and are not specified yet. |
| `native` | The adapter's decoder, from hooks and records | `NativeRef`, the agent's own session id. It may arrive late and may change; earlier ids are kept in `previous`, oldest first. See [Native ids](#native-ids). |
| `workspace` | The product | `Workspace`, the agent's working directory or code checkout. See [Workspaces](#workspaces). |
| `title`, `title_source` | The adapter, the bridge or the user | A `user` title set at creation or with `session/set_meta` takes precedence over `agent` (the agent's own session name), `auto` (supplied at creation or taken from the first message) and `terminal` (the terminal title). Unknown values count as `auto`. A title the product generates (with a model, for example) goes into `Session.ext`, and the product's clients show it first. |
| `origin` | The bridge | How the session came to be: `kind` is `new`, `resume` (continues another session), `fork`, `external` (started outside the product and discovered) or `imported` (from the agent's history on this machine); unknown values count as `new`. `from_session` names the source of a resume or fork, `from_item` the fork point. A fork's timeline starts with the turns up to the fork point, decoded from the agent's own records (the history it copied, or the original's files its file refers to); its own turns follow. |
| `parent` | The adapter's decoder | Only a parent that the agent's own records state: a sub-agent bridged as a session of its own, a teammate. A session that a product spawns for an orchestration is a plain create for ABP; that relation goes into the `ext` of `session/create`. |
| `run` | The bridge | The agent process (or connection) currently bridged. `id` is the product's terminal id or one the bridge derives; a new process gets a new id. `writable` says whether the bridge can type into it. Absent when no process is bridged. |
| `state` | The bridge, from the adapter's evidence | `SessionState`, see [The state model](#the-state-model). |
| `config` | The adapter | Current settings (model, effort, permission mode, …), `session.config@1` ([input.md](input.md)). |
| `context`, `limits` | The adapter | Context window use and usage limit windows ([timeline.md](timeline.md#usage-context-and-limits)). |
| `todos` | The adapter's decoder | The latest to-do list, whatever history is paged in, `session.todos@1` ([timeline.md](timeline.md#to-dos-and-plans)). |
| `commands`, `actions`, `extras` | The adapter | Slash commands (`session.commands@1`), agent actions (`session.actions@1`) and agent state worth showing, such as a goal ([input.md](input.md)). |
| `resumable` | The bridge | The session can be resumed with `session/resume` after its process ended (`bridge.lifecycle@1`). |
| `queue_paused` | The bridge | The bridge's input queue is paused; `input_id` identifies a retryable failure or uncertain send holding the queue. Resume with `input/resume` or wait for a late confirmation. `reason` is `send_failed`, `delivery_unknown` or `exited` (open) ([input.md](input.md)). |
| `capabilities` | The bridge | The session capabilities in effect. Always within what the adapter declares: a session may narrow them, never widen them. The map is replaced whole when it changes. |
| `withheld` | The bridge | Capabilities the session does not offer, each with `reasons` (open: `not_supported_by_agent`, `version_unknown`, `untested_version`, `unsupported_version`, `hook_missing`, `no_screen`, `read_only_terminal`, `external_session`, `condition_failed`, …) and an optional `message` for people ("available once the hook is installed"). |
| `updated_at` | The bridge | The last change of the session object. |
| `last_activity_at` | The bridge | The last activity with content (a new item, a turn change); lists sort by it. It equals `created_at` until there is any. |
| `archived_at` | The bridge | When the session was archived with `session/set_meta`. Absent means not archived. |
| `ext` | `session/create`, `session/fork`, `session/set_meta` | Extension data, merged by namespace key ([overview.md](../overview.md#ext-stored-verbatim)). |

### Native ids

`NativeRef.confidence` says how sure the bridge is about the agent's own id (unknown values count as `inferred`):

| Value | Meaning |
| --- | --- |
| `assigned` | The product chose the id at launch (Claude Code's `--session-id`); no record has shown it yet. |
| `confirmed` | A hook or a session record showed the id, and it matches this terminal (the hook request carries the `X-ABP-Session` header). |
| `inferred` | Guessed from directories and times. It may be wrong. |

Claude Code can be given an id at launch: `assigned`, then `confirmed` with the first hook. Codex and agy report their id in a hook after the first message, so it is `confirmed` at once. An external session that was found only by scanning directories, without hooks, is `inferred`.

### Workspaces

`workspace` is the agent's working directory or code checkout (repository, branch, worktree, subdirectory), in the agent's own sense of the word. It is not a tenant or a team; product units like these go into `Session.ext`.

- Paths never go on the wire. The product gives `workspace.id`: it is opaque and stable, for example a digest of the repository root and the host. It is not the path itself.
- `name` and `repo.name` are for display. A product's own project name goes into `Session.ext`.
- `repo.identity` identifies the repository without a path (a digest of the remote, for example), so that different checkouts of one repository can be grouped.
- `subdir` is the agent's working directory relative to the repository root, such as `packages/api`. It is absent at the root.
- All three agents report their working directory in their hooks. Claude Code's session records carry the branch on every line; for the others the product looks up git itself and passes the result as session facts.

## The session list

`bridge.sessions@1` ([card](../capabilities/bridge.sessions@1.yaml)) gives clients the list of sessions and pushes changes to it.

- `sessions/list` is a plain query. It returns one page of `SessionSummary` rows, newest `last_activity_at` first, and does not affect pushes. Parameters: `host`, `workspace` (a workspace id), `archived` (`active`, the default, `archived` or `all`), `before` (a page token) and `limit` (default 50, at most 500). The result, `SessionsListResult` ([`schema/SessionsListResult.json`](../../schema/SessionsListResult.json)), has `sessions`, `next` (the token for the next page, when there is one) and `cursor` (the position of the list stream when the page was read).
- `sessions/watch { watch, after? }` turns pushes on or off for this connection. Pushes are not filtered: a client filters them for its own view. The result is `{ cursor, reset }`. The bridge keeps no backlog of list changes: when `after` is given and is not the current position, `reset` is true and the client lists again.
- `sessions/changed` ([`schema/SessionsChanged.json`](../../schema/SessionsChanged.json)) goes only to connections that watch. It has the `cursor` of the change, `upsert` (sessions that appeared or changed, as whole summaries, idempotent by id) and `remove` (sessions the product deleted).

Rules:

- The list has its own stream, separate from each session's events, with its own `{epoch, seq}`. The epoch changes when the bridge restarts. Pushes are not filtered per connection, so `seq` is consecutive on every connection. A client that sees `seq` skip or the epoch change lists again and watches again.
- Paging and changing the filter (to look at archived sessions, for example) use only `sessions/list`. They do not affect pushes.
- A row missing from a page does not mean the session is gone. Only `remove` means it was deleted: the product deleted its data and told the bridge (`forget_session`).
- Listing never opens a session's history. Summaries of cold sessions come from the store's summary table. The bridge keeps the summaries of live sessions in memory, writes them back to the table when they change and sends `sessions/changed`, at most once per 250 ms per session.

`SessionSummary` ([`schema/SessionSummary.json`](../../schema/SessionSummary.json)) repeats the session's display fields. These need a rule:

- `model`: the current value of the config option whose category is `model`.
- `state`: the session's `state`, unchanged.
- `pending_interactions`: interactions waiting for an answer (what "needs you").
- `pending_inputs`: inputs the bridge holds that are not over.
- `title`, `title_source`: the same title as in the session. For an unnamed session the bridge takes the first nonblank line of the first user message with text, up to 80 Unicode code points (`auto`). Later prompts only change the preview. An agent name for the session replaces the prompt or a previous agent title (`agent`). A user title takes precedence over both.
- `last_turn`: a preview of the last turn, so a list needs no history: its `status`, `ended_at`, and the start of the user input (`prompt`) and of the last agent text (`reply`), at most 280 characters each.
- `read_only`: true when the session has none of the capabilities that write to the agent (the input, queue, rewind, fork, config, command and action capabilities, `input.*`, the answering `interaction.*` capabilities and `terminal.input@1`; `session.meta@1` does not count). Typical causes are an external session, an untested agent version and a read-only terminal. It describes the agent side only, never a connection.
- `close`, `exit`: the terminate request of the last run and how its process ended, until the next run starts.
- `ext`: the session's `Session.ext`, unchanged, so lists can read product metadata without subscribing to each session.

```json
{
  "jsonrpc": "2.0",
  "method": "sessions/changed",
  "params": {
    "cursor": { "epoch": 2, "seq": 42 },
    "upsert": [
      {
        "id": "0193a5c2-7d1e-7c3b-9f2a-5b6c7d8e9f01",
        "agent": { "id": "claude-code", "name": "Claude Code", "version": "2.1.0", "support": "supported" },
        "source": "terminal",
        "workspace": { "id": "ws-1c9e", "name": "atrium", "branch": "main" },
        "title": "Fix the flaky upload test",
        "title_source": "auto",
        "model": "opus",
        "state": { "presence": "live", "activity": "working", "turn": "t-3", "since": "2026-11-30T10:02:11.120Z", "fresh": true, "evidence": "hook" },
        "pending_interactions": 0,
        "pending_inputs": 1,
        "last_turn": { "status": "running", "prompt": "Run the upload tests again" },
        "read_only": false,
        "created_at": "2026-11-30T09:40:00.000Z",
        "updated_at": "2026-11-30T10:02:11.120Z",
        "last_activity_at": "2026-11-30T10:02:11.120Z"
      }
    ],
    "remove": ["0193a5b0-1f2e-7a4b-8c5d-6e7f8091a2b3"]
  }
}
```

## Session methods

| Method | Capability | What it does |
| --- | --- | --- |
| `sessions/list`, `sessions/watch` | `bridge.sessions@1` | [The session list](#the-session-list) |
| `session/subscribe`, `session/unsubscribe`, `session/history`, `session/turn` | none; `session/turn` needs `history.fold@1` | Receive a session and page its history ([sync.md](sync.md)) |
| `session/set_meta` | `session.meta@1` | Change ABP's title, archive mark and `Session.ext`; never the agent's own session |
| `session/create` | `bridge.lifecycle@1` | Start a new session: the bridge outputs `launch`, the product starts the process |
| `session/resume` | `bridge.lifecycle@1` | Continue an exited session with a new `run`, **keeping the same session id** |
| `session/close` | `bridge.lifecycle@1` | `detach` (stop bridging, the process stays) or `terminate` (end the process) |
| `session/adopt` | `session.adopt@1` | Take over an external session whose process ended, so that it becomes writable |
| `sessions/import` | `bridge.import@1` | Import the agents' existing sessions on this machine |
| `session/fork` | `session.fork@1` | Fork, with a preview first; the new session's timeline starts with the turns up to the fork point ([input.md](input.md)) |
| Deleting | the product | The product deletes the data and sends `forget_session`; the list sends `remove` |
| Searching | the product | The product has the storage and the index; ABP guarantees that every item has `fallback` text |

The parameters are in `Command` ([`schema/Command.json`](../../schema/Command.json)); `session/create` also has its own type, `CreateParams`. The capability cards are [`session.meta@1`](../capabilities/session.meta@1.yaml), [`bridge.lifecycle@1`](../capabilities/bridge.lifecycle@1.yaml), [`session.adopt@1`](../capabilities/session.adopt@1.yaml) and [`bridge.import@1`](../capabilities/bridge.import@1.yaml).

**One writer.** One native session has one writer. `session/resume` and `session/adopt` act only once the native session's process has exited; while it runs they answer `already_live`.

### `session/set_meta`

Parameters: `session`, `title`, `archived`, `ext`, `idempotency_key`. The result is `{}`; the change reaches everyone through `session_updated` and `sessions/changed`.

- `title` sets the title and `title_source: "user"`. No other source replaces it after that. `null` drops the user's title and leaves the session without one: an earlier title from another source is not restored; the next title the agent or the bridge gives is taken.
- `archived: true` sets `archived_at` (an archived session keeps its first `archived_at`); `false` clears it. `sessions/list` leaves archived sessions out unless asked.
- `ext` is merged into `Session.ext` by namespace key; a `null` value removes the key. It is the one place where several writers share an `ext` ([overview.md](../overview.md#update-semantics)). An `ext` larger than `max_ext_bytes` fails with `invalid_params`. The merged `ext` is also carried in `SessionSummary.ext`.
- Only ABP's data changes. The agent's own session keeps its name.
- Changes made with `session/set_meta`, the initial title and its source from `session/create` and initial `Session.ext` from `session/create` or `session/fork` are recorded as `meta` raw records so they survive re-decoding into a new epoch.

### `session/create`

`CreateParams` ([`schema/CreateParams.json`](../../schema/CreateParams.json)):

- `agent`: an agent id from the `agents` of the `bridge.lifecycle@1` parameters.
- `host`: through an aggregator, which bridge creates the session. On a bridge itself it is absent or this bridge's host id.
- `workspace`: a workspace id; the product resolves it to a directory. When absent, the product decides (a scratch directory, for example).
- `form`: `terminal`, the only form.
- `title` supplies an optional initial title. By default it is automatic, so an agent title or a user rename can replace it.
- `title_source` can be `auto` or `user`. With `user`, the session has a user title from `starting` onward, with the same precedence as a title set through `session/set_meta`. Missing or unknown sources count as `auto`. Without `title` the bridge ignores this field.
- `config`: launch settings by option id (`model`, `effort`, `mode`, …), with values from the launch `ConfigOption`s in the capability parameters.
- `first_input`: a `FirstInput` (`input_id`, `parts`, its own `ext`), handled like `session/prompt` once the agent is ready. Codex in the terminal form creates its thread only with a first message.
- `ext`: becomes the new session's `Session.ext` and goes to the product with `launch`. Orchestration relations and requesters go here.
- `idempotency_key`: required. Retrying with the same key joins a pending launch or returns the same successfully started session.

The result is `{ session, first_input? }`, the latter an `InputReceipt` ([input.md](input.md)). The session appears in the list at once, with `presence: "starting"`. The call itself waits for the product to confirm startup.

The parameters of `bridge.lifecycle@1` are `LifecycleParams` ([`schema/LifecycleParams.json`](../../schema/LifecycleParams.json)): the agents a session can be created for, each with its `id`, `name`, launch `config` options, the `version` installed on this machine (as the product found out), `support` (as in `AgentInfo`), and `unavailable` with `reasons` (open, the same style as `withheld`: `not_installed`, `hook_missing`, `auth_required`, …) and a `message` when a session cannot be created right now. The parameters of `bridge.import@1` are `ImportParams` ([`schema/ImportParams.json`](../../schema/ImportParams.json)), `{ agents }`: the agents whose history can be imported.

How a terminal session starts:

1. The bridge records the session (`starting`) and outputs `launch` with the session, the adapter's launch request and spec, the workspace id and the call's `ext`. The adapter builds the command line: Claude Code gets `--session-id`, Codex gets `--no-daemon` and its configuration flags, agy gets `--model`, `--mode` and so on.
2. The product starts the PTY and answers `launch_result`. When that fails, the call returns `launch_failed`, the session becomes `exited`, and the first input fails with the same name. This definite failure releases the key for a new attempt without replaying a pending launch.
3. Dialogs that block startup (trust this folder, review hooks) appear as `dialog` interactions, which clients can answer with `interaction.dialog@1`. An option that writes configuration needs explicit confirmation ([interactions.md](interactions.md)).
4. While the terminal redraws after a startup dialog, `first_input` stays queued even if the dialog is resolved and the agent reports idle. Once the input box is ready, the bridge sends `first_input`. From then on the session is like any other.

### `session/resume`

Parameters: `session`, `config`, `first_input`, `ext`, `idempotency_key` (required).

- The process must not be running (`presence` is neither `live` nor `starting`), and the session must be `resumable`: an exited session whose agent id is known, or an imported one. It keeps its id and gets a new `run`.
- `config` changes launch settings for the new process; this is how a setting that applies only on restart changes ([input.md](input.md)). A restart for `session/set_config` passes the changed setting with the current values of the other `restart` settings.
- When `config.mode` is omitted, the bridge passes the current value of the `mode` option from `Session.config` if known. A successful resume with an explicit mode updates the session. An agent report takes precedence over the launch value.
- `ext` goes to the product with `launch`.
- While the process still runs: `already_live`. When the session is not resumable, or the agent's own session cannot be found: `not_resumable`.
- The result is `{ session, first_input? }`.

### `session/close`

Parameters: `session`, `mode`, `ext`, `idempotency_key`. The result is `{}`. Accepting `terminate` records `close = { at, ext? }` in the session and its summary until the next run starts.

- `detach` stops bridging and leaves the process alone. The terminal is closed for clients, held hooks are released without a decision, `run` is cleared and `presence` becomes `detached`.
- `terminate` ends the process. It needs a live process (`not_live` otherwise). The adapter's exit steps end the agent the normal way, after the current turn ended or was interrupted (Claude Code types `/exit`, for example). When they fail, when the terminal is not writable, or when they take longer than `exit_timeout_ms` (default 10 s), the bridge outputs `stop_agent` and the product ends the process.

### `session/adopt`

Parameters: `session`, `ext`, `idempotency_key` (required).

- Only for external sessions (`origin.kind: "external"`), which are read-only while someone else's process runs them; any other session gets `invalid_target`. It also needs `bridge.lifecycle@1`, because the product starts the new process.
- While the external process runs, or while the bridge cannot tell (`presence: "unknown"`): `already_live`. The product may separately attach the running agent's terminal through [bridge.terminal_takeover@1](../capabilities/bridge.terminal_takeover@1.yaml).
- Once it has exited, adopting works like `session/resume`. The product starts a new run with the same session id and the permission mode from `Session.config` if known. After that the session is writable.
- While observed, the session's agent version is unknown to the bridge (`agent.support: "untested"`). Withheld writes include the reason `version_unknown`. The adopted run uses the installed version listed in `bridge.lifecycle@1`'s `agents`, and the bridge resolves the session's capabilities for that version.
- `ext` goes to the product with `launch`. The result is `{ session }`.

### `sessions/import`

Parameters: `host` (through an aggregator: which bridge), `agent` (only this agent; default all), `since` (only sessions with activity after this time), `limit` (default 200, at most 10 000). The result is `{ imported, skipped }`.

- Imported sessions appear in the list as cold sessions: `presence: "detached"`, `origin.kind: "imported"`.
- Their native records are read into raw records and decoded only when a session is opened for the first time.
- Sessions that can be resumed are marked `resumable`.

## The state model

`SessionState` ([`schema/SessionState.json`](../../schema/SessionState.json)) keeps three things apart: whether the agent is there (`presence`), what it does in the foreground (`activity`), and the running turn (`turn`).

A live terminal session can additionally report `startup_blocked: true` while waiting for its first prompt past the configured deadline. Offer to open the terminal. Pending prompts stay queued. The flag clears when the prompt appears, work starts, an interaction takes over, or the process ends. Reattaching to a working agent with queued prompts does not trigger a startup warning.

| `presence` | Meaning |
| --- | --- |
| `starting` | Started, not ready for input yet. Decided only from real signals, never from a timer. |
| `live` | The process runs and the bridge reaches its terminal or connection. |
| `detached` | The bridge has no live source: a cold or imported session, read-only history, a session that was detached with `session/close`. |
| `exited` | The process ended. It may be resumed later. |
| `unknown` | Cannot be told (an external session whose hooks have been silent for a long time, for example). Unknown values count as `unknown`. |

| `activity` | Meaning |
| --- | --- |
| `idle` | The foreground is idle, waiting for user input. |
| `working` | The foreground runs a turn. |
| `waiting` | An interaction blocks the agent; `waiting_on` says which kind ([interactions.md](interactions.md)). |
| `unknown` | The bridge cannot see what the agent does (no hooks, no OSC 7501, a screen it does not recognize, or evidence that is too old). Unknown values count as `unknown`. |

The other fields:

- `turn`: the running turn; absent when none runs.
- `background` tracks [background work](#background-work) independently of the current turn.
- `subagents` is the [session-wide child index](#sub-agent-index). It remains available with no history loaded.
- `since`: when `activity` last changed, stamped by the bridge.
- `fresh`: recent evidence backs the state. False means the state may be out of date, and clients say so.
- `evidence`: what the current `activity` rests on: `hook`, `osc`, `screen`, `transcript` (strongest first), `process`, or `input` (an input the bridge itself just sent). Open.
- `error`: the error that stopped the agent (a usage limit, for example), with `name`, `message`, and the reset time as `resets_at` when it can be expressed in UTC or as `resets_text` as shown. It is cleared when a turn starts.
- `record`: the session record file: `pending` (not seen yet), `following` (being read) or `none` (the session has only hooks or the screen).

Rules (conformance tests each of them):

- What cannot be told is `unknown`. The bridge never guesses, and never reports that a turn completed without evidence.
- When `presence` is `exited`, `activity` is `idle`. When `presence` is `detached` or `unknown`, `activity` is `unknown`.
- `error` is cleared when a new turn starts.
- When the evidence is older than `stale_after_ms` (a bridge setting, default 30 minutes), the bridge sends `session_updated` with `fresh: false`, and turns `working` or `waiting` into `unknown`. Not while the agent still shows it in the bridge's own terminal: an open interaction or dialog keeps the session `waiting`, and a screen that shows work keeps it `working`, however long ago either began. This rule is the same for every agent, and the bridge applies it.
- A session the bridge only observes (`origin.kind: "external"`) is `live` while its hooks arrive, with the activity they show. When they stay away longer than `stale_after_ms`, its `presence` becomes `unknown` too; the next hook makes it `live` and fresh again.
- When a bridge loads a session after a restart, it sends a numbered `session_updated` with `fresh: false` until new evidence arrives. It is stored and broadcast, so clients that take a snapshot and clients that replay see the same thing.
- The end of a turn and the end of the work are different: a turn that ended while background work still runs is `activity: "idle"` with `background.count > 0`.
- Sources, in order: hooks decide the state. OSC 7501 reports are used only when there are no hooks, or when the hooks have said nothing about the current state for more than 2 minutes. The screen is used only when there is no OSC either. Hooks are silent during long tool calls anyway, so the threshold is minutes, not seconds.
- When a "done" signal arrives, the decoder waits for 1.5 seconds of quiet before it decides that the turn ended (some agents flip from done back to working).
- The two timed rules above mean different things for each agent. The adapter's decoder applies them, driven by `Decoder.tick`; the durations are adapter data.
- The bridge stamps `since` and `last_activity_at` when the event happens. Clients never compute them.

Where the state comes from in the terminal form:

| Agent | Sources |
| --- | --- |
| Claude Code | Hooks first; OSC 7501 adds to them, once the bridge has answered the agent's probe. |
| Codex | The session record first: `task_started`, `task_complete` and `turn_aborted` bound turns. Hooks add tool calls as they start and permission requests. OSC 7501 needs no probe, but it reports `working` while it starts up, a moment after a rewind and as long as a background terminal runs; it says when a dialog waits (`blocked`). |
| agy | The record and hooks: a user input starts a turn, `Stop` ends it (`fullyIdle: false` when background work runs on). OSC 7501, once the bridge answered the probe, adds what neither says: `blocked` for a permission request, a question or a plan waiting for review, and `idle` during a turn, which is an interruption (there is no `Stop`). Its hooks do not report a wait. |

### Background work

[`status.background@1`](../capabilities/status.background@1.yaml) supplies [`BackgroundState`](../../schema/BackgroundState.json) in `SessionState.background`. It is part of the stored state in snapshots, summaries and `session_updated`, independent of the transient `session/status` notification. A state update replaces both lists together.

- `count` is the number of unfinished top-level entries, including those waiting for an answer. Count a background sub-agent once, even when it also appears in the child index. Nested work belongs under its immediate parent. Omit the count when unknown.
- `tasks` holds unfinished work while the foreground is busy or idle. A minimal observation can carry only `id`, `kind` and a `label`. An absent status here means `running`. With `incomplete: true` other tasks may still be active. Disappearance from a partial observation provides no evidence of completion.
- `unordered: true` means the adapter has yet to verify native launch order for `tasks`. It defaults to false and is independent of `incomplete`. Clients can ignore it for counting, merging and displaying work. An adapter that relies on launch order for [individual stops](input.md#sub-agent-messages-and-background-stops) must wait for evidence of that order before addressing a row.
- On evidence of completion, remove the task from `tasks` and put it in `ended` with its terminal status, newest first. The `ended.maxItems` limit applies across all kinds. TypeScript clients import [`MAX_ENDED_TASKS`](../../packages/protocol/src/background.ts) from `@agent-bridge/protocol`. Swift clients use `BackgroundState.maxEndedTasks` from AgentBridgeKit. Keep recent entries when the active count reaches zero. A resumed id moves back to active work. An absent list means unavailable, an empty list means no known entries.

Each entry is a [`BackgroundTask`](../../schema/BackgroundTask.json). Fields without evidence are omitted.

| Fields | Meaning |
| --- | --- |
| `id`, `kind` | Stable session-local id and open kind. `shell` runs a command, `subagent` uses the child's id, `monitor` watches a stream and `schedule` delivers a prompt. `task` is generic work, `unknown` the fallback. |
| `status` | `running`, `completed`, `failed` or `cancelled`. For unfamiliar values the containing list determines whether the task is still active. |
| `label`, `command`, `description` | Short label, actual command and agent-supplied explanation. These may differ and may repeat. |
| `started_at`, `ended_at`, `duration_ms`, `exit_code` | Observed timestamps, elapsed milliseconds reported by the agent and command exit code, including zero. |
| `tool_call`, `parent` | The launching **item id** (distinct from the native call id) and the immediately enclosing **sub-agent id**. Links work even when the item is outside loaded history. |
| `last_line` | Most recent observed line of command output. Omit it while output is unavailable. |
| `events`, `last_event_at`, `last_event_text`, `expires_at` | [Monitor](../capabilities/item.monitor@1.yaml) only. Count delivered events, retain the latest time and text, and report the expiry when supplied. A delivery can leave the monitor running. |
| `mode`, `cron`, `next_fire_at`, `prompt` | [Schedule](../capabilities/item.schedule@1.yaml) only. A native `once` timer ends on delivery. A `cron` schedule carries its expression and stays active across deliveries. Report the next fire time when known. A schedule has no monitor fields. |
| `stoppable`, `incomplete` | Individual stop is available now only with `stoppable: true` and the [matching capability](input.md#sub-agent-messages-and-background-stops). The entry's own `incomplete` marks partial evidence about this task. |

### Sub-agent index

With [`item.subagent@1`](../capabilities/item.subagent@1.yaml), `SessionState.subagents` lists the session's children, including nested and finished agents, as [`SubagentInfo`](../../schema/SubagentInfo.json). Updates replace the index even when the launching [tool call](timeline.md#tool-calls) is unloaded or filtered out. Each id has one entry. A child resuming under the same id updates that entry.

- Preserve `name` as supplied, even for duplicate names. Use Claude Code's description, agy's Role, or Codex's task_name with agent_path minus its leading `/root/` as fallback. Keep `type` (agent_type or TypeName) separate. Where the name is empty, clients may show the type or a generic label. A display name never identifies a destination.
- `status` describes the child itself. A successful launch or a parent turn ending cannot establish completion. A child waiting for permission or its own work remains running. Use `unknown` for uncertain status. Report `started_at`, `ended_at`, `duration_ms`, `last_activity_at`, `current_step` and `result` when known.
- Direct children have depth 1 and no `parent`. Each nested child's `parent` is its immediate enclosing sub-agent id and its `depth` increases by one. Keep nested [permission requests](interactions.md) addressable in the parent session. A background child links to its `subagent` task by id and appears only in the agent group.

## Where state-like fields live

| Fields | Where | Why |
| --- | --- | --- |
| `state`, `config`, `context`, `limits`, `title`, `capabilities`, `archived_at` | The session object, in the snapshot, updated by the numbered event `session_updated { patch }` | Every client must agree on them, and catch up with a cursor after a disconnect |
| The line saying what the agent is doing (tool name, command preview, OSC `msg`), progress percentage, terminal title, typing | The transient notification `session/status`: not numbered, not stored; the snapshot carries the latest one | They change often; a lost update is replaced by the next |
| Interactions waiting for an answer, inputs the bridge holds | The snapshot, always complete, **whatever history is paged in** ([sync.md](sync.md)) | Paging back to old history must never hide a card that still waits |

### `session/status`

`session/status` carries a `SessionStatus` ([`schema/SessionStatus.json`](../../schema/SessionStatus.json)). The bridge sends it only to clients that declared `session.status@1` in `initialize` ([card](../capabilities/session.status@1.yaml)), and puts the latest status into their snapshots. Each notification carries only what changed: an absent field did not change, `null` clears it. The bridge sends at most one per session every `status_min_interval_ms` (default 250).

- `activity_detail`: what the agent is doing, in one line of at most 160 characters, with the `tool` and `since`.
- `progress`: a percentage from 0 to 100; `null` when not known.
- `terminal_title`: the terminal's title.
- `suggestion`: the agent's suggestion for the next prompt (`id`, `text`). A client takes it by sending it as a prompt ([input.md](input.md)).
- `typing`: someone is typing into the terminal. `where` is `local` (the product's local window) or `remote` (input frames from a client, whose connection id is `conn`; a connection, not a person). It becomes `null` once the typing has stopped for `local_input_hold_ms`.
- `awaiting_prompt`: `true` while the bridge holds input for the first terminal prompt, including when the process is already live. It clears when the prompt appears, work starts, or the process ends. An absent field makes no claim about readiness. A pending interaction or a startup warning takes precedence in the client.
- `input_draft`: the agent's input box holds text that was not submitted. Absent when the bridge cannot tell.

**Typing** is multi-client state. A client that shows only the conversation, without the terminal, still needs to know that someone is typing in the terminal, so that it can tell its user and not fight over the input.

- `typing` comes from the local keystrokes the product reports (the same signal the terminal plane uses to let the local user go first, [terminal.md](terminal.md)) and from terminal input frames of remote clients. The bridge computes it itself, so it works the same for every agent. Remote frames that were dropped because the local user was typing do not count.
- `input_draft` reports whether the screen shows unsent text. With `session.queue@1`, a prompt waits behind a draft under the queue policy, and `when_busy: "reject"` gives `not_idle`. The submitted text reaches subscribers in a `user_message`. See [input.md](input.md).

## SessionPatch

The event `session_updated` carries a `SessionPatch` ([`schema/SessionPatch.json`](../../schema/SessionPatch.json)). It names the session's top-level fields; `id`, `source` and `created_at` never change and are not in it. For each field:

- absent: unchanged;
- `null`: cleared (`agent`, `state` and `capabilities` always exist and cannot be cleared);
- a value: replaces the whole field. Objects are replaced too: a new `state` leaves no old `waiting_on` or `turn` behind, and a capability is withdrawn by a new `capabilities` map without it.

`ext` is the one exception: it merges by namespace key, and a `null` value removes that key ([overview.md](../overview.md#update-semantics)). `applySessionPatch` and `diffSession` in `@agent-bridge/protocol` apply and compute patches.

```json
{
  "type": "session_updated",
  "patch": {
    "state": { "presence": "live", "activity": "waiting", "waiting_on": "permission", "turn": "t-3", "since": "2026-11-30T10:03:40.500Z", "fresh": true, "evidence": "hook" },
    "context": null,
    "updated_at": "2026-11-30T10:03:40.500Z",
    "ext": { "_atrium": { "pinned": true }, "_old": null }
  }
}
```

**Nothing is cut per connection.** Every connection gets the same session objects, summaries and interactions; only client capabilities degrade per connection ([wire.md](wire.md#capabilities-in-both-directions)). `read_only`, an interaction's `answerable` and the capabilities say only what the agent side can do. Whether a person may do it is checked by the product in front of ABP, by method category ([wire.md](wire.md#method-categories)), and clients hide buttons by the permissions the product gives them.

## Recovery after a bridge restart

When the product restarts (or the process that runs the bridge does):

- The product opens each session again with its old id (`open_session`). When the PTY is still alive (the product's terminal process outlived the bridge), it passes the old `run.id` in `SessionSpec.reattach = { run }`. The bridge continues the same run: it reads the session records on from the stored cursor, and hooks are still matched to the session by `X-ABP-Session`.
- Reattaching the same run of the same adapter across a decoder upgrade preserves `created_at`, `run.started_at` and the recorded agent version. An explicit `SessionSpec.agent_version` wins. The bridge resolves support and write capabilities again with the current adapter, terminal and version policy. If stored data is damaged, the bridge [keeps the fields it could recover](../bridge.md#loading-a-session).
- When the PTY is gone, `presence` becomes `exited` and `run` is cleared. When the agent's own id is known, the session is marked `resumable`, and a client or the product continues it with `session/resume`. ABP never starts the process again by itself; resuming automatically is the product's policy.
- Every recovered session first gets a numbered `session_updated` with `fresh: false` ([The state model](#the-state-model)).
- A surviving agent keeps its native queue. The bridge reconciles rows and resumes any held prompts when the composer is free. Unconfirmed writes without evidence of acceptance become `unknown`. After process exit the bridge holds undelivered native entries and pauses with `exited` ([input.md](input.md)).
- Interactions: hooks that were held before the restart are gone. For Claude Code a failed hook does not affect the agent, and its dialog stays on the screen. Every interaction still waiting gets a new `occurrence`, and whether it can be answered is worked out again from the screen ([interactions.md](interactions.md)).

Recovery works for all three agents. It needs only the store, the cursors and each agent's resume command (Claude Code `--resume`, Codex `codex resume`, agy `--conversation`).

## Aggregators

An aggregator is a separate component. To clients it is a bridge; to the bridge on each machine it is a client. It rewrites no session ids, cursors or events: it merges lists and forwards session methods. Like the bridge engine it is a pure state machine; connecting to upstream bridges and authenticating them is the product's job. An aggregator extends the multi-client guarantee to several hosts: merging, mirrors and routing extension methods belong to ABP; which hosts it covers and who may use them belong to the product. `@agent-bridge/aggregator` implements it.

An aggregator declares `bridge.hosts@1` ([card](../capabilities/bridge.hosts@1.yaml)). A bridge that is not an aggregator does not, and answers `hosts/list` with `capability_missing`.

- `hosts/list` returns `{ hosts }`, one `HostInfo` per upstream ([`schema/HostInfo.json`](../../schema/HostInfo.json)): its `host` (from the upstream's `initialize` result), `status` (`connected`, `connecting`, `unreachable`, `incompatible`; unknown values count as `unreachable`), `last_seen_at` (the last frame from it), the negotiated `protocol_version`, its bridge `capabilities`, `mirror` (whether the aggregator keeps a copy of its sessions) and `hosted` (whether the aggregator keeps its store, [below](#hosted-stores)).
- `hosts/changed { host }` is sent to every client when an upstream's status or bridge capabilities change: `connecting` before it first answered, `connected`, `unreachable` while it cannot be reached (also between attempts to connect again), `incompatible` when it speaks no common protocol version or reports another host id than the product gave, or when a connected bridge pushes updated `capabilities` (`update_capabilities`).

How it reaches the upstreams:

- The aggregator keeps **one connection of its own** to each upstream. On it, it watches the upstream's session list and keeps every summary, and it holds a mirror's subscriptions.
- Each **client connection gets connections of its own** to the upstreams it uses, opened when it first needs one. The client's session methods, subscriptions and terminals go over them, so the upstream does everything that is per connection (filters, folding, `tail_turns`, replays, client capabilities, terminal channels) as for a direct client.
- Connection ids name connections on the hop they were made on. In `TerminalInfo.controller`, `terminal/state` and `SessionStatus.typing`, the aggregator names a connection it made for a client by that client's own connection id, so that a client recognizes itself; other connection ids pass unchanged.

Rules:

- **Session ids are globally unique** (UUIDv7). The aggregator forwards session methods by its map from session to upstream, and forwards events unchanged: each session's cursor belongs to that session, so nothing needs rewriting.
- **Lists**: the aggregator keeps every upstream's summaries, from a full listing when it connects and the upstream's `sessions/changed` after that, and answers `sessions/list` from them, merged by `last_activity_at`. The page token is the aggregator's own (opaque to clients). It keeps them in memory and orders them for each list call, which suits a hub of a few hosts with thousands of sessions each, not many more. `host` in each summary comes from the upstream; the `host` parameter limits the list to one upstream. The aggregator's list stream has its own `{epoch, seq}`. When an upstream's list stream skips or starts over, and when an upstream connects again, the aggregator lists that upstream again and sends the differences as `upsert` and `remove`.
- **Create and import**: the optional `host` of `session/create` and `sessions/import` picks the upstream. Without it, `session/create` goes to the only upstream that offers `bridge.lifecycle@1` and fails with `invalid_params` when several do; `sessions/import` runs on every reachable upstream that offers `bridge.import@1` and the counts are added up. A bridge reached directly accepts only its own host id there, or none.
- **Terminal channels**: the aggregator assigns channels per client connection and maps them to the upstream's channels. Input frames keep their numbers for the client: when a channel is mapped to a new upstream channel, `terminal/input_dropped` ranges are counted on the client's channel. A client that falls behind (more terminal bytes in flight than the aggregator allows) skips output and, once it drained, gets a new picture on the same channel.
- **An upstream goes away**: the summaries of its sessions change to `presence: "unknown"`, `activity: "unknown"` and `fresh: false`, sent with `sessions/changed`. Methods that change one of its sessions, the terminal and `item/content` fail with `host_unreachable` (`retryable: true`). Without a mirror, subscribers get `session/reset { reason: "gap" }`, and subscribing fails with `host_unreachable` until the upstream is back; they subscribe again then. With a mirror, see below.
- **Limits**: the `limits` of the aggregator's `initialize` result are, for what the upstreams enforce (`max_input_bytes`, `max_ext_bytes`, `max_frame_payload`), the smallest of the reachable upstreams' (a frame is also no larger than the aggregator takes); `ping_interval_ms` and `ping_timeout_ms` are the aggregator's own, since it pings its clients itself.
- **Capabilities**: session capabilities pass through unchanged. The aggregator's bridge capabilities are the union of the upstreams' plus `bridge.hosts@1` (and `bridge.sessions@1`); a capability several upstreams declare with different parameters gets them merged (arrays joined, entries with an `id` once per id), and each upstream's own are in `hosts/list`. The aggregator checks no permissions; the product does that in front of it, by method category ([wire.md](wire.md#method-categories)).

### Mirrors

A mirror is configured per upstream by the product and reported in `HostInfo.mirror`.

- A mirror needs a store from the product, with the same semantics as the bridge's (events, projections and the summary table). Raw records and terminal logs are not mirrored; their authoritative copy stays upstream. (An upstream whose store the aggregator hosts has them at the aggregator, and no mirror: see [Hosted stores](#hosted-stores).)
- Which sessions it keeps is the product's configuration, not on the wire. By default it keeps those that are not archived, except sessions the upstream never opened (imported ones whose history was never read: no `last_turn`, not running); such a session is mirrored once the upstream's list shows it active, or once a client subscribes to it through the aggregator. The product may add archived ones or the never-opened ones, or keep only recently active ones.
- For a mirrored upstream, the aggregator stays subscribed to each session the mirror keeps, stores the events unchanged (same `epoch` and `seq`), and keeps projections and summaries with the same code as the bridge. It subscribes a few sessions at a time, the most recently active first.
- An upstream replays only its latest events, so a mirror usually starts from a snapshot. The snapshot is the mirror's base: it is stored at the snapshot's `seq` as a record of its own (never sent to a client), and the upstream's events follow it. The mirror replays only events after its base; a client with an older cursor gets a snapshot. Older history is then copied page by page in the background; until it is, the copy's history pages end early. After the aggregator restarts, a mirror whose base was the first thing stored in its epoch finds in its projection how far back it copied and copies only what is older; after a base taken again within an epoch it copies all of it again.
- When the mirror's store fails a write, the mirror's clients get `session/reset { reason: "gap" }`, and the mirror starts over from a new snapshot after a wait that doubles each time (from 1 s up to 1 min). After a few failures in a row (the product's setting, default 5) it stops mirroring that session until the aggregator restarts, and tells the product.
- While the upstream is unreachable, the copy answers `sessions/list`, `session/subscribe`, `session/history` and `session/turn`. The session objects it gives show `presence: "unknown"`, `activity: "unknown"` and `fresh: false`. Subscribers do **not** get a reset, and their cursors stay valid. Methods that change something, the terminal and `item/content` (which reads raw records) fail with `host_unreachable`. `session/unsubscribe` and `terminal/detach` still answer `{}`: they drop the client's own subscription or channel on the aggregator and need nothing from the upstream.
- When the upstream is back, the aggregator catches up with an `after` cursor and forwards the missed events unchanged; a client's terminal comes back on its channel with a new picture. A client that took the copy's snapshot while the upstream was away gets one `session/reset { reason: "gap" }` then, so that it sees the real state. When the upstream started a new epoch or reports a gap, the mirror takes a new base and subscribers get `session/reset`.
- When an upstream's list removes a session (the product deleted it), the aggregator outputs `mirror_forget { session }`, and the product deletes the copy.
- Without a mirror, an upstream that is offline when the aggregator restarts has its sessions missing from the list until it connects again. With a mirror they stay, and the copy answers reads. Once the upstream is back, the mirror follows it again.

### Hosted stores

An aggregator may keep the store of an upstream itself, so that the upstream's machine keeps no database: `bridge.hosted_store@1` ([card](../capabilities/bridge.hosted_store@1.yaml)), declared by an aggregator that hosts the store of at least one upstream, and `HostInfo.hosted` for each such upstream. The product configures it per upstream (`hosted: true`); its store is the aggregator's own `Store`, the one mirrors use, and the upstream has no mirror besides. The bridge on the machine runs on a shipped store ([bridge.md](../bridge.md#a-shipped-store)): its writes are durable in a local outbox and shipped to the aggregator in order.

**The store link.** Besides its own connection and the clients' ones, the aggregator asks the product for one more connection to a hosted upstream, the store link (`link_open` with `kind: "store"`); the product carries it to the machine's shipped store, not to the bridge's clients. It reconnects by the same rules as the aggregator's own connection, and the product may tell it the machine can be reached now (`retry_upstream`, for a machine that dials the hub itself). Frames and JSON-RPC follow the client wire format. The machine asks, the aggregator answers and sends [`ping`](wire.md#ping) after one interval without sending bytes on this link.

| Method | Params | Result | Meaning |
| --- | --- | --- | --- |
| `store/open` | `StoreOpenParams` | `StoreOpenResult` | The first request: the versions the machine speaks and, optionally, its host id; another host than the one the link was opened for, or no common version, is refused and the link closed. |
| `store/ship` | `StoreShipParams` | `{}` | One outbox record (`ShippedRecord`): `n`, the session and its writes (`ShippedWrite`, the bridge's store outputs unchanged), `more` while a batch goes on in the next record. Answered once the record is stored, or at once when the aggregator has it already. |
| `store/read` | `StoreRead` | `StoreReadResult` | A read of raw records, events, the terminal log, a projection page or the summary table, answered after the records shipped before it are stored. A long list is cut to fit a frame and says `more`. A projection page is cut to its newest whole turns, at least one, and says `has_more_before`. A store that cannot read answers `store_failed` with `retryable: true`; an answer that no frame can hold is `store_failed` without it, because the same read would fail again. |

Rules for what is shipped:

- **In order, exactly once.** Each session's records are stored one batch at a time, in the order they came: the parts of a batch together, as one `writeBatch` when the store takes batches (summaries first, through `putSummary`), with the cursor `abp:shipped` set to the record's `n`. A record at or below that cursor is acknowledged again and not stored; appends the store has already (a batch stored in part by a store without `writeBatch`) are left out. A session's records never get ahead of one that failed.
- **A write that fails** is reported (`hosted_store_failed`) and tried again after a wait that doubles from 1 s to 1 min, the session's head read again first; the records after it wait, other sessions go on. The record is not acknowledged meanwhile, so the machine keeps it.
- **A session belongs to the upstream that shipped it first**; records for a session of another upstream are refused with `invalid_params`.
- **When the store link drops**, what was received on it and not stored is dropped; the machine ships it again on the next link.

What clients get:

- **The list** of a hosted upstream is the store's summary table: read when the upstream is added, before it answers, and kept by the summaries it ships. While the upstream is unreachable its sessions show `presence: "unknown"`, `activity: "unknown"`, `fresh: false`, as for any upstream. A session the upstream's own list removes leaves the list, and the aggregator outputs `mirror_forget` for the product to delete its data; records for it that were not stored yet, or that the upstream ships for it later, are acknowledged and dropped (until the aggregator restarts), and reads of it fail with `unknown_session`.
- **Reads come from the store**, whether the upstream is connected or not: `session/subscribe` (snapshot or replay), `session/history`, `session/turn` and `item/content` are answered from the store (for bridge-truncated fields, the aggregator reads the item's raw records from the hosted store and recovers them through `contentDecoder`, falling back to the upstream when none is configured). A session's events are read back from the store into a timeline when a client first needs it. While the upstream is away, session objects show `presence: "unknown"`, `fresh: false`; a client that took one then gets `session/reset { reason: "gap" }` once the upstream is back. Subscribers keep their cursors across the upstream going away and coming back.
- A subscription to a newly created session before its first shipment returns a snapshot with cursor `{ epoch: 1, seq: 0 }`. The first committed events reach that subscription in order from sequence 1.
- **Events are pushed as they are stored**: each event a shipped record carries goes to the session's subscribers once the record is stored, in order. Events the machine lost (an outbox that failed) leave a gap: subscribers before it are reset with `gap`, and a replay from before it gives a snapshot. A new epoch resets existing subscribers with `epoch_changed` (another decoder) or `rewound`. A subscribe request still reading the previous epoch receives a snapshot of the new one in its reply, with `reset: "epoch_changed"`.
- **What is not stored comes from the upstream**: while a client follows a hosted session and the upstream is connected, the aggregator subscribes to it on its own connection for `session/status` and `session/item_stream` (it takes no events from there), and stops when nobody follows. Methods that change a session (except `session/set_meta`, below), terminal methods and terminal input go to the upstream over the client's own connection, as for any upstream, and fail with `host_unreachable` while it is away. `session/subscribe` with `terminal: true` attaches over the client's connection first, and the answer from the store names the channel; terminal output waits until the client has it.
- **Metadata while the upstream is away**: `session/set_meta` on a hosted session while its upstream is unreachable updates the hosted summary table immediately, stores the pending change under the reserved cursor `abp:pending_meta` (surviving aggregator restarts without inventing numbered events or raw records), broadcasts `sessions/changed`, resets active subscribers so they pick up the updated snapshot, and overlays the pending change onto snapshots and shipped summaries until reconciled. If the first summary has yet to arrive, the aggregator stores the pending change and applies it to that summary when it arrives. Once the upstream reconnects, the aggregator sends `session/set_meta` (with an idempotency key) to the bridge, retrying on retryable errors such as a host still hydrating from `recording` mode, and clears `abp:pending_meta` once acknowledged so the bridge's own numbered `session_updated` event and `meta` raw record become authoritative.
- **The aggregator restarts**: a hosted upstream's sessions are listed and read from the store at once; once the machine is back, it ships what it kept in its outbox meanwhile. **The machine restarts without the aggregator**: its bridge starts from the outbox and records without decoding until it can read its history again ([bridge.md](../bridge.md#recording-while-the-store-cannot-be-read)); everything is shipped, then decoded and shipped as events, once the aggregator is back.

### Extension methods through an aggregator

An aggregator routes extension requests (`_<ns>/<method>`) in this order, without any permission check:

1. When the parameters have `host`, to that upstream (`invalid_params` for a host it does not have, `host_unreachable` while it cannot be reached).
2. When they have `session`, to the upstream of that session (`unknown_session` for a session it does not know).
3. Otherwise, to the handler the product registered on the aggregator.
4. Without one, `-32601`.

An extension notification an upstream sends on the aggregator's own connection that has a `session` goes to that session's subscribers. One without a `session` goes only to the product's handler on the aggregator; it is not broadcast to every client. One an upstream sends on a client's connection goes to that client. An upstream that sends the same notification on every connection it has therefore reaches a subscriber twice (on the aggregator's connection and on the subscriber's own); the aggregator does not tell the two apart. The aggregator never rewrites the parameters or results of extension methods.

Product features on a hub that need every session's events (a task ledger, push notifications, an inbox) run in the aggregator's process as an internal client of the aggregator, and subscribe like any other client. No other mechanism is needed ([`examples/hub.ts`](../../examples/hub.ts)).
