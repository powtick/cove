# Plugins
The [plugins module](extensions.md#1-built-in-hub-modules) is on by default. Each plugin connects one service to Cove through events and agent tools. Use the name “plugin” in the UI, operations, tables, files and commands. See the [protocol](plugin-protocol.md) and [tables](tables.md#310-plugins-0005_automations_pluginssql).

## 1. What a plugin can do
| | |
|---|---|
| Events | Hands over what happened in the service. The hub keeps each event once, for 30 days |
| Tools | Called by agents as MCP tools, or tried by hand in the app |
| Skill | One `SKILL.md` that tells agents when and how to use the tools |
| Data | A folder of its own on the hub |
| Sign-in | Asks for what it needs in steps; Cove draws them and keeps the credentials |
| Settings | Declares fields; Cove draws, checks and keeps them |

It has no UI of its own, cannot call Cove's operations, does not run on nodes, and gets no public address: it polls the service or keeps a connection open. Events remain in the plugin history for 30 days. Each installation can route future events into the [inbox](inbox.md) by type and stable source id. The app edits one rule per `plugin/update` with `inbox: { type, enabled, sources?: [{ id, name }] }` and the installation version. An absent source list means all sources. Changing a rule updates the version without restarting the process. Send it separately from an enable or settings change. `plugin/get.inbox` lists enabled rules. The CLI resolves source ids and display names, rejects ambiguous names and annotates event kinds with their automations. It exposes `plugin/inbox` for the rule and keeps the rest of `plugin/update` App-only. The hub locks the installation, validates declared types, inserts previously unseen events and moves the cursor in one transaction. Self-originated events (`actor.me`) remain in history. For other events the inbox excludes only ids accepted into a run in that transaction. A paused or skipped run has no claim. Test events take the same route and retain their test flag. Each catch-up page publishes one set of event upserts and the affected inbox ids. An event listed with `entry` and `version` belongs to a current inbox group. `session` identifies the most recent successful hand-off.

## 2. Running
- **One process per account or login-free plugin**, a child of the hub, started after the hub is healthy (an update on trial starts none, so the old hub's plugins are never doubled) and stopped with it.
- **As the hub's own user, without isolation**: root in Docker. Installing a plugin is running a program that can read the hub's files, `master.key` included. The install screen and [SECURITY.md](../../SECURITY.md) say so; updates therefore are always confirmed by a person.
- **Environment**: `PATH`, `HOME`, language, time zone, temporary directory and proxies. Not the database URL. Credentials come in `initialize`, never in arguments or the environment.
- **Packages**: a plugin with `dependencies` needs a `bun.lock`. The hub installs them with `--frozen-lockfile --production --ignore-scripts`, and runs plugins with `--no-install`.
- **Restarts**: after one second, doubling up to five minutes, for ever. Clients see `starting` until the third failure in a row, then `failed` with the reason. One minute up forgets the failures.
- **State** (`Plugin.state`): `disabled`, `failed`, `needs_login`, `login_expired`, `needs_settings`, `starting`, `running`, in this order of precedence. Only enabled, credentials and expiry are stored; the rest is computed.
- Changing settings, signing in and turning on or off restart the process.
- **Data**: the first account uses `plugins/data/<short name>/` in the hub's data directory. Additional accounts have their own runtime folders under the same parent (in Docker below the mounted `/data`, so it survives the container). The hub makes it before the plugin starts and names it in `initialize`; what goes in is up to the plugin. It stays through restarts, updates and upgrades, and every backup copies it in full ([storage.md](storage.md#automatic-backup-and-failure-recovery)).
- **Log**: the last 500 lines, in memory. Values given as secrets are masked, those of at least six characters: shorter ones could be any word.

## 3. Libraries and installing
A **plugin library** is a folder or public repository with `cove-library.json` (`{ "schema": 1, "name": "…" }`) and one folder per plugin under `plugins/`. A repository or folder with `cove-plugin.json` at its root is a **single plugin**.

- **From a repository**: the hub asks `<address>.git/info/refs` for the default branch's commit and downloads that commit's archive. It needs no git. This works with GitHub, GitLab and Forgejo sites (Codeberg); Gitee serves no archive without signing in. Only `https`, only public repositories, at most 50 MB.
- **From a private repository**: the hub holds no git credentials. When it cannot read an address, `cove plugin install` clones it with git and the sign-in of the device it runs on, then goes on as with a folder. Addresses git alone knows (`git@host:path`, `ssh://`) are cloned at once. The hub sees no newer version of such a plugin; the same command updates it.
- **From a folder**: the desktop and `cove plugin install` pack it (without `.git`, `node_modules` and `.env`) and upload it like an attachment, at most 50 MB packed.
- **Short name** (`Plugin.key`): by default the manifest's `id`. Use `--as` for two plugins with conflicting names. Existing aliases remain independent. It is part of the tools' names and never changes.
- **Updates**: raising `version` on the default branch is all. The hub looks once a day, clients when they open the page. An update never installs itself.
- **Upgrading** runs the new version in place of the old one; if it does not start within 30 seconds, the old one goes on. Credentials, settings and the cursor stay.
- **Removing** deletes the credentials, settings, events and files. The data folder stays, for the next plugin installed under this short name, unless the person removes it too (`delete_data`); an empty one goes. Removing a library keeps its plugins, without updates.

On install, library refresh and each startup for installed plugins, the hub derives content-addressed pictures from the original PNG. When a library commit has not changed, the hub reuses its cached archive to rebuild the offers and pictures. It checks dimensions and bounds inflation by the scanline budget. A solid edge determines the background, transparency uses the manifest ground, and photographs fill the square. Recenter the visible bounds on a new canvas at 64% (70% for round marks), preserving pixels. A damaged installed file falls back to the module glyph without blocking startup.

Files are under the data directory's `plugins/`: `installed/` (one folder per installed version), `data/` (one folder per runtime), `libraries/` (archives) and `icons/`.

## 4. Tools for agents
Each session’s `cove mcp` receives MCP calls on standard input and forwards them over `cli.sock` to the node. Its authenticated connection reaches the hub and plugin. Credentials stay on the hub.

- **How it gets there**: `launch_params` tells the node with `tools: true` that some enabled plugin has a tool. Claude Code then starts with `--mcp-config` and Codex with `-c mcp_servers.cove.…`, next to the servers the user configured. Antigravity has no such argument: the node keeps one entry `cove` in `~/.gemini/config/mcp_config.json` and leaves the rest alone. Without such a plugin nothing is added anywhere.
- **Started by hand**: an agent typed into a terminal has no MCP server (Antigravity does); it uses `cove plugin call`, which the `cove` skill describes.
- **Names**: `<key>__<tool>`, in Claude Code `mcp__cove__<key>__<tool>`: at most 63 characters. A single tool set serves all the accounts.
- **Approval** for a tool with `confirm: true` requires an app decision on every agent and CLI invocation, in every agent mode. Trying a tool directly in the app is itself the decision. The [plugin protocol](plugin-protocol.md) requires the plugin to check `caller.approved` before acting.
- **Files** follow the [file argument contract](plugin-protocol.md#file-arguments). MCP and the CLI replace paths with zero-based string slots in field-name order, then array order. The node uploads through the same route and limits as `cove send --file`. A one-use `transfer` ties the batch to its device. If a session still runs an older `cove mcp` after an upgrade, it may pass a local path without uploading the file. Retry with `cove plugin call` or reopen the session. A retry compares names and digests. The manual form omits optional files and is unavailable for tools requiring them.
- **Results**: MCP content (text and images), at most 1 MB. A tool's own failure is a result with `isError`. Arguments are checked against `input_schema` first. After a timeout, a read may be repeated; for a write the agent is told to check first.
- **Who calls**: the plugin is told the session, the name of its device and the repository it works in, as far as the hub knows them; for a call by hand, the device. Nothing of what the session says goes along.
- **Which**: those of every plugin that is on, signed in and set up. A plugin that is starting again or keeps failing stays in the list; a call then says why it cannot answer.
- **Changes**: `cove mcp` asks for the tools every 30 seconds and tells the agent when they changed.
- **Waiting**: the hub gives a tool 60 seconds, `cove mcp` waits 75 and Codex is set to 90, so the agent always reads the hub's own account of a timeout.
- **Audit**: the session, the plugin and the outcome; neither arguments nor results.

### One decision per call
The hub validates the arguments and requests a side-effect-free preview. It stores the arguments, caller, installed plugin, account id and complete card together with an inbox entry. Without the inbox module the request fails closed. The hub allows 15 seconds for preview and waits up to 40 seconds for a result. That 55-second maximum for the originating call includes time spent executing while the caller waits. After that the caller gets a pending result with the request id and instructions to avoid repeating the call. A request expires after 24 hours.

An approval freezes metadata and SHA-256 digests. Only a pending request with a live owner permits file access. The hub checks the stored bytes before viewing or execution. Completion, rejection, expiration, session closure and uninstall release the files. A sweep reclaims abandoned uploads and startup retains only pending files. No local path or bytes enter the request ledger or audit log.

Only an authenticated app can fetch the complete card and answer it. The hub supplies the plugin name and account. Cards built from arguments without a preview omit `verb` so the app can label the approval button in its own language. It keeps the tool schema with the snapshot, checks any selections against the offered options and revalidates the merged arguments before claiming the request. Invalid choices leave it pending. The agent receives the selections with the result. The installation key and tool identifier stay in the tool protocol. A conditional update claims one pending, unexpired id. The hub serializes execution with changes to the plugin. It checks the installation, enabled state, login, account and tool again and calls it once with the stored arguments and a separate 60-second budget from dispatch. With a note the app returns the request for revision and passes the note verbatim. A claimed request found on startup has an uncertain outcome and is never run again. Recovery logs a failed scan or individual receipt without exposing its contents. Other requests and hub startup continue.

Only a `plugin/events` read by `event` returns `destinations: { has_sessions, has_topics, previous }`. The flags include archived agent sessions and exclude setup and terminal sessions, removed nodes and disabled topics. The most recent successful delivery for this plugin, source and key determines `previous`. It is `null` when absent or no longer usable, `{ kind: "session", id, title, agent, device }` for a session, or `{ kind: "topic", id, title, repo?, lead }` for a topic with its current lead. A dissolved topic never turns into a direct session target. The top-level `previous` remains the earlier session id. A card also has `entry_count` when pending, counting its group through this event, and `delivery_id` after a manual hand-off, identifying the latest successful input for this event.
New topic delivery uses `topic/start`, including the optional `place` and `repos`. Without a place it launches in the topic home. An existing topic resolves its current lead for each new request, while a retry keeps the original recipient. Forwarding from the CLI carries the same report and wait flags as ordinary create and send.

Only an app may deliver a group manually. A target names a session, a topic (resolved to its current main session), or a new session or topic with the usual agent launch settings. Live inputs queue when busy. An archived target must resume successfully. Simultaneous deliveries serialize on overlapping event ids and the later request gets `conflict` with the winning `session` and `input_id`. To send again after seeing a delivery, use a fresh request id and `again` set to that input id. Omit `events` to send the whole previous group, or specify a subset from it. Every member must still have the same latest manual receipt. Two devices acting on one receipt can only claim one successor per event. A rejected launch frees the reservation for a fresh request id. A repeated request from the same caller joins the first send or reads its receipt. After restart, a matching launch result or recorded input settles that receipt. An explicit retry keeps the original input id, body digest and target, even across a change of topic lead. A dispatched launch with no answer stays reserved until reconciliation. The hub never initiates a second launch to resolve uncertainty.
The caption precedes chronological event data inside a fresh, escaped boundary with a warning about external content. The input budget is 6 MiB. On overflow the newest stays intact, earlier titles replace earlier bodies and the message counts omissions. If even the newest event and caption cannot fit, delivery fails.
App clients give `plugin/answer` 105 seconds for tool execution and possible delivery of a late result. A client timeout leaves the outcome unknown. The hub returns a late result through `session/prompt` with `when_busy: queue` and the request id as input id. If there is no live destination or the prompt fails, the inbox retains a receipt. Errors and uncertain outcomes stay there even when delivered. Finishing removes the snapshot and withdraws the pending notification.

### Skills
A plugin that can work now and has a `skill` gives it to every session. `launch_params` carries the skills (`skills: { plugin, text }[]`), and before the agent starts the node writes each to `skills/cove-<short name>/SKILL.md` beside the agent's hooks, with its `name` set to the folder's and a marker line. The list is complete: a folder with that marker whose plugin is no longer in it is deleted. A folder without the marker is the person's and is left alone, and so are all of them when the hub sends no list. An agent started by hand finds the skills of the last start by Cove. A skill reaches agents only as a skill: nothing of it goes into the instructions of `cove mcp` or into the tools. With many skills Codex lists their names without the `description`; whoever needs more there says so in their own `AGENTS.md`. Uninstalling the node's agent files takes them along. Hooks would run code on every device and are excluded.

## 5. Operations, topics and errors
The columns are those of [api.md §3](api.md#3-operations), [§4.2](api.md#42-_covewatch-the-remaining-topics) and [§7](api.md#7-error-names-and-cli-exit-codes). `plugin` takes the id or the short name (`Plugin.key`).

### 5.1 Operations (`_cove/plugin/*`, M5)
| Operation | Parameters → return | Errors | Who | Page | Screen |
|---|---|---|---|---|---|
| `plugin/list` | `{ after?, limit? }` → `{ items: Plugin[], next?, cursor }` | — | C·CLI | Paginated | Plugins |
| `plugin/get` | `{ plugin }` → `{ plugin, manifest, settings, inbox?, automations?, has_data? }` | — | C·CLI | — | Plugins (detail) |
| `plugin/icon` | `{ icon }` → `{ png }` | — | C | — | Plugins |
| `plugin/library_list` | `{ after?, limit? }` → `{ items: PluginLibrary[], next? }` | — | C·CLI | Paginated | Plugins |
| `plugin/library_add` | `{ request_id, url }` → `{ library }` | `library_unreachable { reason }`, `plugin_invalid { field, reason }` | C·CLI | — | Plugins (Add, Remote repository) |
| `plugin/library_refresh` | `{ library }` → `{ library }` | `library_unreachable`, `plugin_invalid` | C | — | Plugins (Check for updates, opening the page) |
| `plugin/library_remove` | `{ library }` → `{}` | — | C | — | Plugins |
| `plugin/preview` | `{ package: ref }` → `{ package, offers: PluginOffer[] }` | `plugin_invalid`, `attachment_too_large` | C·CLI | — | Plugins (Add, Local folder) |
| `plugin/install` | `{ request_id, source, key? }` → `{ plugin }` | `name_taken`, `plugin_invalid`, `plugin_failed { reason }`, `library_unreachable`, `attachment_too_large` | C·CLI | — | Plugins (install) |
| `plugin/upgrade` | `{ request_id, plugin, source? }` → `{ plugin }` | `plugin_invalid`, `plugin_failed`, `library_unreachable`, `attachment_too_large` | C·CLI | — | Plugins (Update) |
| `plugin/update` | `{ plugin, version, settings?, enabled?, inbox? }` → `{ plugin }` | `invalid_settings { field }` | C | — | Plugins (settings, turn on or off) |
| `plugin/config_options` | `{ plugin, key }` → `{ options: { value, label }[] }` | `plugin_not_running { reason }`, `plugin_timeout` | C | — | Plugins (settings) |
| `plugin/restart` | `{ plugin }` → `{ plugin }` | — | C·CLI | — | Plugins |
| `plugin/sign_out` | `{ plugin }` → `{ plugin }` | — | C | — | Plugins |
| `plugin/remove` | `{ plugin, delete_data? }` → `{}` | — | C | — | Plugins |
| `plugin/login_start` | `{ plugin }` → `{ plugin }` | `plugin_not_running` | C | — | Plugins (sign in) |
| `plugin/login_answer` | `{ plugin, login, turn, values: Record<string, string> }` → `{}` | `expired` | C | — | Plugins (sign in) |
| `plugin/login_cancel` | `{ plugin, login }` → `{}` | — | C | — | Plugins (sign in) |
| `plugin/recent` | `{ plugin }` → `{ events: PluginEvent[] }` | `plugin_not_running`, `plugin_timeout` | C | — | Plugins (after signing in) |
| `plugin/events` | `{ plugin, type?, entry?, through?, event?, source?, key?, with_sources?, after?, limit? }` → `{ items: PluginEvent[], next?, cursor, total, sources?, previous?, destinations?, entry_count?, delivery_id? }`. Count before the cursor, bound the page and total by inclusive receipt id `through`, filter by source id, return distinct sources on request and card metadata only on a single event | — | C·CLI | Paginated | Plugins (detail) |
| `plugin/send_test` | `{ plugin, type, request_id? }` → `{ event }` | — | C·CLI | Keyed with request_id | Plugins (detail), `plugin test` |
| `plugin/inbox` | `{ plugin, type, enabled, sources?, request_id }` → `{ plugin }`. Change one Inbox rule only | `conflict` | CLI | keyed | `plugin inbox` |
| `plugin/forward` | `{ request_id, events: {plugin,id}[], target, text?, files?, report?, report_wait? }` → `{ session, input_id, report? }`. Keep the owner’s Inbox entry | delivery errors | CLI | keyed | `create` and `send --event` |
| `plugin/tools` | `{}` → `{ revision, tools: PluginToolEntry[] }` | — | CLI | — | `cove mcp` |
| `plugin/approval` | `{ approval }` → `{ plugin, account?, device?, title, verb?, danger?, blocks }` | `expired` | C | — | Inbox |
| `plugin/deliver` | `{ request_id, target, text?, events?, entry?, through?, version?, again? }` → `{ session, input_id }` | `conflict`, `not_found`, `host_unreachable`; resuming the target: `not_resumable`, `location_required`, `service_removed`, `already_live`; starting a session: the errors of [`session/create`](api.md#51-for-clients), `name_taken`, `agent_unavailable`, `service_not_for_agent`, `file_exists`, `branch_exists`, `branch_checked_out`, `not_a_repo`, `git_failed`, `worktree_created_session_failed`, `launch_failed`, `topic_home_failed`, `capability_missing` | C | keyed | Send stored events to an agent. Submit `entry` and `through` together for an Inbox card. The hub selects all members up to the boundary. Explicit `events` also work, optionally with the entry and version. A stale version requires a complete prefix with a newer tail. |
| `plugin/answer` | `{ approval, allow, reason?, choices? }` → `{}` | `expired`, `invalid_arguments` | C | — | Inbox |
| `plugin/call_tool` | `{ request_id, plugin, tool, arguments, transfer? }` → `{ content, isError? }` | `plugin_not_running`, `plugin_timeout`, `invalid_arguments { reason }` | C·CLI | — | Agents; Plugins (try a tool) |
| `plugin/logs` | `{ plugin }` → `{ lines: { at, text }[] }` | — | C·CLI | — | Plugins (log) |

- `source` is `{ from: "library", library, path }` or `{ from: "package", package: ref, path }`, where `ref` is an uploaded `.tar.gz` ([api.md §5.1](api.md#51-for-clients)) and `path` an offer's.
- `library_unreachable`'s `reason` is `bad_address`, `not_found`, `unsupported`, `too_large` or `network`. `plugin_invalid` with the reason `missing` means that neither `cove-library.json` nor `cove-plugin.json` is there. `plugin_not_running`'s `reason` is the plugin's state.
- `login_answer` carries credentials: it has no `request_id`, so nothing of it is kept in the request ledger, and the audit log records only the operation.
- The result of `call_tool` is not kept for a repeated `request_id`; repeating it answers `result_unknown`, and the tool does not run twice.

```ts
Plugin  = { id, kind, key, name, description, icon?, installed_version, update?, library?, account?: { id, name },
            state: "needs_login" | "needs_settings" | "starting" | "running" | "login_expired" | "failed" | "disabled",
            problem?, login?: { id, turn, step?, failure?, error? }, last_event_at?, tools: { name, title }[], has_login: boolean, has_settings: boolean,
            created_at, version: int }
PluginLibrary = { id, url, name, single: boolean, offers: PluginOffer[], skipped: { path, reason }[], checked_at }
PluginOffer   = { path, icon?, manifest }              // plugin-protocol.md §1
PluginEvent   = { id, plugin, type, at, received_at, source?: { id, name }, key?, title, summary?, body?, blocks?, entry?, version?, session?,
                  link?: { label, url }, actor?: { id, name, me?, trusted? }, test?: true }
```

### 5.2 Topics
| topic | key | Where the initial value comes from | What is pushed | When pushed | M |
|---|---|---|---|---|---|
| `plugins` | — | `plugin/list` | The whole `Plugin` / removed ids | Installing, changes, every change of state, each step of a sign-in, a new version in its library | M5 |
| `plugin_events` | plugin id | `plugin/events` | The whole `PluginEvent` | An event arrived | M5 |

### 5.3 Errors
| name | code | retryable | Fields | Where it occurs |
|---|---|---|---|---|
| `library_unreachable` | -32009 | Yes | `reason` | Adding and refreshing plugin libraries |
| `plugin_invalid` | -32006 | No | `field`, `reason` | Reading a plugin's files |
| `plugin_failed` | -32006 | No | `reason` | Installing and upgrading: the plugin did not start |
| `plugin_not_running` | -32006 | No | `reason` | Asking a plugin that cannot answer now |
| `plugin_timeout` | -32009 | No | — | The plugin did not answer; a write may have happened |
| `invalid_arguments` | -32602 | No | `reason` | Tool arguments against their schema |
## Multiple accounts (0.1.29)
A login-capable installation exposes optional `accounts` (provider ID, name, runtime slot, version, state, problem and login) and `adding` for an unfinished new login. Clients keep the original fields for older peers and offer account creation only when `accounts` exists. Each account gets its own process, log, sealed credentials, restart queue, data directory, settings and cursor. A duplicate left by rollback stays stopped. An installation upgrade changes the package for every runtime.
`plugin/login_start` takes `add: true` or an existing `account`. Answer and cancel identify the login. Get, update, config options, restart, sign out, recent events, event history, test, call, logs and CLI inbox rules accept `account`. Sign out removes the selected account and accepts `delete_data`. Removing an installation includes every account. Each pending approval freezes the provider ID and the extra runtime ID separately. Removing its account fails the request.
`cove plugin list mail` lists the accounts. Use `--account` with `call`, `events`, `test`, `inbox` and `logs`. IDs and unique names work. The hub resolves the account before a source so two inboxes with the same name remain distinct. For `plugin/update` put an inbox rule’s account inside `inbox`. The outer `account` selects a runtime for settings or enablement. The JSON result of `events` includes the original `event_id` for tool arguments alongside Cove’s `id` for hand-off. Multi-account tools require `account`, checked against current accounts even with an old schema. See [protocol](plugin-protocol.md#multiple-accounts-cove-0129) for collisions. History applies the account filter before counting and paging. Sources and event threads belong to provider accounts. The single Inbox switch per type starts off. A removed last source turns off the rule.

The installation state reflects signed-in accounts, preferring a running account. An empty first position does not override another account’s state. For a runtime operation without a selector the hub uses the sole account. With several it lists the choices for CLI callers. An authenticated app without a selector keeps the original runtime for compatibility. Installation details, history, logs and inbox configuration have their own aggregate semantics. Upgrade waits for the first runtime and every additional runtime to start. If any startup fails the hub restores the previous package and affected processes before reporting failure.
