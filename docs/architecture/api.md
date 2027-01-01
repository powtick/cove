# API: operations, subscriptions, HTTP and the node protocol

This document is the item-by-item list of the hub's external interfaces: what clients, the command line, scheduled tasks and nodes can call, what parameters and returns look like, what is pushed and what errors are reported. The gateway, the table's rules and the reasoning behind reliable delivery are in [operations.md](operations.md); who owns what and which path goes where in [boundary.md](boundary.md); tables in [tables.md](tables.md).

- **The code is the single source of truth**: the zod definitions of parameters and returns are in `ops/` (node control frames in `ops/node-control.ts`, device base types in `shared/schemas/`), and this document changes in the same commit; the table test checks that the operations listed here correspond one-to-one with the table. The M column names the milestone that introduced each item; current progress is in the [roadmap](../roadmap.md).
- Screen names: session list (sidebar / phone home, including search and archive), session page, new session, files pane, scheduled tasks, devices, settings (general / notifications / about), onboarding (connect domain, pairing), lock-screen notifications.

The node's user socket `cli.sock` accepts CLI calls and local hooks. Session identification, timeout pass-through and output rules are in [Sessions and terminals](sessions.md#how-hooks-attach-and-agents-started-by-hand).

## 1. Conventions

### 1.1 Who calls

A domain has one user, no members or accounts. The hub recognizes where a request comes from:

| Mark | Who | How it comes in | Identity (computed by the hub, never trusted from the caller) |
|---|---|---|---|
| **C** | Client (desktop, app) | `/abp`, HTTPS | Client + its device |
| **A** | Agent in a session calling `cove` | CLI socket → node verifies `ABP_SESSION_ID` is a session running locally → `cli_call` → hub | Session |
| **P** | Local `cove` without a session number | Same as above | Device |
| **T** | Scheduled task (inside the hub) | Calls the operation layer directly | Task + run |
| **N** | node | `/node` control connection | Device (node credential) |

A and P have identical permissions. Both use the `CLI` entry in the caller column, which lists `C`, `C·CLI`, `C·CLI·T` or `CLI`.

### 1.2 Permissions

Authorization is all done once in the gateway, checked against the `ops/` table. An authenticated caller can operate all sessions, devices and tasks in the domain; there is no sharing, and lists, events and push are not filtered per person. The gateway checks only three things:

- whether the operation lists the caller kind in its `callers` field, and its scope: anything not written is `domain` (the whole domain); `self` applies only to the calling client (notification switches, push registration, presence).
- whether the module the operation belongs to is enabled: when push, scheduled tasks, plugins, IM channels or backup are off, their operations return `module_disabled { module }` (see [extensions.md](extensions.md#1-built-in-hub-modules)).

### 1.3 Pagination

- `_cove` lists are always: parameters `{ after?: string, limit?: int }` (default `PAGE_DEFAULT_LIMIT = 50`, maximum `PAGE_MAX_LIMIT = 200`), returning `{ items: T[], next?: string }`. `next` is opaque.
- A subscribable list also returns `cursor` (§4.2), and the first page's `cursor` is the subscription starting point.
- Small lists (services) are also paginated, and clients page through them with `limit: 200`. Candidate lists (`@` file search) take only the first `limit` items.
- ABP's native pagination follows ABP.

### 1.4 Request ids and "unknown result"

- `_cove` write operations that create something or cannot be replayed twice carry `request_id` (a client-generated UUIDv7). The hub records in the `requests` table by "caller + `request_id`": parameter fingerprint, state (`pending` awaiting dispatch / `dispatched` dispatched / `done` / `failed` / `unknown` unknown result), result.
  - same number and parameters return the existing result. In-flight calls normally return `request_in_progress`. Repeated `plugin/deliver` calls wait for the same answer. Different parameters give `idempotency_mismatch`.
  - operations whose result contains a secret (`client/create_pairing`'s pairing code, `node/create_join`'s join token) record only state, not the result: calling again with the same number returns `result_unknown { request_id }`, and the secret is returned only the first time.
  - disconnected after dispatch to the node, with no result: marked `unknown`, **not replayed automatically**, returning `result_unknown { request_id }`. Clients check with `_cove/request/get`. A hosted live summary can complete a matching create with `{ session }` even before reconnect. After the node reconnects, the hub verifies by request number with the node, and changes it to `done` / `failed` when it can be determined.
  - the request number is carried along when dispatching to the node: `session/create`'s `idempotency_key`, `session/prompt`'s `input_id`.
- Operations modifying an existing object carry `version` (an integer on the object); a mismatch returns `conflict` (`data.current` is the current object).
- ABP native write operations use ABP's own `input_id` / `idempotency_key`. The hub also records that number in the audit. If a CLI write loses its reply after forwarding, it returns `result_unknown` with the number; the current state of such ABP requests is checked with `cove get`.

| Operation | Parameters → return | Who / permission | M |
|---|---|---|---|
| `request/get` | `{ request_id }` → `{ state, op, result?, error?, code_used? }` | C·CLI; only the caller's own | M1 |

A pairing code or node join code issued by a client can be queried by the original `request_id` within its validity period. `state: "done"` means issuance completed, and `code_used` is `true` only if it was redeemed, `false` if not yet. The field is omitted once `expires_at` passes or the request belongs to another operation. The query returns no code, link or credential. Online and reconnect handling are in [Other notifications](#44-other-notifications).

### 1.5 Fields the gateway writes into `ext._cove`

Any `ext._cove` from the client is discarded (a `_cove` in the `ext` patch of `session/set_meta` returns `forbidden`); only the gateway writes.

| Where | Field | When written |
|---|---|---|
| `Session.ext._cove` | `created_by: Actor`; create also stamps `request_id` (the ABP idempotency key), `subdir?` and the registered `model_id?`; `name?: string` (unique among active sessions in the domain); `origin?: "adopted" \| { task, run }` (a hand-typed session adopted by the node takes the string `"adopted"`, recording the session's source. Resume and resume after service switch keep `origin`, see [terminals.md](terminals.md#6-adopting-agents-the-user-starts-in-the-terminal-manager)); `shell_session?: string` (the id of the Cove ordinary shell session the agent uses. Merged for display only while active, released after archiving, cleared on resume); `service?: provider_id`; `model?: string` (the third-party provider's raw model name), `effort?: string` (the chosen thinking level); `worktree?: worktree_id`; `checkout?: { workspace, path, project_path?, branch? }` (for archived resume. An ordinary directory records the project path, Git records the checkout path, and `project_path` is recorded separately when the project root differs from the checkout path); `purpose?: "agent_setup"`; `topic?` (what a topic becomes with it, [topics.md §2](topics.md#2-another-main-session)) | `_cove/session/create`, `_cove/session/resume`, ABP `session/fork`, service switch |
| `ext._cove.launch` of the call that starts a session (create, resume, fork, resume after service switch) | `launch_id`: a one-time id generated by the hub, not a secret | Every time; goes to the node with ABP's `launch.ext`, and the node uses it to request launch parameters (§6) |
| `ext._cove.from` of input (`session/prompt`, `session/steer`, `session/command`) | `Actor` | Every time |
| `ext._cove.service_switch` of the `session/prompt` that triggers a service switch | `ServiceSwitchReceipt` | On success stamped only on the trigger input. The input receipt, queue and corresponding user message's `Item.ext` reuse the same one. On failure the input is not submitted; it is read from `session/switch_history`. |
| `ext._cove.by` of interrupt and close requests | `Actor` + `via` | Stamped by the gateway. The timeline reads `turn.interrupt.ext._cove.by` and `session.close.ext._cove.by`, and the archive list reads `summary.close.ext._cove.by`. `at` is the initiation time; the turn's outcome is read from `status`. |
| `ext._cove.by` of card answers (`interaction/respond` etc.) | `Actor` + `via: "app" \| "cli"` | Every time |

On a model-switch failure, `ServiceSwitchReceipt.reason` and `service_switch_failed`'s `data.reason` share the `ServiceSwitchReason` enum. The hub returns only fixed reason codes, and a success receipt omits `reason`. Model or service validation may return `service_removed`, `not_found`, `service_not_for_agent`, `invalid_params`, and connection, stop and resume may return `host_unreachable`, `agent_unavailable`, `exit_unconfirmed`, `launch_failed`, `not_resumable`, `already_live`. Unclassified errors return `internal`. Only a receipt carrying `restored` means the hub confirmed the fallback.

```ts
Actor =
  | { kind: "device", device, client? }   // a person: a client (with client), or the command line in a terminal outside Cove
  | { kind: "agent",  session }           // an agent in another session (M3)
  | { kind: "task",   task, run }         // a scheduled task
  | { kind: "extension", extension }      // an extension (not in MVP, type only)
  | { kind: "system" }                    // the hub itself (resume during a service switch, etc.)
```

The three speaker kinds in a conversation, "You · this computer", "Scheduled task" and "Mail", are exactly `from.kind`'s device / task / agent: a person's writes the device name, and an agent's writes the session it is in.

### 1.6 Shared types

All are zod, in `ops/types/` (`Resources`, `DeviceAgent` and `Workspace`, which the node also reports, are in `shared/schemas/` and re-exported by `ops/`); ids are all UUIDv7 strings, and times are RFC 3339 UTC strings.

In code and generated artifacts, types whose names collide with ABP or the Swift standard library get a `Cove` prefix: `Actor` → `CoveActor`, `Workspace` → `CoveWorkspace`, `Task` → `CoveTask`, `ClientInfo` → `CoveClientInfo` (likewise `CoveSession`). Subscription `cursor` uses ABP's `Cursor` directly (`{ epoch, seq }`).

```ts
CoveSession = {                               // one item of _cove/session/list
  background?: { count: int, status?: "waiting" | "failed" | "running" }, // active outermost rows. Pending first; running if any active row; failed only when there are no active rows
  summary: SessionSummary,                    // ABP summary (title, state, agent, workspace incl. repository and branch, latest turn preview …)
  device, created_by: Actor, origin?: { task, run }, service?: provider_id,
  worktree?: { id, path, branch? }, branch_gone: boolean,  // the directory when the session was opened; keeps the path and branch from then, with branch_gone judged from the local branches the node last reported
  topic?, replaced_by?, opened_at, archived_at?,   // topic, replaced_by: topics.md §4. The times are for list ordering: active ascending by opened_at, archived descending by archived_at
  seen_at?,                                   // where seen (any client having seen counts; compared with summary.last_activity_at to derive "unseen")
  pending_switch?: { service: provider_id | null, model?, effort? },   // a service chosen but not yet effective (switches on the next message)
}

Device  = {
  id, name, platform: "macos" | "linux" | "windows" | "ios" | "ipados", arch?, os_version?, model?,
  is_hub: boolean, hub?: { version, install: "docker" | "direct" },
  node?: { host_id, version, online, last_seen_at, update?: UpdateTargetState, update_error?: string, outbox_error?: "outbox_disk_full" | "outbox_permission",
           agents: DeviceAgent[], agent_files?: AgentFileStatus[], login_keychain?: { state, action? } },
  clients: Client[],
  resources?: Resources,                     // latest sample; absent for client-only devices and offline nodes
  online: boolean, last_seen_at?, local: boolean,                            // the device the calling client is on (marked "this machine")
  version: int,
}
DeviceAgent = {
  agent, name, installed: boolean, installable: boolean, version?, latest_version?,   // latest_version: only when newer than version
  login: { state: "ok" | "required" | "expired" | "unknown", method?: string, account?: string, expires_at? },
  setup?: { kind: "install" | "update" | "login", session, pastes_code? }, failed_setup?: { kind: "install" | "update", session, output }, finished_setup?: { session },   // running in a temporary terminal; the last one, when it failed; the last one that ended, however it did
  models?: MenuModel[],                            // subscription models probed on this device, with per-model levels
  checked_at,
}
Resources = { cpu: { per_core: number[], load: [number, number, number] },
              memory: { used_bytes, total_bytes }, disk: { used_bytes, total_bytes, free_bytes },
              uptime_s, sampled_at }
Client  = { id, kind: "desktop" | "ios", app_version, paired_at, last_seen_at?, online, current: boolean }

Domain  = {
  hub_id, name, logo?: ref, hub_version, install: "docker" | "direct",   // name: at most 16 wide, a Chinese character counts as 2 (design/usecases/domain-name.json)
  addrs: string[], relay_addr?: string, fingerprint,               // fingerprint: SHA-256 of the hub certificate public key SPKI, standard base64 (§2 pairing link)
  settings: {                                 // one key per category, each with its own version (tables.md `domain_settings`)
    backup:     { value: { auto: boolean, path, keep_daily: int, keep_weekly: int }, version: int },
    connection: { value: { attachment_max_bytes: int }, version: int }, automations?: { value: { paused: boolean }, version: int },
  },
  update: { available?: { version, notes_url? }, round?: UpdateRound, checking?: boolean, check_error?: { name: "release_check_failed", reason: "unauthorized" | "not_found" | "network" } },
  backup: { running: boolean, last?: { at, ok: boolean, size_bytes?, error?: string } },
  recovery_method: "random" | "passphrase",
}
UpdateRound = { id, version, state: "running" | "done" | "failed", hub?: UpdateTargetState,   // absent when this round does not update the hub (on retry the hub is already new)
                total: int, done: int, failed: int,     // counts nodes only (version row "Updating 2/3", "n updates failed"); the hub is read from the hub field
                started_at, finished_at? }
UpdateTargetState = "pending" | "updating" | "done" | "failed"

Workspace = { id, device, position?, home_topic?, home_name?, kind: "git" | "dir", name, path,
              repo?: { name?, identity? }, worktrees_dir?, worktrees: Worktree[] }       // id is the ABP workspace id
              // Projects have a zero-based position within their device. A topic home carries home_topic and no position in lists, registration replies or pushes.
              // worktrees_dir: only for git repositories, the parent directory of new worktrees (absolute path) = "that device's worktree root directory/repository directory name",
              // the node resolves symlinks in the parent path and reports it with the project. Clients show `${worktrees_dir}/${name}` as the user types.
Worktree  = { id, name, path, branch?, detached?: boolean, main: boolean, uncommitted?: int, live_sessions: int }   // name is the directory name. path comes from git worktree list.
NewWorktree = { workspace, name?: WorktreeName, branch?: { existing } | { new?, base? } }
              // created at `${Workspace.worktrees_dir}/${name}`; name defaults to two words the hub picks from the word list exported by ops/ by request number (such as stormy-owl),
              // same on retry with the same number. existing: an existing local branch, or `<remote>/<branch>` (creates a local branch of the same name tracking it);
              // otherwise a new branch new (default = name) based on base (default the repository's current branch); both accept only the listed keys,
              // an empty existing, a misspelled key, or existing together with new / base all return invalid_params and are never treated as a new branch
WorktreeName = string   // 1–64 of a-z 0-9 - _, starting with a letter or digit; the regex WORKTREE_NAME_RE is exported with ops/ (iOS: generated WorktreeNames.pattern), and clients validate as the user types
              // default name for the new worktree form: one word picked at random from each of WORKTREE_NAME_WORDS's two groups (iOS: generated WorktreeNames.first / second),
              // sent as name; "Shuffle" picks again

Provider = { id, name, agent, config_text, key_last4?, created_at, version }
MenuModel = { name, efforts: string[], default_effort: string | null, image_input: boolean }
ModelFields = MenuModel + { context_window: int, other?: string }
ProviderModel = ModelFields + { id, provider, version }

Task    = { id, name, triggers: TaskTrigger[], paused: boolean, paused_reason?: "user" | "once_done" | "restored" | "event_limit",
            action: TaskAction, max_running: 1..10, when_full?: "queue" | "skip", close_session?: boolean, same_session?: boolean, report?: boolean, created_at, updated_at, created_by: Actor, updated_by: Actor, next_at?,
            last_run?: TaskRun, recent_runs: TaskRun[], queued: int, unseen_failure: boolean, version: int }   // last_run: the latest that started. recent_runs: up to 12, newest first, without the queued ones
TaskTrigger = { kind: "schedule", rule: Rule, timezone } | { kind: "event", plugin, types: string[], sources?: {id,name}[] }  // exactly one
Rule    = { kind: "daily" | "weekdays", time }         // time = "HH:MM"
        | { kind: "weekly", days: int[], time }        // 0 = Sunday
        | { kind: "every", minutes: int }              // aligned to the hour
        | { kind: "once", at }                         // local time "YYYY-MM-DDTHH:MM"
        | { kind: "cron", expr }
TaskAction = { kind: "create", device, agent, form?: "terminal", workspace, worktree?: worktree_id,
               new_worktree: boolean, subdir?, service?: provider_id, config: Record<string, string>,
               prompt: string, attachments: { ref, as: "image" | "attachment", name? }[] }
           | { kind: "send", session, topic?, prompt: string, attachments: { ref, as: "image" | "attachment", name? }[] }
TaskRun = { id, task, planned_at, trigger: "schedule" | "manual" | "event", event?: {id,title,count}, state: "queued" | "running" | "ok" | "failed" | "stopped" | "skipped",
            reason?: string, session?, summary?: string, exit_code?: int, started_at?, finished_at? }   // summary: the answer's first sentence, a command's last line, or what went wrong
```

- The session's own shape uses ABP's `Session` / `SessionSummary` entirely; Cove's own fields are in `CoveSession`, and after subscribing, the session snapshot's `Session.ext._cove` shows them.
- The choices for agent, permission mode and subscription models come from `hosts/list`'s `bridge.lifecycle@1`. `full_access: true` in `config[id=mode].choices[]` means all allowed, false by default. Display the native English `label`, and pass `value` on submit. Both the app and the CLI may omit `config.mode` when creating a session, and the hub uniformly chooses all allowed at creation, omitting it when not marked. Provider models are read from `model/menu` or `model/list`.
- When a task uses a provider, `service` stores the provider ID, `config.model` the raw model name within the group, and `config.effort` the chosen thinking level. Subscription models and levels are also written to `config`.
- **Image or file**: clients decide whether an attachment is sent as an ABP `image` part or an `attachment` part from this session agent's `input.attachments@1` capability and the model's `image_input` (supported image formats, image limits; the three adapters are yet to change, see [roadmap](../roadmap.md#next)); when the user taps "Send as file", it is sent as `attachment`. No marking is needed at upload.

### 1.7 Errors

- On `/abp`: JSON-RPC errors, with `code` **using only ABP error classes**, `data` being ABP's `ErrorData { name, retryable, category?, current? }` plus fields specific to each error (written in braces after the name in the tables). Clients handle unknown names by the code's category.
- HTTP: status code + `{ "error": { "name", "retryable", ...fields } }`.
- Names are `snake_case`, the same set as the CLI (`ops/errors.ts`), and clients look up localized copy by name; CLI exit codes map by error class (§7).
- **Common errors** include `invalid_params`, `forbidden`, `not_found`, `module_disabled { module }`, `idempotency_mismatch`, `request_in_progress`, `result_unknown`, `conflict` (version conflicts carry `current`, ambiguous archived session or worktree names carry `message`), `db_busy`, `internal`. Operations that need a node may also return `host_unreachable` (already in ABP, `-32009`, `retryable`). Individual operations can list these names to explain when they apply.

## 2. Version negotiation and connection setup

```
client                                   hub
  │── GET /auth/info ───────────────────►│  (no auth; onboarding page, every launch)
  │◄── { min_client, latest_client?, … } ┤  client too old → go straight to "App update required"
  │── POST /auth/pair（only without a credential）──►│  pairing code exchanged for a long-lived client credential
  │── GET /abp  Upgrade + Authorization ─►│  authorize before upgrade: 401 → { error: { name } }（§5.1）
  │── initialize（ABP version and capabilities）───────►│  the gateway answers for the aggregator
  │── _cove/hello ──────────────────────►│
  │◄── { api, client, modules, … } ──────│  only then can other methods be called
```

- **Pairing link** (returned by `client/create_pairing`, and the QR code printed by the command line on the hub device, see [deployment.md](deployment.md#pairing-and-authentication); `connectLink()` / `parseConnectLink()` in `ops/link.ts`): `cove://connect?v=1&hub=<hub_id>&fp=<fingerprint>&addr=<host:port>&addr=…&code=<pairing-code>`.
  - The optional `relay_addr` repeats the last `addr` and marks it as the relay. Other entries race in parallel. Without a marker, all entries are direct. The fingerprint is the SHA-256 of the hub certificate public key (DER-encoded SPKI), standard base64, the same string as `curl --pinnedpubkey 'sha256//<fingerprint>'` uses. Parameter values are URL-encoded.
  - `code` is a one-time pairing code: valid for 10 minutes, usable once, stored on the hub only as a hash; after verifying the fingerprint, clients exchange it via `POST /auth/pair` for a long-lived credential. The link contains no long-lived credential.
  - unrecognized parameters are ignored, and later parameters do not bump `v`; only bump it when an old app would misread, and reading a `v` newer than the app → hint to update the app; failing to read → "not a Cove pairing link".
- **`GET /auth/info`** → `{ hub_id, domain_name, hub_version, api: { min, max }, min_client: { desktop, ios }, latest_client?, setup_done }`. If the QR code's `hub_id` differs → the client reports "not this domain". Signed hubs include `latest_client: { ios: { version }, desktop?: { version, target: "macos-arm64", size, sha256 } }`. Both versions equal `hub_version`. Desktop requires a cached, verified ZIP. Its size is in bytes and its SHA-256 is 64 lowercase hex digits. Discovery reads memory even before pairing and never triggers a release check.
- **ABP `initialize`**: negotiate the protocol version and capabilities per ABP (`protocol_versions`, currently `draft`). The gateway answers with the aggregator's capabilities, dropping ones not open to client connections (`bridge.import@1`); `client.version` below `min_client` returns `client_outdated`.
- **`_cove/hello`**: parameters `{ api: int[], client: { kind: "desktop" | "ios", version } }` → `{ api: int, hub: { id, name, version }, client: { id, device }, modules: ("push" | "automations" | "plugins" | "im" | "backup")[], server_time, constants: SharedConstants }`.
  - `api` is filled with the `_cove` API version this client build speaks: from `COVE_API_VERSION` exported by `ops/` (the desktop imports it from `@cove/backend/ops`, iOS uses the generated `CoveAPI.version`), not written separately.
  - `client.device` is "this machine", and clients mark it as local and separate their own device by it.
  - `modules` may be an empty array; it is the modules the hub has enabled, and clients render pages only for enabled modules and subscribe only to their topics (see [extensions.md](extensions.md#1-built-in-hub-modules)).
  - errors: `client_outdated { min_version }` (closes the connection after replying, and the client goes to "App update required"); `unsupported_version { api: int[] }` (no common `api`; `data.api` is what the hub supports; when the client is newer than the hub, show "Hub update required". ABP's `data.supported` is a string array, so `api` is used here instead).
  - `constants`: the three resource thresholds 70 / 90, the attachment limit, attachments per message, photo long edge, pagination limit, the per-field read limit for tools `item_content_max_bytes` (optional, default 8 MiB), the files pane editable limit, the default file search result count `fs_search_default_limit` (optional), and the notification stream heartbeat interval `notify_heartbeat_ms`, presence report interval `presence_report_interval_ms`, away threshold `push_escalate_ms`, and the largest domain logo `domain_logo_max_bytes` (absent on a hub without `domain/set_logo`). The optional topic limits are `topic_repos_max` (200 entries) and `topic_repo_note_max_chars` (1,024 UTF-16 code units after trimming). Presence of `topic_repos_max` in the hub reply signals support for [topic homes and project lists](topics.md) even on an empty list. Check presence before applying generated defaults from `@cove/backend/ops`.
- **Rules**:
  - `_cove`'s `api` is one integer, currently 2. Adding operations, adding optional fields and adding values to open enums do not bump it; removing, renaming, changing types or changing semantics does. No compatibility layer is written ([operations.md](operations.md#5-version-negotiation)): the hub states only its own version, and `/auth/info`'s `api.min = api.max`; whichever side does not match upgrades.
  - clients ignore unrecognized fields and treat unrecognized enum values as "unknown".
  - the node's version goes through `/node`'s `hello` (§6); the version between node and terminal manager is verified by the node (see [terminals.md](terminals.md#3-the-herdr-core-adapter)).
- Before `initialize` and `_cove/hello`, the gateway returns `not_initialized` for other requests.

## 3. Operations

### 3.1 ABP native methods (gateway authenticates, then hands to the aggregator)

Clients send these methods on `/abp`. The CLI can also send `session/prompt`, `input/send_now`, `input/cancel`, `interaction/respond`, `session/set_meta`, `session/interrupt`, `session/agent_message`, `session/background_stop` and `session/close` via `cli_call`, per the whitelist in `ops/abp-policy.ts`. Both entry points share gateway authorization, stamping, forwarding and audit. The CLI has the gateway replace session names with ids before forwarding and auditing. For `session/prompt`, CLI-only booleans `report` and `report_wait` choose [completion letters](agent-comms.md) and the initial wait. The hub consumes those flags before forwarding and adds the effective `report` boolean to the receipt. A letter sent by name returns a letter number carrying the session id, and cancellation and waiting keep pointing at the same session. When the CLI points at a session not registered with the hub, it returns `not_found`.

| Method | What the gateway additionally does | Screen | M |
|---|---|---|---|
| `hosts/list` | Matches `hosts[].host.id` by the selected device's `node.host_id`. The hub fills the current host name from the device table in list replies and `hosts/changed` pushes. After an online or offline device is renamed, the next query or host-status push carries the new name. The node reports through `bridge.lifecycle@1` the startup permission modes, models and thinking levels available, with known defaults | New session (agent, startup settings), scheduled tasks | M1 |
| `session/subscribe`, `session/unsubscribe`, `session/history`, `session/turn` | Records "which sessions this connection subscribed to"; when the reply to a subscription with `terminal: true` has a channel, likewise records "channel → session", and resubscribing or unsubscribing releases this session's old channel. On any resync, including a gap or an epoch change, both clients size the snapshot to cover the loaded turns (20 to 1000), preserving the supplied `after` cursor when present | Session page | M1 |
| `item/content` | The hub reads the field from hosted storage. When marked `truncated: "bridge"`, it decodes the raw record with the same agent, so it can page by UTF-8 bytes even when the node is offline. Content truncated by the agent itself returns `truncated_by_agent` | Session page (expanding long output, [edit diffs](sessions.md#changes-in-tool-lines)) | M1 |
| `session/prompt`, `session/steer`, `session/command` | Stamps `from`. Text input sent by a session is wrapped in `<cove from="session-id" name="name">` and `</cove>`, with the name optional. Only envelope attribute values are escaped; the body and attachment references are delivered as is. After archiving it returns `archived`. Sessions supporting `session.queue@1` queue by default, and also return `queued` when the terminal already has a draft; `ref` attachments are recorded in `file_uses`; a pending service switch happens first ([boundary.md](boundary.md#closing-switching-service-resuming-scheduled-tasks)), and on failure returns `service_switch_failed` without sending this message; when the node is offline the aggregator immediately returns `host_unreachable`, and the hub does not queue ([boundary.md](boundary.md#where-the-gateway-sits-what-it-does)) | Session page | M1 |
| `input/cancel`, `input/resume`, `input/send_now` | `input/cancel { session, input_id, all? }` → `{ returned? }`. The native edit key may withdraw multiple inputs only with explicit `all: true`. `input/resume { session, retry?: { input_id, expected_rev } }` → `{}`. Resending must carry `retry`; only resuming the queue skips the failed input | Session page (queueing, cancellation, resend) | M1 |
| `session/agent_message` | `{ session, agent, text, idempotency_key? }` → `{ state: "queued" or "delivered" }`. Addressed by subagent id. The CLI uses `cove agent send <session> <agent-id> "message"`. May return `unknown_subagent`, `invalid_target`, `not_idle`, `capability_missing`, `archived` | Agent detail | M1 |
| `session/background_stop` | `{ session, task, idempotency_key? }` or `{ session, all: true, idempotency_key? }` → `{}`. The CLI uses `cove bg stop <session> <task-id>` or `cove bg stop <session> --all`. Stopping all stops only background commands. May return `unknown_task`, `task_not_stoppable`, `invalid_target`, `not_idle`, `capability_missing`, `archived` | Background list, detail | M1 |
| `session/interrupt` | Stamps `by`, and requires a turn that was interrupted to retain `interrupt` persistently | Session page | M1 |
| `interaction/respond`, `interaction/approve_edited`, `interaction/release` | Stamps `by`; the push module withdraws the same notification | Session page | M1 |
| `session/set_meta` | The app and `cove call session/set_meta` can set a title, clear a user title with `title: null` or patch `ext`. The gateway rejects `archived` or an `ext` patch containing `_cove` with `forbidden`. Hosted storage saves offline changes and syncs them when the node reconnects | Session page and `cove rename` | M1 |
| `session/set_config`, `session/action` | — | Session page (model, permission mode) | M1 |
| `session/rewind` | Clients set the inclusive `to` to the next confirmed turn starting with a prompt. Steering, automatic turns, background wakes and letters do not qualify. Without a target the action is unavailable. `turns` determines the count and fading, and `returns_text` carries the target prompt for the composer. On confirmation clients immediately hide the previewed turns. On `session/reset` with reason `rewound` each client resubscribes once without `after`, setting `tail_turns` to its loaded turn count before removal (minimum 20, maximum 1000). The retained turns stay visible until the new snapshot arrives. The window is still bounded by the 1000-turn request limit and the 16 MiB frame: a larger loaded window comes back partly and pages the rest. A concurrent `session/subscribe` request reading the old timeline returns the new timeline's snapshot directly, with `reset: "epoch_changed"` attached | Session page (rewind to here) | M1 |
| `session/fork` | The new session is stamped with `_cove`: `created_by` = the caller; a `sessions` row is written, with `workspace_id`, `worktree_id`, `subdir`, `service_id`, `model_id` and `model_effort` copied from the parent. After the reply the session list is eventually consistent, and clients receive the new entry via session subscription | Session page (fork from here) | M1 |
| `session/close` | Stamps `by`. After it ends the hub marks archived (an authorized terminate receiving `unknown_session`, or a received exit snapshot returning `not_live`, also succeeds idempotently) | Session page (end), devices (cancel install) | M1 |
| `terminal/attach`, `terminal/detach`, `terminal/resize`, `terminal/take_control`, terminal input frames | Records "channel → session" (reattaching the same session first releases the old channel), and input frames are forwarded only to recorded channels. Takeover and resize parameters may carry `display: { fg, bg, cursor, cell }`, the three colors as `#rrggbb` and `cell` as a positive integer pair of device pixels `[width, height]`. Applies only when size arbitration succeeds. Terminals with no report follow the latest display fact the node received, using light colors initially, see [Terminal queries](terminals.md#5-who-answers-terminal-queries) | Session page (terminal), devices (temporary terminal) | M1 |
| `sessions/list`, `sessions/watch` | **Rejected**; use `_cove/session/list` instead (§4.1) | — | — |
| `session/create`, `session/resume` | **Rejected**; use `_cove/session/create` and `_cove/session/resume` instead | — | — |
| `session/adopt`, `sessions/import` | **Rejected** | — | — |

### 3.2 Sessions (`_cove/session/*`)

Between the hub taking over a `session/create` or `session/resume` request and replying, [launch progress](#44-other-notifications) may be received by `request_id`. The request result and the first input's delivery receipt still follow the method reply and ABP session events respectively.

| Operation | Parameters → return | Errors | Who / permission | Page | M | Screen |
|---|---|---|---|---|---|---|
| `session/list` | `{ archived?: boolean, include_archived?: boolean, by?, session?, query?: string, recent?, agents_only?, device?, topic?, after?, limit? }` → `{ items: CoveSession[], next?, cursor? }`. `recent` sorts by activity then id, newest first. `agents_only` excludes terminals. `archived` defaults to `false`: lists only active, ascending by `(opened_at, id)`; `true`: only archived, descending by `(archived_at, id)`; state changes do not move position. `include_archived: true` lists active and archived together, ascending by open time and id. `by` filters by creator session id before pagination, `session` filters exactly by target session id, `me` takes the authenticated caller's session, and outside a session returns `invalid_params`. `query` filters within this group by title, repository, branch and device name, without changing the order; searching both active and archived calls it twice concurrently. Only the first page without `query` returns `cursor` (the subscription starting point). Temporary terminals are not listed | — | C·CLI | Paginated | M1 | Session list, search, archive |
| `session/events` | `{ sessions?: id[], cursor?: Cursor, limit? }` → `{ items, cursor, more, reset }`, reading from the current cursor same-domain session list changes (`session_changed`, `session_removed`) and hosted ABP events (`session_event`). The CLI outputs `ready` on start and `reset` when the cursor is invalid; type names are in `@cove/backend/ops`'s `SESSION_EVENT_TYPES` | — | CLI | — | M3 | Command-line event stream |
| `session/get` | `{ session }` → `{ session, cursor, inputs, interactions, status? }`, reading pending letters, pending cards and live state from the hosted snapshot | — | CLI | — | M3 | Command-line session view |
| `session/keys` | `{ session, request_id, keys }` → `{}`, a short connection attaches the terminal, sends keys in order and releases after the target terminal responds; on rejection the common error `conflict` carries the reason | `no_terminal`, `archived` | CLI | — | M3 | Command-line keys |
| `session/task_output` | `{ session, task, after?, limit? }` → `{ items: string[], next? }`. At most the last 65536 UTF-16 code units of output, line by line newest to oldest, keeping ANSI. When there is no output, take `last_line`, and if that is absent too return an empty page | `unknown_task` | C·CLI | Paginated | M1 | Task detail, `cove bg output <session> <task-id>` |
| `session/monitor_events` | `{ session, task, after?, limit? }` → `{ items: { id?, seq?, at?, text }[], next? }`. Newest first, at most 4096 UTF-16 code units each. Without event records, take only `last_event_text` and the available `last_event_at` | `unknown_task` | C·CLI | Paginated | M1 | Monitor detail, `cove bg events <session> <monitor-id>` |
| `session/report_wait` | `{ session, input_id?, received?, phase? }` → `{}`. Renew a short wait or acknowledge a result. Pass the opaque `waiting_phase` from `session/read` as `phase` for a question. For an input-specific wait, `received` can repeat `input_id` | — | CLI | — | M3 | Command-line wait |
| `session/read` | `{ session, turns?, latest?, screen?, input_id? }` → `{ session, turns: { id, user: string[], replies: string[] }[], waiting_phase?: string, screen?: { cols, rows, lines: string[] } }` (`turns` defaults to 1; `latest` returns only the last reply of the most recent turn with a reply, preferring `phase: final`, and reading the previous turn while an in-progress turn has no reply yet; `cove read` uses `latest` by default in a terminal, in a pipe and with `--json`, while `--turns 1` returns the latest turn's input and all text replies. `send --wait` supplies `input_id` to obtain only its receiving turn and a `delivery` object with input state, return flag, receiving turn status and pending counts. The optional `wait_state` reports a waiting, exited or archived recipient even before the first input event reaches the hub. `cove wait` and `create --wait` read `turns: 1`, omitting `reply` when this turn has only tool calls; turns are read from the hub's hosted storage, so the conversation is readable even when the node is offline; `screen` asks the node for the terminal-visible screen, returning `host_unreachable` when the node is offline) | `no_terminal` | CLI | — | M1 | Command-line `cove read` |
| `session/create` | `{ request_id, device, agent, name?, title?: string, form?: "terminal", report?: boolean, report_wait?: boolean, place, subdir?, config?: Record<string,string>, service?, first_input?: FirstInput }` → `{ session: Session, first_input?: InputReceipt, worktree?: Worktree, report?: boolean }`. `place` = `{ worktree }` \| `{ new_worktree: NewWorktree }` (creating the worktree and opening the session is the same request, with rules the same as `worktree/create`) \| `{ workspace }` (a non-git directory). `name` is 1–32 lowercase ASCII letters, digits, `-` or `_`. The hub trims `title` and rejects a blank value. An explicit title starts as `user` for every caller and takes precedence over agent titles | `name_taken`, `agent_unavailable { agent, device, reasons }`, `service_not_for_agent`, `file_exists`, `branch_exists { branch }`, `branch_checked_out { worktree }`, `not_found` (unknown device, project, worktree or branch reference), `not_a_repo { message }` (selecting or creating a worktree in a plain directory), `conflict { message }` (duplicate worktree name in the CLI's current repository, use the worktree ID), `git_failed { message }`, `host_unreachable` (node offline), `launch_failed`, `worktree_created_session_failed { worktree }` (the node kept the new worktree after launch failed, retry with the same request ID to reuse it). If launch fails and the node confirms the checkout is clean with no untracked files or new commits, it removes the checkout and any branch it just created. The hub returns the launch error and the caller can resend directly. | C·CLI·T | — | M1 (`service` M6) | New session |
| `session/resume_preview` | `{ session }` → `{ needs: "ready" \| "checkout" \| "location", branch?, device_online, service_removed: boolean }` (for archived sessions; when `service_removed` is true clients first ask the user to choose a service or use the default subscription; an online pre-check disconnected mid-way returns `host_unreachable`) | `already_live` (session not archived), `not_resumable` | C | — | M1 | Session page (archived session's "Continue") |
| `session/resume` | `{ request_id, session, location?: "main" \| "new_branch", service?: provider_id \| null, config?, first_input? }` → `{ session, first_input?, dropped_name? }` (when the original name is taken it still resumes, clearing that session's name, and `dropped_name` is the original name. Unarchives and updates `opened_at`; `service` omitted = keep the original, `null` = use the agent's own subscription, an id = switch to this service; starts within the original `subdir` of the chosen checkout. When the original directory and branch are both gone, `new_branch` creates the original branch and original directory from the main checkout's HEAD) | `already_live` (not yet archived, including being closed), `location_required { branch }`, `service_removed` (the original service was deleted and no `service` was passed), `service_not_for_agent`, `agent_unavailable`, `launch_failed`, `not_resumable`, `file_exists`, `branch_exists`, `git_failed` | C·CLI·T | — | M1 | Session page |
| `session/mark_seen` | `{ session, seen_at }` → `{}` (only moves forward) | — | C | — | M1 | Session page; from M2 also withdraws this session's notifications on other clients, and takes its end out of the [inbox](inbox.md#1-what-is-in-it) |
| `session/switch_service` | `{ session, service: id \| null, model?, effort? }` → `{ pending: { service, model?, effort? } }` (switches on the next message; `pending_switch` is pushed with the `sessions` topic) | `service_not_for_agent`, `archived`, `service_removed` | C | — | M6 | Session page (model menu) |
| `session/switch_history` | `{ session, after?, limit? }` → `{ items: ServiceSwitchReceipt[], next? }`, newest to oldest by receipt id, including archived sessions and failure records. [Fields and replay rules](models.md#switch-receipt) | `not_found`, `invalid_params` | C | Paginated | M6 | Session page |
| `session/ops` | `{ session, after?, limit? }` → `{ items: { id, at, actor: Actor, method }[], next? }`: what agents in other sessions did to this session (reads `audit_log`) | — | C | Paginated | M3 | Session page |

- Timeline `item.body.type = "agent_message"` with `phase: "commentary"` collapses with tool steps, and `"final"` or absent is shown as an answer. `file:///absolute-path` in Markdown refers to the session's host and goes through the files pane's scope and permission checks. Reasoning `reasoning` without `text` shows only the elapsed time.
- The extra-directory trust box at startup is delivered via `interaction.dialog@1`. The desktop and iOS read the directory and confirmation text from `interaction.prompt` and send back the chosen option via `interaction/respond`. The allowed scope is `kind: "allow_session"`, and denial is `deny`.
- The desktop and iOS subscribe with the returned `session.id` after confirming `session/fork`. Both clients set `tail_turns` on the child’s first `session/subscribe` to the preview’s kept turn count (minimum 20, maximum 1000). Earlier turns page with `session/history`. `Session.origin.from_session` points at the parent session, and when the fork turn has entries `from_item` points at that turn's last item. Historical messages keep `body.origin` and `ext._cove.from`. When the hub temporarily cannot read the fork history, the confirmation can return a retryable `store_failed`. For this retryable error the protocol allows another confirmation with the same token and idempotency key while the parent is still at the preview position. Both apps start a fresh preview after any failed confirmation.
- Show by `input_id` as soon as sent. After the `session/prompt` receipt, track `input_updated.input`, matching the original message by `id` and discarding old ones by `rev`. When the request is rejected or the connection drops without a receipt, the client first keeps subsequent input locally, and resending uses the original number and original `parts`, with `replayed: true` meaning an existing record was returned. Changing the content under the same number reports `idempotency_mismatch`.
- Clients send an answer to an asynchronous agent message through `session/steer` or `session/prompt`. Both start with the session-scoped `input_id` of `async-reply:<item id>` and preserve `ext._cove_async.reply_to` on the input. The bridge deduplicates simultaneous answers and retries. The pending input and delivered user item identify the corresponding message across devices. Dismissing a question marks its inbox entry done without sending an answer. A conflicting request can carry an existing receipt in `data.current`. Match its input ID and target before using it. Only a confirmed final failure or cancellation permits an explicit new attempt using `async-retry:<n>:<item id>` starting at 1. An uncertain transport outcome keeps its ID. An explicit retryable refusal before acceptance uses the original input for up to five minutes. A failed input after acceptance follows the existing queue controls.
- `session.queue_paused.input_id` points at the input needing attention. Show the reason from the snapshot `inputs[]` or the event's `input.error.name`. Tapping resend brings back that id and `rev` via `input/resume.retry`. Only `failed && retryable` writes again, `unknown` only resumes the subsequent queue, and a late delivery confirmation also lifts that item's pause. On `stale_request`, refresh, see [Sending](sessions.md#resending-a-message).
- `Session.state.startup_blocked === true` means the agent is stuck on an unrecognized startup screen. Both clients hint to open the terminal (`terminal/attach`), and input keeps queueing. Replace the whole state by `session_updated.patch.state`, and remove the hint when the field is missing.
- After a project is removed, `session/resume_preview` checks only the original location and does not register the project. `session/resume` looks up the existing registration on the original device by the recorded project root, and re-checks out at the original path when necessary. Once the location is determined, a project lacking registration is appended to the device list automatically, and the resume uses the current project and checkout ids. When it is unregistered and the original directory is missing or inaccessible, it returns `not_resumable`.
- When `session/resume` omits `config.mode`, it keeps the permission mode in the session record. Passing only a model or level follows the same rule. `session/fork` inherits the parent session's permission mode at confirmation. Without a record, the mode is omitted. See [Sessions and terminals](sessions.md).
- When create, resume or fork has a `first_input`, the hub stamps the sender's `ext._cove.from` on the first input too. Both clients read that message's body and reply from the new session's `session/subscribe`.
- Turns inherited by a Claude Code fork omit `Turn.input`, and inherited user messages omit `body.input_id`. These numbers associate only with this session's input receipts. The desktop and iOS continue to show sources by the message's `body.origin` and `ext._cove.from`.
- The entry device for a new session is decided by the client. When changing devices, use the first non-home project and its main checkout, and take the first `installed: true` among Claude Code, Codex and agy in the order of `node.agents`. Read models, levels and permissions from the corresponding host's `bridge.lifecycle@1.agents[].config`. Initial model and level choices are in [models.md](models.md#7-operations-and-cli); when there are available models, always pass `config.model` and `config.effort`.

### 3.3 Projects and files (`_cove/worktree/*`, `_cove/repo/*`, `_cove/fs/*`, forwarded by hub to node)

Operations forwarded to the node in this section, except `fs/unwatch`, can also return retryable `rate_limited` if they wait 10 seconds for a [file operation slot](files.md#3-read-and-write-operations). The node leaves the request ID available for retry.

| Operation | Parameters → return | Errors | Who / permission | Page | M | Screen |
|---|---|---|---|---|---|---|
| `worktree/list` | `{ device?, after?, limit? }` → `{ items: Workspace[], next?, cursor }` (hub cache. Paginated first by device id ascending, then by in-device registration order or manually adjusted order. The cursor records device and position. On receiving removals or position changes in the `worktrees` push, refetch from the first page. Within each device, homes follow all projects. The first workspace without `home_topic` is the default project. A device with only homes has no default project. Git projects use `main: true` to find the main checkout, and ordinary directories have an empty `worktrees`) | — | C·CLI | Paginated | M1 | Session list (worktrees without sessions are listed too), new session, scheduled tasks |
| `worktree/create` | `{ request_id, ...NewWorktree }` → `{ worktree }`. The node validates the request before adding the checkout. If creation then fails, the node [tries to undo the add](sessions.md#worktree-management) and returns the original error. If Git refuses removal, the checkout and branch stay in place. | `file_exists` (the directory exists or the project has a checkout of the same name), `branch_exists { branch }` (the branch to create, or a local branch of the same name as a remote branch, already exists), `branch_checked_out { worktree }` (an existing branch is checked out by another worktree), `not_found` (the branch or `base` does not exist), `not_a_repo` (ordinary directory), `git_failed { message }` | C·CLI | — | M1 | New session |
| `worktree/remove` | `{ worktree, force?: boolean }` → `{}` (the hub forwards the resolved ID, the node keeps the branch) | `not_found` (unknown device, device mismatch, missing worktree or name lookup outside registered projects), `not_a_repo { message }` (name lookup in a plain directory), `conflict { message }` (duplicate name in this repository, use the worktree ID), `host_unreachable` (node offline or connection lost), `is_main_worktree`, `worktree_has_sessions { sessions: int }`, `uncommitted_changes { files: int }` (use `force` to discard), `git_failed { message }` | CLI | — | M1 | — (the app does not delete worktrees) |
| `fs/browse` | `{ device, path?, after?, limit? }` → `{ path, workspace?, items: { name, is_repo: boolean, workspace? }[], next?, drives?: { path, workspace? }[] }` (lists directories starting at home. A leading `~` path component names the device home. Only a Windows node includes available drive roots such as `D:\` on the initial request without `path` or `after`. The drive list is independent of item pagination. The hub marks imported directories, items and drive roots by device and real path, including directory symlinks. A replaced parent or changed protected path during browsing returns `path_denied`) | `path_denied`, `not_found` | C | Paginated | M7 | New session (“Import Project…”) |
| `repo/branches` | `{ workspace, query?, after?, limit? }` → `{ items: { name, remote?, worktree? }[], next? }`: the node runs git to list local branches (by name), then remote branches (by name, with `name` being `<remote>/<branch>` and `remote` set; a remote branch with an existing local branch of the same name only lists the local one, and `<remote>/HEAD` is not listed); `worktree` is the id of the worktree checking it out; `query` filters by case-insensitive name containment | `not_a_repo` (ordinary directory) | C·CLI | Paginated | M1 | New session (branch list in the new worktree form) |
| `repo/move` | `{ workspace, before? }` → `{}` (moves the project before `before` on the same device, or to the end if omitted. Succeeds when the position already matches or the anchor is itself; other projects keep their relative order. A home cannot be moved or used as an anchor) | `not_found` (the project or same-device anchor does not exist) | C·CLI | — | M1 | Reordering a device's projects (the hub's default order; the clients' session list keeps its own) |
| `repo/remove` | `{ workspace }` → `{}` (removes the device's registration by project id, keeping directories, all checkouts, branches and archived sessions. A re-import appends with a new id) | `repo_has_sessions { sessions: int }` (the ordinary directory, main checkout or any additional checkout still has unarchived or starting sessions), `not_found` | C·CLI | — | M1 | Remove project |
| `repo/add` | `{ device, path, create? }` → `{ workspace }` (a git repository or ordinary directory. An ordinary directory accepts sessions but no worktrees. The device expands a leading `~` as in `fs/browse`. With `create: true` it creates only the last directory under an existing parent before registration. A collision fails without importing) | `path_denied`, `not_found`, `file_exists` | C·CLI | — | M7 | New session |
| `fs/search` | `{ session, query, limit? }` → `{ items: { path, kind: "file" \| "dir" }[] }` (walks the session folder with the file system alone, skipping `.git` and paths matched by `.gitignore` files; omitting `limit` returns at most `fs_search_default_limit`) | — | C | First N | M1 | Session page (composer `@`) |
| `fs/list` | `{ session, path, only_changed?: boolean, after?, limit? }` (all file panel operations accept [home.files](topics.md) in `session`) → `{ items: { name, path, kind: "file" \| "dir" \| "link", size?, mtime, git?: "A" \| "M" \| "D" \| "U", has_changes?: boolean }[], next? }` | `path_denied`, `not_found` | C | Paginated | M6 | Files pane |
| `fs/read` | `{ session, path, offset?, length? }` → `{ content_base64, total_bytes, version, binary: boolean, editable: boolean, fs_edit_max_bytes?: number, eof: boolean }` | `path_denied`, `not_found`, `conflict` (changed during the read) | C | Per chunk | M6 | Files pane (preview, edit) |
| `fs/write_chunk` | `{ session, path, upload?, total_bytes, offset, content_base64 }` → `{ upload, offset }`. Starting at zero without an ID replaces any upload for the same session and path. Continue with the returned ID and next byte offset | `file_too_large`, `path_denied`, `read_only_path`, `rate_limited { retry_after_s }` | C | Per chunk | M6 | Files pane |
| `fs/write` | `{ request_id, session, path, text?, upload?, base_version: string \| null }` → `{ version }` (`null` = new file) | `file_changed { current_version }` (clients offer "Reload / Overwrite anyway / Save as a copy"), `file_exists`, `file_too_large`, `read_only_path` (outside the home directory), `path_denied` | C | — | M6 | Files pane |
| `fs/trash` | `{ session, path }` → `{}` (goes to the trash) | `read_only_path`, `path_denied`, `not_found` | C | — | M6 | Files pane |
| `fs/download` | `{ session, path }` → `{ download, size, mime, expires_at }`, then `GET /fs/downloads/{download}` (Bearer) | `path_denied`, `not_found`, `rate_limited`, `attachment_too_large` | C | — | M6 | Files pane (binaries, large files, images, PDFs) |
| `fs/watch` | `{ session, path }` → `{ watch }` (watches only an open directory or file, not recursive). Changes push `_cove/fs/changed` (§4.4) | `path_denied`, `not_found` | C | — | M6 | Files pane |
| `fs/unwatch` | `{ watch }` → `{}` (can only cancel a watch created on this connection) | — | C | — | M6 | Files pane |
| `fs/git_status` | `{ session, after?, limit? }` → `{ branch?, items: { path, status: "A" \| "M" \| "D" \| "U" }[], next? }` | `not_a_repo` | C | Paginated | M6 | Files pane (marks, "show only changed files") |
| `fs/git_diff` | `{ session, path }` → `{ untracked_version?: string, hunks: { old_start, old_lines, new_start, new_lines, lines: string[] }[] }` (relative to HEAD) | `not_a_repo`, `path_denied` | C | — | M6 | Files pane (marks beside line numbers, click-to-compare) |

Per files.md:
- **Paths** are always absolute paths on the node, in its platform's syntax (POSIX, or Windows drive-letter and UNC paths); the hub joins and matches them by the device's platform; the file tree only looks inside the session directory (the UI does not navigate upward), and the node's read/write scope is unchanged: the whole device is readable; **inside the home directory is writable**, outside it is read-only (`read_only_path`).
- Each time the node first resolves the real path (unwrapping symlinks) then checks against the confidential list (`~/.ssh`, `~/.aws`, `~/.gnupg`, keychains, browser profiles, `~/.cove/node`, the hub data directory, agent login files), returning `path_denied` on a hit. The list is a per-platform constant in the node.
- **The version** is the sha256 of the file content. Text above the lower of hello and `fs/read`'s `fs_edit_max_bytes` (32 MiB) is paged and view-only (`editable: false`). The hub uses 1 MiB for a node that omits the field. For saves send exactly one of `text` or a complete `upload`. Above `fs_chunk_bytes` (1 MiB) stage the UTF-8 bytes in chunks before the final write ([file operations](files.md)). A null byte in the first 8 KB makes it binary, and binaries go through `fs/download`.
- This is not a security boundary (connecting to a session means the terminal), only a guard against slips.

### 3.4 Devices (`_cove/device/*`, `_cove/node/*`, `_cove/client/*`, `_cove/agent/*`)

| Operation | Parameters → return | Errors | Who / permission | Page | M | Screen |
|---|---|---|---|---|---|---|
| `device/list` | `{ after?, limit? }` → `{ items: Device[], next?, cursor }` | — | C·CLI | Paginated | M1 | Devices, new session (device picker), scheduled tasks (device picker) |
| `device/get` | `{ device }` → `{ device }` | — | C·CLI | — | M1 | Devices (drawer) |
| `device/rename` | `{ device, name, version }` → `{ device }` | `name_taken` | C | — | M1 | Devices (drawer) |
| `client/create_pairing` | `{ request_id }` → `{ code, link, expires_at }` (one-time pairing code, 10 minutes, usable once; `link` is the pairing link with the code (§2), drawn as a QR code) | — | C | — | M1 | Devices (pair a client: QR code and link only) |
| `client/revoke` | `{ client }` → `{}` (revokes this client's credential, disconnects it, clears push registration) | `is_current_client` (logging out this machine uses `POST /auth/logout`) | C | — | M1 | Devices (client drawer "Unpair") |
| `node/create_join` | `{ request_id }` → `{ command, windows_command?, token, expires_at }` (`command` installs from sh and `windows_command` from PowerShell. Both omit the token. `token` is a one-time join token, 10 minutes, usable once; after running the command on a new device the script asks for it in the terminal, and the token never enters the command line, see [deployment.md](deployment.md#install-upgrade-and-uninstall)) | — | C | — | M7 | Devices (add node) |
| `node/remove` | `{ request_id, device }` → `{ ended_sessions: int }` (revokes the node credential; unended sessions on it are handled as closed: the node receives `node_removed` and ends the agents (ones offline at the time receive it on return), unanswered cards are cancelled, sessions are archived; history stays on the hub and remains readable, see [sessions.md](sessions.md#close-archive-and-resume); resending with the same request number returns the first result) | `is_hub_device` | C | — | M7 | Devices (drawer) |
| `agent/install` | `{ request_id, device, agent }` → `{ session }` (temporary terminal, clients `terminal/attach` directly) | `not_installable`, `setup_in_progress { session }` | C | — | M6 | Devices (agent page "Install") |
| `agent/update` | `{ request_id, device, agent }` → `{ session }` (the agent's own update command; running sessions keep the version they started with). A node older than this operation answers `invalid_params`. It reports no `latest_version`, so clients never offer it there | `not_installed`, `not_installable` (no update command), `setup_in_progress { session }` | C | — | M6 | Devices (agent page "Update") |
| `agent/login` | `{ request_id, device, agent }` → `{ session }` | `not_installed`, `login_not_supported`, `setup_in_progress { session }` | C | — | M6 | Devices (agent page "Login") |

- An observation hook on the local `cli.sock` receiving `{status:200,body:""}` only means the node has accepted it. Decision hooks' responses still carry the actual decision.
- In `doctor/run`, `hooks/<agent>`'s `reason` indicates the hook program or source entry point is unavailable. The node also records `agent_file_failed`, keeping the hook file's original text.
- `Device.node.agent_files[]` is the node's most recently reported configuration state, with `kind` being `hooks`, `skill` or `tools` (the entry for `cove mcp` in Antigravity's MCP file, only once it is there; `conflict` when something of the user's has the same name), each item carrying `agent`, `kind`, `state` and an optional reason. `kind` and `state` are open enums, and on receiving new values the original string is kept and the whole device info remains readable. When the trust configuration cannot be edited safely, `state: "needs_trust"` and `manual_trust: true` hint to go to the terminal and check the managed definition. The hub keeps the result in memory, and the node re-reports on reconnect.
- An online macOS node reports via `Device.node.login_keychain` the latest result of checking the login keychain in the terminal. `state` is `readable` (unlocked and readable), `unreadable` (cannot open, locked or unreadable), `no_desktop` (no desktop login), `mismatch` (login session mismatch), `busy` (session mismatch with a live terminal) or `unverified` (cannot verify). On failure, `action` gives a suggestion. When the field is missing or the state unknown, readability is not inferred.
- `Device` has no session field: the devices page shows no session counts (12-07). Device names are unique in the domain (case-insensitive): on pairing or joining with a duplicate, a suffix is added automatically (`iPhone (2)`); renaming into a duplicate returns `name_taken`. The CLI's `--on <device-name>` relies on it.

### 3.5 Domain (`_cove/domain/*`, `_cove/backup/*`, `_cove/update/*`, `_cove/audit/*`, `_cove/doctor/*`)

| Operation | Parameters → return | Errors | Who / permission | Page | M | Screen |
|---|---|---|---|---|---|---|
| `domain/get` | `{}` → `{ domain, cursor }` | — | C·CLI | — | M1 | Devices (hub drawer), settings (about) |
| `domain/rename` | `{ name }` → `{ domain }` (last write wins). A name set before the limit stays until the next rename | `name_too_long` | C·CLI | — | M1 | Devices (hub drawer) |
| `domain/set_logo` | `{ logo?: ref }` → `{ domain }`: an uploaded image of at most `DOMAIN_LOGO_MAX_BYTES` (512 KB); clients send a square of 256 × 256. Left out, the domain has no logo. A `ref` that is not an image returns `invalid_params` | `attachment_too_large` | C | — | M7 | Devices (hub page, the icon before the name) |
| `domain/update_settings` | `{ key: "backup" \| "connection" \| "automations", value, version }` → `{ domain }` (replaces the whole category; sent once per control changed in the drawer) | `invalid_settings { field }`, `dir_unwritable` | C·CLI | — | M1 | Devices (hub drawer: backup, connection and messages), scheduled tasks (pause all) |
| `backup/run` | `{ request_id }` → `{ domain }` (results pushed with the `domain` subscription) | `backup_in_progress` | C·CLI | — | M1 | Devices ("Backup and recovery key", "Back up now") |
| `update/check` | `{}` → `{ domain }`: starts a release check now (bypassing the automatic throttle) and answers once it has started; `domain.update.checking` is true until the result arrives on the `domain` subscription | — | C·CLI | — | M7 | Devices (version row "Check for Updates") |
| `update/start` | `{ request_id, version }` → `{ round: UpdateRound }`: answers once the round is recorded; how the hub's own update went follows with the `domain` subscription | `update_in_progress`, `no_update_available`, `version_changed { available }` | C·CLI | — | M7 | Devices (version row "Update all"); CLI `cove hub upgrade` |
| `update/retry` | `{ request_id }` → `{ round }`: **restarts the whole round** — a new round targeting all online devices not yet on the target version, skipping the hub if already updated | `update_in_progress`, `no_update_available` | C·CLI | — | M7 | Devices (version row "Retry") |
| `audit/list` | `{ session?, target?, after?, limit? }` → `{ items: AuditEntry[], next? }` | — | CLI | Paginated | M7 | `cove audit` filters on the target session or resource. The `actor` field identifies the caller |
| `doctor/run` | `{ device?, fix? }` → `{ checks: { scope, name, ok, reason? }[] }` | — | CLI | — | M7 | `cove doctor` checks the hub, the target node, the three agents' hooks and skills, and hc: service registration, login session and login keychain on macOS, pipe access on Windows. The default is the calling device. `--fix` repairs managed files and can restart idle hc to correct a login session mismatch |

- When the macOS node lacks the hc job registered by Cove, it returns `scope=node`, `name=hc_service_not_registered`, `ok=false`, with the install command in `reason`. In that case `--fix` does not restart hc.
- The macOS node checks the `scope=node`, `name=hc_gui_session` row independently. On an audit session mismatch, `reason` starts with `hc_gui_session_mismatch`, and when it cannot be verified, with `hc_gui_session_unavailable`, followed by a suggestion. Confirming inside hc that the login keychain is unreadable reports `hc_keychain_unreadable`, and a failure of the probe itself reports `hc_keychain_unavailable`. It returns `ok=true`, `reason=repaired` only when both the new core and the current holder pass the desktop audit session recheck and the login keychain is readable. Repair conditions are in [Terminal host](terminals.md#3-the-herdr-core-adapter).
- On Windows the node checks `scope=node`, `name=hc_pipe_access` by dialing the pipe without starting hc. It reports `ok=true` when the pipe opens; otherwise `reason` starts with `terminal_host_access_denied` (hc is running with higher privileges or the pipe is busy; start it from a normal terminal or let the node start it) or `terminal_host_unavailable` when no pipe exists.
- Recovery key export and restore: no operation exists; only the command line `cove hub …` on the hub device, and there is no export button in the app.
- "Log out of domain" uses `POST /auth/logout` (§5): it logs out only on this client and deletes this domain, leaving other clients unaffected.

### 3.6 Providers and models (M6)

Model names are validated with `ModelName` exported from `ops/`, and native configuration is parsed with `configureProvider`. Failures return only fixed error names and the field in error; rules in [Model access](models.md#3-registering-providers-and-models).

| Operation | Parameters → return | Errors | Who / permission | Page | Screen |
|---|---|---|---|---|---|
| `provider/list` | `{ agent?, after?, limit? }` → `{ items: Provider[], next?, cursor }` | — | C·CLI·T | Paginated | Model services, model menu |
| `provider/create` | `{ request_id, name, agent, config_text, api_key? }` → `{ provider }` | `name_taken`, `invalid_secret { field }` | C·CLI | — | Register provider |
| `provider/update` | `{ provider, version, name?, config_text?, api_key? }` → `{ provider }`. Omitted credentials are kept | `name_taken`, `invalid_secret` | C·CLI | — | Edit provider |
| `provider/remove` | `{ provider }` → `{}` | — | C·CLI | — | Delete provider |
| `model/list` | `{ provider?, after?, limit? }` → `{ items: ProviderModel[], next? }` | — | C·CLI·T | Paginated | Provider's models |
| `model/create` | `{ request_id, provider, ...ModelFields }` → `{ model }` | `name_taken`, `service_removed` | C·CLI | — | Register model |
| `model/update` | `{ model: id, version, ...ModelFields to change }` → `{ model }` | `name_taken`, `service_removed` | C·CLI | — | Edit model |
| `model/remove` | `{ model: id }` → `{}` | — | C·CLI | — | Delete model |
| `model/menu` | `{ device, agent, provider?, after?, limit? }` → `{ provider: id or null, name: string or null, items: MenuModel[], next? }` | `service_not_for_agent`, `service_removed` | C·CLI·T | Paginated | New session and session page |

Omitting `provider` returns the subscription group, with every page carrying `provider: null` and `name: null`. Clients identify the subscription group by `provider === null` and show the title in the local language. Provider groups return the registered id and name. When choosing a model, pass the raw model name and level. The `service` field of create, resume and service switch is the provider id. Create and resume use `config.model` and `config.effort`, and when a third-party model is omitted the earliest valid registration is taken. Credentials return only the suffix. Registration and native configuration formats are in [Model access](models.md).

### 3.7 Scheduled tasks (`_cove/task/*`)

When the `automations` module is off, all task operations return `module_disabled`. Both the app and the CLI can create and change tasks ([schedules.md](schedules.md#4-operations-and-cli)).

| Operation | Parameters → return | Errors | Who | Page | Screen |
|---|---|---|---|---|---|
| `task/list` | `{ after?, limit? }` → `{ items: Task[], next?, cursor }` | — | C·CLI | Paginated | Scheduled tasks (list, sidebar rows, red dot) |
| `task/get` | `{ task }` → `{ task, next_runs: timestamp[] }` (the next 3 computed by the hub) | — | C·CLI | — | Scheduled tasks (task page) |
| `task/create` | `{ request_id, name, triggers, action, max_running?, when_full?, close_session?, same_session?, report?, paused?: boolean }` → `{ task }` (`max_running` defaults to 1, and stays 1 for a task that writes to a session; `when_full` to `queue`; `close_session` and `same_session` to false: only a task that opens sessions with an agent can set them, and one session needs `max_running` 1) | `invalid_rule { reason }`, `device_not_usable`, `attachment_unavailable` | C·CLI | — | Scheduled tasks (create) |
| `task/update` | `{ task, changes: Partial<{ name, triggers, action, max_running, when_full, close_session, same_session, report }>, version, explicit_change?, request_id? }` → `{ task }` (set the flag to remove an event trigger or topic) | `invalid_rule`, `device_not_usable`, `attachment_unavailable` | C·CLI | keyed with request_id | Scheduled tasks (edit) |
| `task/delete` | `{ task }` → `{}` (deletes run records too) | — | C·CLI | — | Scheduled tasks |
| `task/duplicate` | `{ request_id, task }` → `{ task }` (a paused copy) | — | C | — | Scheduled tasks |
| `task/pause` | `{ task }` → `{ task }` (stops immediately) | — | C·CLI | — | Scheduled tasks |
| `task/resume` | `{ task }` → `{ task }` (a one-time task whose time has passed cannot be resumed) | `once_done` | C·CLI | — | Scheduled tasks |
| `task/run` | `{ request_id, task, event? }` → `{ run }` (event tasks default to the latest match) | `no_matching_event` | C·CLI | — | Scheduled tasks (run now) |
| `task/cancel_run` | `{ run }` → `{ run }` (takes a queued run out of the queue: `skipped`, reason `cancelled`) | `run_started` | C·CLI | — | Scheduled tasks (queued runs) |
| `task/runs` | `{ task, after?, limit? }` → `{ items: TaskRun[], next?, cursor }` (newest first) | — | C·CLI | Paginated | Scheduled tasks (run records) |
| `task/preview` | `{ rule, timezone, count?: 1..10 }` → `{ next: timestamp[] }` (default 3; clients do not compute it themselves) | `invalid_rule { reason }` | C | — | Scheduled tasks (create, edit) |
| `task/mark_seen` | `{ task }` → `{ task }` (clears the "unseen failure" red dot) | — | C | — | Scheduled tasks (opening the task page) |

- Run reasons are in `TASK_RUN_REASONS` (`ops/types/task.ts`); a launch can also fail with the name of an error. What each means is in [schedules.md](schedules.md#3-runs). Rule text ("every Saturday 18:00") is worded by clients per a shared use case; the hub only computes times.

### 3.8 Notifications and presence (M2; notification switches M1)

| Operation | Parameters → return | Who / permission | Screen |
|---|---|---|---|
| `push/register` | `{ token, environment: "production" \| "sandbox", public_key, key_id }` → `{}`. token is a hex byte string, the public key standard padded base64 of 32 bytes, and `key_id` 1–64 characters. Encryption is fixed as X25519 + HKDF-SHA256 + AES-256-GCM; payload and fixed vectors are in [Push](push.md#apns-payload-and-decryption). `key_id` is written into the push payload, and the notification service extension finds the private key in the shared keychain by it, showing a notification without a body when it cannot | C (iOS); `self` | App launch, token change, key change |
| `push/unregister` | `{}` → `{}` | C (iOS); `self` | Logout |
| `client/notify_prefs` (M1) | `{}` → `{ prefs }` | C; `self` | Settings (notifications) |
| `client/set_notify_prefs` (M1) | `{ prefs: { pending, done, error, sound } }` → `{ prefs }` (all on by default per client, the sound switch independent of categories) | C; `self` | Settings (notifications) |
| `presence/report` | `{ active: boolean, foreground_session?: id \| null, foreground_sessions?: id[] }` → `{}` (core: works with push off; `foreground_sessions` names every session on screen when there are several, up to 8; reported by the app on foreground/background transitions and session changes, and by the desktop when whole-machine idle crosses the threshold; `active: false` is reported immediately on backgrounding. What is on screen counts as seen for notifications and for ends in the [inbox](inbox.md#1-what-is-in-it)) | C; `self` | Both clients, no UI |

### 3.9 Plugins, topics and the CLI

- The operations, topics and errors of plugins (`_cove/plugin/*`, M5) are in [plugins.md §5](plugins.md#5-operations-topics-and-errors), those of session topics (`_cove/topic/*`, M8) in [topics.md §4](topics.md#4-operations-topic-and-error), those of the inbox (`_cove/inbox/*`, M9) in [inbox.md §4](inbox.md#4-operations-and-topic). Only app clients can fetch a plugin card and decide on the stored arguments with `plugin/approval` and `plugin/answer`. The latter can wait for 60 seconds of execution and session delivery, so the app timeout is 105 seconds. A requesting tool waits up to 15 seconds for preview plus 40 for a quick result. The hub stamps `ext._cove.delivery` with caption `text` and event `cards` only for an input whose id, caller scope and digest match its `plugin/deliver` receipt. Plugin events use the [pending alert payload](push.md#triggers-and-filtering).
- Descriptions of CLI subcommands (`cove ls`, `cove create`, `cove send` …) are generated from `ops/`, and each call is issued as the operation of the same name or per the whitelist in `ops/abp-policy.ts`; commands such as `cove wait` and `cove close <session>...` combine existing read operations and multiple write calls in the CLI, without a separate interface.

## 4. Subscriptions and events

### 4.1 Session list (`_cove/session/list` + topic `sessions`)

- **Initial value**: `_cove/session/list { limit: 200 }`, paging through (active ascending by `opened_at`). Archived sessions are only paged when the user opens the archive (`archived: true`, descending by `archived_at`).
- **Subscribe**: `_cove/watch { subscriptions: [{ topic: "sessions", after: cursor of the first page }] }`.
- `CoveSession.background` in the first list and in increments shares the same source. Absence means no background information. `count` is the known number of active outermost rows, including foreground subagents, deduplicated by row even when `incomplete`. `status` prefers `waiting`, otherwise `running` when there are active rows. Counts, priority and detail pagination are in [Background in a session](sessions.md#background-in-a-session).
- **Home identity**: `CoveSession` and `CoveWorkspace` carry optional `home_topic` and `home_name`, retained after dissolution. **What is pushed**: `_cove/changed { topic: "sessions", upserts: CoveSession[], removes: session_id[] }`.
- **When it is pushed**:
  - a summary field changed (state, title, last activity, latest turn) — position unchanged, clients update in place;
  - newly opened, resumed (`opened_at` changed), archived (moved out of active);
  - another client's `mark_seen`: only `seen_at` changes.
- **Numbering**: one stream for the whole domain, `cursor = { epoch: hub's startup number, seq }`, with `seq + 1` per change; every connection receives all changes, so it is also continuous on every connection.
- **Catching up**: on reconnect, resubscribe with the last applied cursor as `after`. The hub keeps the most recent `WATCH_REPLAY_MAX = 1000` in memory (following ABP `session/subscribe`'s replay, without a separate `synced` notification):
  - **The reply's `cursor` is the stream's current position**, not the position the client has caught up to. A new subscription without `after` starts here, and later changes have `seq` greater than it.
  - **Replay is possible** (`reset: false`): the changes missed after `after` are pushed in order immediately **after** the reply (each `_cove/changed` carries its own `cursor`, `after.seq < seq ≤ reply cursor.seq`), and only then do new changes follow. On receiving the reply, clients must **not** set the local cursor to the reply's `cursor`, or replay would be discarded as duplicates; instead apply item by item and advance the local cursor each time, and the local cursor reaching the reply's `cursor` means replay is done. Only `seq` not greater than the local cursor is a duplicate and is discarded.
  - **Replay is impossible** (`reset: true`): a wrong `epoch` (the hub restarted), `after` newer than now, or too old and already incomplete — none are replayed. The subscription still takes effect; clients discard this topic's local data, refetch the list, take the list's returned `cursor` as the local cursor, and discard changes arriving meanwhile whose `seq` is not greater.

### 4.2 `_cove/watch`: the remaining topics

- `_cove/watch { subscriptions: { topic, key?, after?: Cursor, live?: boolean }[] }` → `{ subscriptions: { topic, key?, cursor, reset: boolean }[] }`.
- A topic can belong to a module (`TOPICS[topic].module` in `ops/watch.ts`; `tasks` and `task_runs` belong to `automations`, `plugins` and `plugin_events` to `plugins`, `session_topics` to `topics`). When that module is off, a request subscribing to it is refused whole with `module_disabled { module }`. Clients leave out the topics of modules that `_cove/hello` does not list, so one missing module never costs them the other lists.
- `_cove/unwatch { subscriptions: { topic, key? }[] }` → `{}`.
- Push: `_cove/changed { topic, key?, cursor, upserts?: object[], removes?: string[], value?: object }`.
- Numbering and catching up are the same as §4.1 (numbered by "topic + key"): each subscription's `cursor` in the reply is that stream's current position, and replayed changes arrive after the reply. The list operation's returned `cursor` is the subscription starting point, so listing then subscribing misses nothing.
- When a project is removed, `worktrees`' `removes` carries the project id. When removal or reordering changes other projects' positions, the same notification's `upserts` carries those projects with their new `position`. Clients merge by id and display by device and position. An in-progress list refetches from the first page.
- Initial values pushed immediately on subscription (`device_resources`) likewise arrive after the reply.

| topic | key | Where the initial value comes from | What is pushed | When pushed | M |
|---|---|---|---|---|---|
| `sessions` | — | `session/list` | See §4.1 | See §4.1 | M1 |
| `devices` | — | `device/list` | The whole `Device` / removed ids | Registration, rename, node online/offline, login keychain check, agent probe result changed, agent install or login starting and ending, update state changed, client pairing revoked and online/offline | M1 |
| `device_resources` | — | Pushes the latest value of all devices once on subscription | `value: { [device]: Resources }` (only devices that changed this time) | Every sample. Nodes report every 5 seconds while a `live: true` subscription exists, otherwise every 60 seconds | M1 |
| `domain` | — | `domain/get` | The whole `Domain` (`value`) | Domain rename, logo change, settings change, address change, backup start and end, a new version, check start, check failure or recovery, every step of all-updates | M1 |
| `worktrees` | — | `worktree/list` | The whole `Workspace` / removed ids | Changes reported by the node | M1 |
| `services` | — | `provider/list` | The whole `Provider` / removed ids | Provider changes, and refetching models after in-group model changes | M6 |
| `tasks` | — | `task/list` | The whole `Task` / removed ids | Changes; every run starting and ending | M4 |
| `task_runs` | task id | `task/runs` | The whole `TaskRun` | Start, end | M4 |

- `device_resources` is not replayed: resubscribing gets all the latest values. Clients subscribe on connecting (`live: false`, enough to light the domain red dot); when the devices module is visible (and the app is in the foreground) they resubscribe with `live: true`, switching back on leaving. Opening the module sends no release check.
- `domain/get` returns existing state immediately without starting a release check. `update/check` starts one now, bypassing the throttle, and a running check is shared; `update.checking` is true while it runs. Check failures only give a category in `update.check_error`, recovery omits both `check_error` and `checking`, and a failure does not affect the cached version. Update progress takes the first screen from `domain/get`'s `domain.update`, then subscribes to `domain` for the whole round and hub steps and to `devices` for each node's `node.update`. When a node is offline it also returns the domain's latest round state, omitting the field for targets still awaited. When a hub upgrade hits an unexpected internal error, the round is marked failed and the operation returns `internal`. Reconnects replay changes by cursor or reread the snapshot, and nodes that catch up updates after being offline do not change completed rounds' counts. Removing a node within a round ends its target and counts it as failed.

### 4.3 Credential revocation, hub restart: the gateway cleans up the connection

- **Client credential revoked** (`client/revoke`, restore): first push `_cove/connection/closing { reason: "credential_revoked" }` then close the connection (`/notify` likewise pushes then closes). Clients delete this domain's cache and credential and return to pairing. Those that miss this (offline at the time) get `401` from `/abp` and `/notify` on reconnecting, with the same error name `credential_revoked`.
- **Hub restarting (upgrade)**: push `_cove/connection/closing { reason: "hub_restarting" }`, and clients reconnect with backoff as usual.
- **Hub address changed**: the `domain` topic carries `addrs` and optional `relay_addr`. Clients save them together and follow [Networking and TLS](deployment.md#networking-and-tls).

### 4.4 Other notifications

| Notification | Parameters | When | Who receives | M |
|---|---|---|---|---|
| `_cove/code/used` | `{ kind: "client" \| "node", request_id }` (`CodeUsed`) | The pairing or join transaction commits successfully | All connections in this domain that completed the handshake for the client that requested the code | M7 |
| `_cove/fs/changed` | `{ watch, paths: string[] }` (paths only, no content) | The watched directory or file changed (merged by the node within 500 ms); an agent turn ending also pushes once to refresh git status | Subscribed connections | M6 |
| `_cove/session/launch_progress` | `{ request_id, stage, worktree_name?, agent?, copy?: { bytes, total_bytes? } }` (`SessionLaunchProgress`, total regular file bytes measured at source before transfer) | See [Create, message, queue and interrupt](sessions.md#create-message-queue-and-interrupt) | The initiating connection. Writes to a moving main return retryable `conflict { reason: "topic_moving" }` | M1 |
| `_cove/agent/login_hinted` | `{ session, kind: "url" \| "device_code", url?, code? }` | A login link or device code is recognized in temporary terminal output | The connection that initiated this login | M6 |
| `_cove/connection/closing` | `{ reason }` | See §4.3 | That connection | M1 |

- `_cove/code/used` goes over `/abp` and needs no subscription. `client` corresponds to `client/create_pairing` and `POST /auth/pair`, `node` to `node/create_join` and `POST /node/join`. `request_id` is taken as is from the issuing request. It matches the code currently displayed by the connection's domain, code kind and request number, and only then shows "Expired", ignoring duplicate and late notifications. Failed redemptions, merely adding a device, reconnects and codes issued via the management socket do not trigger it. On reconnect, call `request/get` for codes still displayed and not yet expired, checking `op` and `code_used`. Expiry follows the `expires_at` of the issuing reply.
- Launch progress `stage` is `creating_session` (the hub starts handling the create), `creating_worktree` (with the determined `worktree_name`), `starting_agent` (with ABP's `agent` id) and `resuming_session` (resume). Only steps actually taken are sent. Notifications are not written to history, not broadcast, and not resent when replaying an existing reply. Clients end this progress when the request ends, errors or the connection drops, ignoring notifications that cannot be associated.
- **Desktop system notifications do not go over `/abp`**; they use `GET /notify` (§5.1): the main process receives them directly and can pop them even with the window closed. Events:
  - `sync { items: Posted[] }`: on every connection (including reconnects), first pushes **all notifications assigned to this computer and not yet withdrawn**. The main process compares them with what has been popped locally: ones not in it are closed, ones never popped are popped, and ones already popped are not popped again. `Last-Event-ID` is not used, so ones answered elsewhere during a disconnect can also be withdrawn.
  - `posted Posted`: first delivery or a silent replacement. With `previous_id`, the old id is removed and the local record updated, with `sound` false.
  - Every `hello.constants.notify_heartbeat_ms` writes the SSE comment `: ping`. The main process resets the read timeout on any byte, and reconnects after two consecutive intervals without bytes. `presence_report_interval_ms` and `push_escalate_ms` are the continuous-activity report interval and the away threshold respectively.
  - `withdrawn { ids }`: answered, seen, or handled elsewhere.
  - `Posted = { id, kind: "pending" \| "done" \| "error", session, title, device, agent?, interaction_kind?, background?, task?, preview?, request?, interaction?, occurrence?, previous_id?, sound }`: `title` is the session title, `device` the device name, `agent` the session's agent id, and for pending ones `interaction_kind` takes ABP's card type. `preview` is the question text, the dialog or form title or description, the plan title, the reply's first sentence or the error summary (at most 140 characters). `interaction` + `occurrence` locate the card. For ordinary notifications, `request` is the card or turn id. The domain is determined by this stream itself, and copy is localized by `kind`.
  - Dialog confirmations and forms both send `kind: "pending"`. The desktop `Posted` and the phone's encrypted body `PushBody` both use `interaction_kind` to indicate the request type, with dialog confirmations as `dialog` and forms as `form`. `preview` first takes the request title `title`, then the description `prompt`, and is omitted when both are empty. Tapping in handles it in the session, see [Push](push.md#triggers-and-filtering).
  - The desktop `Posted` and the decrypted phone `PushBody` may carry `background: { task, kind, root_agent? }`. `task` is the actual item id, and `kind` follows ABP's background kind. A subagent's pending card carries its id and `kind: "subagent"`, and is still answered with the original card. Nested items use `root_agent` to locate the outermost agent. A failed turn or a confirmed failure to deliver a user input sends `error` with the failure reason when available. Tool exits and background failures are silent. `task: { id, reason? }` marks a scheduled task's own notification. See [Push](push.md#triggers-and-filtering).
- Events inside a session all go through ABP (`session/event`, `session/status`, `session/item_stream`, `terminal/*`), and catching up follows ABP's `session/subscribe { after }`. After declaring `session.status@1`, the subscription snapshot's `status.awaiting_prompt` and the same-named field in `session/status` being `true` means the Bridge is still waiting for the first prompt box; `null` in increments clears it.

## 5. HTTP entry points

All HTTPS (self-signed certificate, pinned by public key fingerprint on clients and nodes). Credentials go only in `Authorization: Bearer …`, never in the query string.

### 5.1 For clients

| Method path | Auth | Request → response | Errors | M |
|---|---|---|---|---|
| `GET /auth/info` | None | → `{ hub_id, domain_name, hub_version, api: { min, max }, min_client: { desktop, ios }, latest_client?, setup_done }` | `rate_limited` | M1 |
| `GET /releases/{version}/macos-arm64/Cove.zip` | None | → verified Mac update ZIP from the cache. Requests never start or wait for an upstream pull. | 404 `not_found` on a cache miss | M1 |
| `GET /releases/{version}/macos-arm64/Cove.zip.sshsig` | None | → cached OpenSSH Ed25519 signature of that ZIP, subject to the same verification and cache rules | 404 `not_found` on a cache miss | M1 |
| `POST /auth/pair` | None (pairing code in the body) | `{ code, client: ClientInfo }` → `{ credential, client_id, device_id }` (the code is marked used; a duplicate device name gets a suffix from the hub) | `code_invalid` (no such code or already used), `code_expired`, `setup_not_done` (`cove hub setup` has not run), `rate_limited { retry_after_s }` (by source address), `client_outdated { min_version }` | M1 |
| `POST /auth/logout` | Bearer | → `204` (revokes this credential, clears push registration) | — | M1 |
| `GET /abp` | Bearer | WebSocket upgrade | `401 { error: { name: "invalid_credentials" \| "credential_revoked" } }` | M1 |
| `POST /presence` | Bearer | The desktop main process reports `{ active: boolean }` after this domain's `sync`, 204 on success. The report binds to the client's latest `/notify` stream and is cleared when the stream breaks. Windows report `foreground_session` separately via `/abp`, and the two are unioned | `invalid_credentials`, `credential_revoked`, `module_disabled`, `forbidden` (including having no stream for this client), `invalid_params` | M2 |
| `GET /notify` | Bearer | `text/event-stream`, events in §4.4; pushes `sync` on connecting, and reconnects as usual after a break (no `Last-Event-ID`) | `invalid_credentials`, `credential_revoked`, `module_disabled`, `forbidden` | M2 |
| `POST /files/uploads` | Bearer | `{ name, mime, size }` → `201 { upload, offset: 0, max_bytes }` | `attachment_too_large { max_bytes }` | M1 |
| `PATCH /files/uploads/{upload}` | Bearer | `Upload-Offset` header, body is bytes → `204` + `Upload-Offset`; the last chunk → `200 { ref, kind: "image" \| "file", mime, size, name }` (the hub checks the type by file header) | `offset_mismatch { offset }`, `attachment_too_large` | M1 |
| `HEAD /files/uploads/{upload}` | Bearer | → `Upload-Offset` (ask how much has been received before resuming) | `not_found` (cleared after `UNSENT_UPLOAD_TTL_MS`) | M1 |
| `GET /files/{ref}` | Bearer | Supports `Range` → bytes. A `tool-` reference is available only to app clients while its approval is pending | `not_found`, `forbidden` | M1 |
| `GET /fs/downloads/{download}` | Bearer | Supports `Range` → bytes (a complete read arriving before the first chunk can be relayed in real time, afterwards the staged bytes can be read or resumed) | `not_found`, `expired`, `host_unreachable` | M6 |

`GET /notify` and `POST /presence` are limited to desktop clients. Notification HTTP routes check credentials first, then the module. Error bodies are `{error:{name,retryable,...}}`. Invalid or revoked credentials return 401, and a disabled module returns 409 with `module:"push"`.

- **`/abp` authorizes first, then looks at `Upgrade`**: when the credential is wrong, a request with or without `Upgrade` returns `401` and the error body `{ error: { name, retryable } }`; a correct credential without `Upgrade` returns `426`. Clients that cannot read the response body of a WebSocket handshake (such as iOS's `URLSessionWebSocketTask`), after a rejected handshake, send one `GET /abp` without `Upgrade` using the same credential and the same pinning, and read the error name from the 401 body; a `426` means the credential is valid, and they reconnect with backoff as usual. `/notify` is an ordinary `GET` anyway, and its error body is directly readable.

`ClientInfo` is `{ kind: "desktop" | "ios", app_version, device_name, platform, os_version, model?, hardware_id?, client_id? }`. The desktop includes `hardware_id` when readable. A client re-pairing supplies `client_id` to reuse the existing client and device.

### 5.2 For node

| Method path | Auth | Request → response | M |
|---|---|---|---|
| `GET /install.sh` | None | → script that downloads and verifies the platform release and installs it in `~/.cove/bin`. A five-second connection timeout advances to the next address immediately. Empty replies, stalls after connecting and HTTP 408, 429 or 5xx trigger [up to two retries at the same address](deployment.md#install-upgrade-and-uninstall). The script reads the join token from `COVE_JOIN_TOKEN` or the terminal and passes it to `cove node join --token-stdin` on standard input, never in the URL or arguments. The hub does not consume it until the join succeeds and its transaction commits | M1 |
| `GET /install.ps1` | None | → ASCII PowerShell script for Windows x64, served as `text/plain; charset=utf-8`. Same pin, retries and token handling as the shell script. Verifies the OpenSSH signature for a signed release and installs `cove.exe` and registers the current user’s logon task | M1 |
| `GET /releases/{version}/{os}-{arch}/cove`, `.sig`, `.sshsig` | None | → verified binary, raw Ed25519 signature or OpenSSH Ed25519 signature. `Range: bytes=N-` answers 206 with the rest of a cached file, or 416 with its size when nothing is left; other ranges are ignored. A failed on-demand pull or a wait over five minutes returns HTTP 503 with `{ error: { name: "release_check_failed", retryable: true, reason, message } }`. An unknown path or missing file without a pull failure returns 404 `not_found` | M1 |
| `POST /node/join` | Join token (body) | `{ token, node_version, hostname, platform, arch, os_version, model?, hardware_id?, install }` → `{ credential, device_id, host_id, hub: { id, addrs, relay_addr?, fingerprint } }` (a device re-joining after removal keeps its original `device_id` and `host_id`; duplicate device names get a suffix); errors `token_expired`, `token_used`, `rate_limited` | M1 |
| `GET /node` | Node credential | WebSocket upgrade, control connection (§6); when the device has been removed, a credential revoked at removal still upgrades, and the hub sends one `node_removed` then closes | M1 |
| `GET /node/link/{link}` | Node credential | WebSocket upgrade, the raw bytes of one ABP link | M1 |
| `PUT /node/files/uploads` | Node credential | `?name=file-name` with optional `&transfer=id` for a [plugin call](plugins.md#4-tools-for-agents), or `?discard=id` to abandon a batch, and `Content-Length`, body is file bytes, returning the same `{ ref, kind, mime, size, name }` as client uploads | M3 |
| `GET /node/files/{ref}` | Node credential | → attachment bytes and `Content-Type` (only attachments used by sessions on this node, or attachments of the in-flight launch's first input sent to this node) | M1 |
| `PUT /node/blobs/{download}` | Node credential | Body is chunked file bytes, limited to the node the slot specifies, `204` on success | M6 |
| `GET /healthz` | None | → `200 { "status": "ok" }` (does not expose the version) | M1 |

In M1 the hub and node are on the same machine: with a direct install, `cove hub setup` issues the credential to the local node directly; with a Docker deployment the hub is in the container, and `setup` prints an install command and one-time join code for the host-machine node to join through `/install.sh` and `/node/join`, with the resulting credential usable to report the host machine's address to the Docker hub. Paired clients generate install commands and one-time join codes for other nodes via `_cove/node/create_join`.

## 6. Node control protocol

Each frame is one JSON text message `{ type, id?, ... }`; ones requiring a reply carry `id`, and the reply is `{ type: "<original type>_result", id, ok, result? | error? }`. Defined with zod, `snake_case`. When the control connection breaks, the hub closes all of this node's links (`/node/link/*`), and the aggregator records its host as unreachable; after the node reconnects the control connection, the hub requests new links with `link_open`.

**node → hub**

| type | Content | When |
|---|---|---|
| `hello` | `{ protocol: { min, max }, node_version, hostname, platform, arch, os_version, model?, hardware_id?, install, topic_homes?: boolean }` | First frame after connecting |
| `archived_sessions` (reply required) | `{ sessions: string[] }` → `{ archived: string[] }` | In batches at node startup, verifying terminals still running on the host, 1 to 200 sessions per batch. The hub returns only session ids belonging to the connecting device, already archived and not temporary terminals |
| `host_addresses` | `{ hosts: string[] }` (unicast IPs or domain names, no port) | First report after receiving `report_host_addresses: true`, and whenever the address set changes. The hub accepts it only on the current control connection of an authorized host machine |
| `resources` | `{ sample: Resources }` | At the interval given by the hub |
| `agent_files` | `{ files: AgentFileStatus[] }` | Reports the three agents' configuration state on startup alignment, diagnostics and reconnects |
| `login_keychain` | `{ check: { state, action? } }` | Checked when the macOS node first connects; if the terminal host was not ready at the time and the check failed, it rechecks once after first obtaining the terminal list. Re-reported on reconnect, and `doctor/run` rechecks actively. The hub keeps it only on the current connection |
| `agents_probed` | `{ agents: DeviceAgent[] }` (full) | At startup, every 10 minutes, when a temporary terminal starts or ends, when a newer agent version is found, and before starting a session; sent only when changed. The hub keeps `latest_version`, `setup`, `failed_setup` and `finished_setup` in memory, only while the node is connected |
| `worktrees` | `{ workspaces: Workspace[] }` (full; each Git project also carries `local_branches?: string[]`, for the hub to pre-check archived sessions while offline) | On connecting and on changes; an empty list is reported too |
| `outbox_state` | `{ pending_bytes, error?: "outbox_disk_full" \| "outbox_permission" }` | On error or recovery |
| `launch_params` (reply required) | `{ session, launch_id? }` → `{ worktree?, subdir?, env: Record<string,string>, settings_file?: object, args?: string[], scrub?: string[], model_catalog?: { models: object[] }, tools?: true, skills?: { plugin, text }[] }` | After the launcher receives ABP's `launch` and before starting the agent; `launch_id` is taken from `launch.ext._cove.launch`. The hub verifies the in-flight launch's `launch_id`, the authenticated node and the session; create and fork bind the session when parameters are first claimed. Only the matching in-flight launch can decrypt a valid service's key. Without an in-flight record, it returns the working directory for a subscription session's node by the `sessions` row only. `worktree` is the checkout id verified for this launch, or the project id when resuming an ordinary directory, and `subdir` is the working directory relative to that checkout or ordinary project |
| `cli_call` (reply required) | `{ identity, op, params }` → the op's result. `op` is a Cove operation name without the `_cove/` prefix or a §3.1 whitelist method. `identity` = `{ kind: "session", session }` (the node has verified the session runs locally, and the hub verifies the session's device) \| `{ kind: "device" }` (the device itself, without a session number). When the CLI creates a session the node fills `agent` from the calling session; the hub takes the default device from the node connection, and an explicit device may be written by name. The CLI may pass `place: { cwd, local_cwd?, worktree?, new_worktree? }`; `worktree/create` and `repo/branches` do not pass `workspace` but instead `{ cwd, local_cwd?, device? }` (`worktree/create` also has `name` and `branch`), and the hub replaces it with the workspace the directory is in. The CLI also passes that directory context with `worktree/remove`. The hub accepts an exact ID anywhere, otherwise it resolves a unique name in the directory's repository. Local directories use the physical path, and when a device is explicitly specified, `local_cwd` is used only when the target is the caller's own device. The hub maps to §3.2's `place` and `subdir` by the target device's registered paths. When the directory of a first session creation is unregistered, the target node recognizes and registers the Git main checkout or the current ordinary directory, then resolves the session location | CLI calls |
| `fs_changed` | `{ watch, paths }` | File watching |
| `login_hint` | `{ session, kind, url?, code? }` | Login information recognized in temporary terminal output |
| `update_status` | `{ round?, version, state: UpdateTargetState, error? }` | Every upgrade step |

**hub → node**

| type | Content |
|---|---|
| `welcome` | `{ protocol, device_id, device_name, host_id, hub_version, addrs, relay_addr?, resources_interval_s, report_host_addresses?: true }` (`protocol` is the version both sides use; the node reports the ABP host name with `device_name`) |
| `node_outdated` | `{ min_version }`: the node fetches the new version from `/releases`, verifies the signature and self-upgrades (terminals are in the terminal manager and are not stopped) |
| `node_removed` | `{}`: the node deletes its credential and stops the service; before stopping it ends all agents it is running, and after they exit and wrap up, discards these sessions' unsent records and locally stored launch files (history is already on the hub, and re-joining the same machine will not re-upload) |
| `link_open`, `link_close` | `{ link, kind: "bridge" \| "store" }`, `{ link }` |
| `op_call` (reply required) | `{ op, params, request_id? }`: `worktree/*` (including `worktree/discard { made_by } → { discarded }`, which exists only between hub and node: after a failed session creation, reclaim the untouched new worktree by the request number of the worktree-creation step, and `worktree/restore { checkout: { workspace, path, project_path?, branch? }, worktree?, preview, location? } → { needs, checkout?, worktree? }`, where the pre-check is read-only and `ready` carries the verified `checkout` and optional checkout id), `repo/add`, `repo/move`, `repo/remove`, `repo/branches`, the internal `topic/home { topic, transfer, step }` for [home lifecycle and moves](topics.md#6-home-lifecycle) on capable nodes with [fixed failure reasons](topics.md), the internal `repo/discover { cwd } → { cwd, workspace }` (returns the physical working directory and the registered project), `fs/*`, `session/screen` (the terminal-visible screen), `session/open { session, agent } → {}` (has the session open in the node's bridge, loading it from hosted storage when it is not open, as after a node restart), `agent/setup` (starts a temporary terminal), `probe_agents` |
| `request_status` (reply required) | `{ request_ids: string[] }` → `{ requests: { request_id, state: "done" \| "failed", result?, error? }[] }` (only what the node remembers): after the node reconnects, the hub verifies request numbers dispatched to it whose results are unknown (`unknown`) (§1.4) |
| `resources_rate` | `{ interval_s }` |
| `update` | `{ round?, version, sha256 }`: downloads from `/releases`, verifies the signature, swaps the binary, restarts. Asked again for the version it is already downloading, as after a reconnect, the node goes on and reports to the newer round |
| `addrs_changed` | `{ addrs, relay_addr?, fingerprint }` |
| `credential_rotated` | `{ credential }` (node credential rotation, from M7) |
| `closing` | `{ reason: "hub_restarting" }`: the connection is then closed |

Third-party launch requires the node to clear the execution environment and inject a private model catalog. Version 4 supports a single prompt request with `when_busy: "steer"`; to a node on version 3 the hub answers that one request `capability_missing`.

Version: `protocol` is an integer range (`NODE_PROTOCOL_MIN`, `NODE_PROTOCOL_MAX`); the higher end is bumped when a frame or `op_call`'s parameters or result change in a way the other side cannot read (a required field added, the shape changed). The lower end stays a version behind while the hub only has to refuse what is new: a node that is let in gets `update` over its connection, reports how it went and can retry, while one that is turned away updates itself with a single try. No other compatibility layer is written. Without intersection, a node older than the hub → `node_outdated`, newer than the hub → rejected, waiting for the hub to upgrade.

## 7. Error names and CLI exit codes

Names ABP already has are used as is (`forbidden`, `not_initialized`, `unsupported_version`, `invalid_params`, `internal`, `host_unreachable`, `launch_failed`, `not_resumable`, `already_live`, `no_terminal`, `stale_request`, `already_resolved`, `idempotency_mismatch`, `attachment_unavailable`, etc., per `abp/packages/protocol/src/errors.ts`). ABP has no generic `not_found` or `conflict`, so Cove defines them in the table below. All of Cove's additions are in `ops/errors.ts`, and codes use only ABP error classes.

**CLI exit codes map by error class** (the mapping is generated in `ops/generated/exit-codes.json`):

| ABP error class | Exit code |
|---|---|
| -32602 bad parameters | 2 |
| -32002 not found, -32003 missing capability, -32004 precondition not met, -32006 cannot do it, -32010 conflict | 3 |
| -32008 no permission, credential problem | 4 |
| -32009 temporarily unavailable (retryable) | 5 |
| `result_unknown` (listed separately) | 6 |
| -32007 wrong version | 7 |
| Other (-32603 etc.) | 1 |

| Name | Error class | retryable | Fields | Appears in |
|---|---|---|---|---|
| `not_found` | -32002 | No | — | All `_cove` operations that find something by id or path |
| `conflict` | -32010 | No | Version conflicts carry `current`. Ambiguous CLI names carry a `message` asking for the ID. | Write operations carrying `version`, CLI lookups of archived sessions, or duplicate worktree names in one repository with `worktree rm` or `create --worktree` |
| `module_disabled` | -32006 | No | `module` | Operations of disabled modules (push, scheduled tasks, plugins, IM channels, backup) |
| `invalid_credentials`, `credential_revoked` | -32008 | No | — | 401 from `/abp` and `/notify`. When a CLI-specified session is not running locally, the node also returns `invalid_credentials`. `credential_revoked` also arrives with `_cove/connection/closing` |
| `rate_limited` | -32009 | Yes | `retry_after_s?` | Pairing, joining, file operations |
| `code_invalid`, `code_expired`, `setup_not_done` | -32004 | No | — | Pairing (`setup_not_done`: `cove hub setup` has not run) |
| `token_expired`, `token_used` | -32004 | No | — | Node joining |
| `name_taken` | -32010 | No | — | Rename, services, creating sessions with a name |
| `client_outdated` | -32007 | No | `min_version` | hello, pairing, `initialize` |
| `request_in_progress` | -32009 | Yes | — | Operations carrying a request number |
| `result_unknown` | -32009 | No | `request_id` | Operations carrying a request number that need a node; replaying the same number for operations whose result carries a secret |
| `db_busy` | -32009 | Yes | — | Deadlock or lock timeout |
| `agent_unavailable` | -32004 | No | `agent`, `device`, `reasons` | Create, resume and confirmed fork. The latest probe says `not_installed` or, without a service, `auth_required` (login required or expired) |
| `service_not_for_agent`, `invalid_secret`, `service_removed` | -32004 | No | See each operation | Services, service switch, resume (on resume, passing `service` to re-choose suffices) |
| `service_switch_failed` | -32009 | Yes | `service`, `reason` | The `session/prompt` after a service switch |
| `worktree_created_session_failed` | -32009 | Yes | `worktree` | Session creation |
| `branch_exists`, `branch_checked_out`, `is_main_worktree`, `worktree_has_sessions`, `repo_has_sessions`, `uncommitted_changes`, `not_a_repo` | -32004 | No | See each operation | Worktrees, files pane |
| `git_failed` | -32006 | No | `message` | Worktrees |
| `location_required` | -32004 | No | `branch` | Resume |
| `archived` | -32004 | No | — | Service switch, letters |
| `path_denied` | -32008 | No | — | Files pane, directories |
| `read_only_path`, `file_exists`, `file_too_large` | -32004 | No | — | Files pane, worktree creation (the directory exists or the project has a checkout of the same name) |
| `file_changed`, `offset_mismatch` | -32010 | No | `current_version`; `offset` | File writes; uploads |
| `is_hub_device`, `is_current_client` | -32004 | No | — | Devices |
| `hc_service_not_registered` | -32004 | No | — | Startup error logs of macOS's `cove node run` and the `doctor/run` check item; the node keeps running |
| `not_installable`, `not_installed`, `login_not_supported`, `setup_in_progress` | -32004 | No | See each operation | Installing agents, logging in agents |
| `invalid_rule`, `name_too_long` | -32602 | No | `reason` (`invalid_rule`) | Scheduled tasks; domain names |
| `once_done` | -32004 | No | — | Scheduled tasks |
| `device_not_usable` | -32004 | No | — | Scheduled tasks (the device has no node or was removed) |
| `invalid_settings`, `dir_unwritable` | -32004 | No | `field` | Domain settings |
| `backup_in_progress`, `update_in_progress` | -32010 | No | — | Backup, updates |
| `release_check_failed` | -32009 | Yes | `reason` (`unauthorized`, `not_found`, `network`) | A release download (HTTP 503) or the check after local `cove hub release-token` saves the token (exit code 5). A timeout counts as `network` |
| `no_update_available`, `version_changed` | -32004 | No | `available` | Updates |
| `attachment_too_large` | -32004 | No | `max_bytes` | Uploads, domain logo |
| `expired` | -32002 | No | — | Downloads |

Reason names appearing in run records and states (synonyms of interface errors with the same names): `previous_running`, `host_unreachable`, `hub_offline`, `session_error`, `target_archived`, `service_removed`, `signature_invalid`, `download_failed`, `disk_full`, `pg_dump_failed`, `outbox_disk_full`, `outbox_permission`.
