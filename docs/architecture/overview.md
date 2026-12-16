# Architecture overview: domains, hubs, nodes and apps

This document covers Cove's overall topology, its system boundaries, the single operation model, the client structure and where data lives. Product scope is in [product.md](../product.md); each subsystem has its own document in this directory.

## Topology

Everything is organized by domain. Domains never talk to each other. In each domain one central hub stores all of the domain's data; the nodes on the other devices only translate and forward, and keep no database. There is a centre, but only inside a domain.

```
Cove clients: desktop, Electron (desktop/) / mobile, SwiftUI iOS app (apple/)
  one connection per domain, each to that domain's hub only; all stay open, one domain is shown at a time
        │  WSS (TLS + public-key pinning): ABP frames and Cove extensions _cove/*; client credential
        ▼
┌─ Domain A ──────────────────────────────┐   ┌─ Domain B ─────────────┐
│ hub (always-on device, e.g. a Mac mini) │   │ hub (always-on server) │
│   storage: all domain data (Postgres)   │   │   same as left         │
│   ABP aggregator, pairing, devices,     │   │                        │
│   push, messaging between agents        │   │                        │
│        ▲  nodes connect out to the hub  │   │        ▲               │
│ nodes: a MacBook, and the Mac mini too  │   │ nodes: servers A and B │
│   ABP Bridge and adapters: translation  │   │                        │
│   terminal host, hooks, record files    │   │                        │
│        │                                │   │                        │
│ terminal manager (herdr-core):          │   │ one per node           │
│   owns the terminals                    │   │                        │
└─────────────────────────────────────────┘   └────────────────────────┘
        │  PTY, hooks, session record files
        ▼
agent CLIs (claude, codex, agy) and plain shells
```

## Devices and roles

A **device** is one physical device: a Mac, a Linux server, an iPhone, an iPad, later a Windows PC. **Roles** sit on devices, and one device can hold several:

| Role | What it does | Rules |
|---|---|---|
| hub | Keeps all of the domain's data; handles aggregation, pairing, push and forwarding (`cove hub`) | One per domain. `cove hub setup` records the hub's device and issues a join code for its node; a direct install can join the local node at once with `--join-local`. In Docker the hub in its container and the host's node may show as two devices ([deployment.md](deployment.md#deploying-and-moving-the-hub)) |
| node | Runs agents: translation, terminals, I/O (`cove node`) | When removed, it ends its agents, deletes its node credential, closes its local socket and disables the user service running its PID, then exits. A device can be a node in only one domain; macOS and Linux only |
| client | Has the Cove app installed and paired into the domain; views and drives sessions | A client on one device can be connected to several domains at once |

- **Recognizing one device**: nodes and the desktop client both report the device's hardware ID, and the hub merges a node and a client with the same ID into one device. On macOS it is the I/O Registry's `IOPlatformUUID`; on Linux `/etc/machine-id`, then `/var/lib/dbus/machine-id`; only valid non-zero values count. The Electron main process and the node share the function that reads it, and both report platform names with the same mapping the hub uses to pick release builds (Node.js `darwin` is `macos`). Each phone or tablet client is a device of its own. If the hardware ID cannot be read, the node and the client on the same computer show as two devices; there is no manual merge.
- **Node hosts**: each node is one ABP host that the hub registers ([boundary.md](boundary.md)); clients find it through the device's `node.host_id`.
- **Projects** are registered on the node; the hub caches each device's project list (see [worktree management](sessions.md#worktree-management)).
- **Resource usage**: for devices with a node or hub role, the node samples CPU, memory and disk and reports them to the hub periodically; client-only devices report only their OS version and last-seen time (see [boundary.md](boundary.md)).
- **Platform logos**: each device shows a one-color platform logo (macOS, iOS/iPadOS, Linux, Windows) from Phosphor Icons (MIT), kept in `design/tokens/marks.js`.
- **In the UI**: the tag on a session row shows the device name, and "choose device" when creating a session lists only devices with a node role.
- **Update all**: the hub fetches signed releases from GitHub Releases (or imports them offline), verifies each binary's raw Ed25519 signature and any OpenSSH signature before caching it, updates itself first and then every online node; offline nodes catch up when they reconnect. The first node download for a platform can wait up to five minutes for that verified cache. See [Install, upgrade and uninstall](deployment.md#install-upgrade-and-uninstall).
- **Client updates**: a signed hub offers its running version through `/auth/info`. For a domain with a paired Mac, the hub downloads the ZIP separately so node installations can proceed. Both the ZIP and its OpenSSH signature are served from verified cache entries only. Each installation updates independently of the domain's update round.
- **Device module**: the desktop lays out the hub, nodes and clients in three columns by role; the phone groups them vertically; a device appears in every group it belongs to. You change something by clicking its card: the hub card configures the whole domain (model services, backup and recovery key, update all and so on), a node card the agent side of that device, a client card the app on that device. Layout and interaction are in [design/modules.md](../../design/modules.md).
- **Words**: "device" only ever means a physical device; the UI and docs never say "machine". Use node for the role, process and protocol (`cove node`, node credential, node version), device for the physical device, and client for the app on a phone or computer (client credential, client pairing). The Chinese UI says 域, 中枢, 节点, 客户端; the English UI says domain, hub, node, client; code, protocol, CLI and docs use hub and node.
- **Commands, operations and fields** follow the same split:
  - Device-level operations only cover the list and names: `device/list`, `device/rename`.
  - Joining, removing and revoking follow the role: a person issues a node join code with "+ Add" in a client (`node/create_join`) and the new device runs `cove node join`; nodes leave with `node/remove` and clients with `client/revoke`. Clients pair with a code issued through the hub's admin socket (`cove hub pair`) or by an already paired client, redeemed over HTTPS `POST /auth/pair`.
  - Fields use `device_id` for the physical device and keep ABP's `host` for the node; the value of `--on` is a device name.

## Core principles

- **Domains are isolated**: hubs and nodes of different domains never connect and no data flows between them; domains meet only in the user's clients. A device can be a node in only one domain; a client can be connected to several.
- **One hub per domain**: hub and node are the same program, `cove`; the hub is a role you turn on, and the hub's device usually also runs a node that joins the domain. In a one-device domain, that device is both. The hub speaks TLS only, and every connection pins its public key. A directly installed hub reads its own network interfaces for its addresses; a hub in Docker uses the addresses reported by the host's node authorized at domain setup. Both skip common container and VM interfaces by name during discovery. Explicit addresses bypass that filter. When the addresses change, the hub sends the new list over existing connections to clients and nodes. See [Networking and TLS](deployment.md#networking-and-tls).
- **Single user**: a domain has one user, whose name and avatar are stored in the domain (`profile/get`, `profile/update`) and backed up with it. The name starts as the system user name at domain setup. There are no members, invitations, sharing or shared devices; a new client joins with a pairing code only, with no account or password (see [Pairing and authentication](deployment.md#pairing-and-authentication)).
- **Nodes keep no database**: translation and I/O happen on the node (ABP engine and adapters, hooks, reading record files, starting processes). Translated output goes through a local outbox to the hub's managed storage (see [storage.md](storage.md)).
- **Not tied to a terminal manager**: terminals are owned by a terminal manager, which the node uses through the terminal-host interface. Only herdr-core is implemented; on macOS a separate LaunchAgent starts it in the logged-in user's desktop session. The node checks the login keychain from inside a terminal, and the hub passes the result and suggested fix to both clients in the online device view. tmux and others can be added later. You can keep attaching to the same terminals with hc, herdr-app or `tmux attach` outside Cove, and they keep running when Cove is stopped (see [terminals.md](terminals.md)).
- **Hub features are modules**: push and backups are modules, switched on or off in the `modules` list of the hub config; scheduled tasks and IM channels have module switches but no implementation yet ([roadmap](../roadmap.md#next)). Clients read the list from `_cove/hello` and show the matching pages (see [extensions.md](extensions.md)).
- **Local and remote take the same path**: apps connect only to the hub. The Mac app reaches sessions on its own device through the hub too, and never touches local processes, terminals or files directly. Requests from apps and CLI requests forwarded by nodes all go through the hub's operation layer. On an internal error the gateway logs a [diagnostic code](operations.md#4-how-errors-are-returned) by request id; logs never contain credentials or message bodies.
- **Capabilities, not names**: whether a feature is available depends only on the ABP capability cards reported by the node and the session, never on whether the device is local or on the agent's name.
- **No fallback for a dead hub**: the system is only as available as its hub. When the hub is offline the app shows the domain as offline (see [storage.md](storage.md)), so the hub must run as an always-on service that starts on boot.
- **Cove's sessions**: sessions created from Cove (including plain terminal sessions), and agents the user starts by hand inside the terminal manager, adopted through the global hook (see [terminals.md](terminals.md#6-adopting-agents-the-user-starts-in-the-terminal-manager)). Agents outside any terminal manager (started directly in iTerm, say) are ignored: ABP is set to `external_sessions: ignore` for other external hooks, and `sessions/import` is not offered.
- **Being disconnected is normal**: when a hub is offline, its sessions are still shown from the local cache (hollow status dots), and other domains are unaffected. After a hub restart, an open session page stays as it is until the session list has been read again; it closes only when the list has been fully read on the current connection and the session really is not in it.
- **Where ABP ends and Cove begins**: ABP only translates each agent's sessions into one model and keeps every client consistent. Domains, devices and roles, pairing, push, communication between agents, repositories and worktrees belong to Cove. Cove's extra data travels verbatim in ABP's `ext` field: the gateway, and the node that adopts a terminal, write into a session's `ext._cove` an optional session name (`name`), who created it (`created_by`), where it came from (`origin`: the string `"adopted"` for adopted sessions, `{ task, run }` for scheduled tasks), and, for adoption, the session id of the plain shell sharing the terminal (`shell_session`). The session list comes from the hub's `_cove/session/list`: paged in the order sessions were opened, each entry carrying these fields and "seen up to" (see [boundary.md](boundary.md#where-the-gateway-sits-what-it-does)).

## Translation on the node, and remote upgrades

The node runs the ABP engine and adapters, translates raw agent output into the unified model and hands it to the hub for storage. The hub only stores, aggregates and forwards; it does no translation.

- **Why**: the work is spread across nodes, so the hub can run on a low-powered device; and "check the terminal screen, then press the key" happens locally on the node, so a keypress never lands on the next question.
- **Upgrades**: adapters change often as agents release new versions. The hub sends the update instruction over the node's existing WebSocket connection, and the node downloads the binary from the hub over HTTPS pinned to the hub's key (no extra port, no SSH). A node whose protocol is too old for the hub gets `node_outdated` and its connection is closed until it is upgraded; an older node whose protocol is still compatible connects and is updated in the next round.
- **Write reliability**: hub-managed storage and the node's local outbox make sure disconnects and restarts lose no events; see [storage.md](storage.md).

## One set of operations, many entry points

- **Every operation is defined once, on the hub**: create, send, withdraw a message, interrupt, close, resume, answer cards, send keys, read, wait, list, event streams, worktrees, backups and domain settings (and later scheduled tasks ([schedules.md](schedules.md)), memory, to-dos and so on) are implemented and authorized on the hub. Entry points only translate parameters and carry no business logic.
- **Every request passes the hub's gateway first**: it identifies the caller, authorizes against the operation table, stamps `_cove`, writes the audit record, then dispatches. ABP's native methods and terminal input are no exception. The gateway, the operation table, reliable delivery of writes and version negotiation are in [operations.md](operations.md).
- **Caller identity matrix**:

| Caller | Path in | How identity is decided | Scope |
|---|---|---|---|
| App | Client endpoints (`/abp` and `_cove/*`), client credential | Which client | Everything in the domain |
| Agent in a session | The local `cove`, forwarded through the node's local socket to the hub; the agent never holds a hub credential | The node checks that `ABP_SESSION_ID` belongs to a running terminal on this device | Every session and worktree in the domain (see [agent-comms.md](agent-comms.md)) |
| `cove` in a terminal outside Cove | Same, without a session id | This device | What the command line can do |
| Scheduled task (planned) | Inside the hub, no network | The task's name | The one action set in the task: start a new session or message an existing one (see [schedules.md](schedules.md)) |
| Extension (later) | A hub child process over stdin/stdout | Which version of which extension | What was granted at install (see [extensions.md](extensions.md)) |

- **Local hub administration**: setting up the domain, checking status, setting the optional release token, and issuing pairing codes and client credentials go through the hub's own Unix socket. When it accepts commands, and every command and permission: [Pairing and authentication](deployment.md#pairing-and-authentication).
- **Ownership and audit of local commands** use the system account as the trust boundary: only the same account can connect to the 0600 `cli.sock`. A CLI call without a session id runs as the device itself; with a session id it gets that session's agent permissions. The node accepts a session id once it has started or re-attached that terminal; after the terminal ends, calls with that id fail with `invalid_credentials` (exit code 4).
- **Entry points are thin shells**: today there is the `cove` command line; a `cove mcp` MCP server for agents without a shell can be added later without changing the hub. The `cove` skill installed for each agent and `cove --help` are generated from the same command text, operation schemas and error-handling table ([agent-comms.md](agent-comms.md)). The CLI lets stdout and stderr finish writing before it exits so that piped JSON is complete even when it exceeds the pipe buffer. Hooks and CLI calls share the local user's `cli.sock`. How hooks and skills are installed and aligned is in [Install, upgrade and uninstall](deployment.md#install-upgrade-and-uninstall); how hooks are checked, adopted and repaired by `cove doctor` is in [terminals.md](terminals.md#6-adopting-agents-the-user-starts-in-the-terminal-manager).

## Client structure and shared code

The two clients are equally complete (the mobile app is not a remote control), and their interaction and layout are designed separately for each platform (see [design/README.md](../../design/README.md)):

- **Desktop (`desktop/`)**: an Electron app that connects to real hubs; macOS first, and Windows and Linux need only packaging. There is no browser version. The UI is TypeScript on ABP's TypeScript client (`@agent-bridge/client`); the terminal is **xterm.js**.
  - **Desktop app updates** use the running hub's version announced in `/auth/info`. On request the main process downloads a verified ZIP from a pinned hub, checks the digest and hands it to Electron's built-in Squirrel.Mac updater through a one-use loopback feed. The [update bridge](boundary.md#client-updates) exposes state and actions to the renderer. Only release builds for Apple silicon enable installation.
  - **Connections and credentials live in the Electron main process.** The domain list is `domains.json` in the app's user data, and each client credential is sealed with `safeStorage`. Per domain, the main process keeps one WebSocket and one notification stream, choosing addresses as in [Networking and TLS](deployment.md#networking-and-tls); pairing, file transfer and logout probe addresses in parallel but run once on the chosen one. The renderer runs a separate ABP client engine per domain and exchanges ABP frames only through the controlled channels preload exposes; it never sees a token and cannot turn off certificate checks. What each process owns and caches is in [boundary.md](boundary.md#what-clients-cache-what-they-show-when-offline); per-domain window state, switching and leaving a domain are in [design/modules.md](../../design/modules.md#1-navigation).
  - The **browser implementation of the platform layer** exists only for development preview and tests (`bun run desktop:dev`); it is not a web version.
- **Mobile (`apple/`)**: native SwiftUI. `apple/project.yml` defines only iOS targets; `apple/Package.swift` keeps macOS only so `swift test` runs on a Mac. The first release targets iPhone; the app builds for iPad too, but iPad layouts come later. It is conversation only: a plain terminal session shows a notice that it can be viewed on the desktop and can still be managed. UI strings live in `design/strings/`, and a script generates `apple/App/Localizable.xcstrings` (Swift code has no Chinese, lint H14).
  - **CoveKit (`apple/Sources/CoveKit`)** keeps, per domain, the hub address list, the last good address and the client credential (Keychain, this device only), and one connection (`AgentBridgeKit` client engine + `URLSessionWebSocketTask`). Its WebSocket task sets its message limit to match the hub's 32 MiB WebSocket limit so full ABP frames arrive intact. While connected, a heartbeat watchdog probes the hub with ABP `ping` every 20 seconds and tears down and reconnects after 40 seconds with no inbound frame (matching desktop) or on any send failure. When the app returns to the foreground, each domain probes an open connection with a 15-second `ping` (redialing at once if it fails, without dropping healthy connections) or resets backoff and dials immediately if disconnected or reconnecting. Every domain stays connected so dots and notifications are never missed, and one offline domain does not block the others. When several addresses are tried, each candidate handshakes on its own ([Networking and TLS](deployment.md#networking-and-tls)). Attachments get their MIME type from `UTType` on Apple platforms; CoveKit also builds on Linux for tests, where common image, PDF and text extensions are recognized and anything else is `application/octet-stream`. File reading and watching follow [files.md](files.md); caching and leaving a domain follow [boundary.md](boundary.md#what-clients-cache-what-they-show-when-offline).
  - **iOS app updates** check `CoveDistribution` in `Info.plist` (`AppDistribution`). On TestFlight builds, CoveKit queries pinned `GET /auth/info` on connect, on `client_outdated` and when About opens to track `latest_client.ios` across domains (`AppUpdate`), and the app opens TestFlight (`itms-beta://`, falling back to its App Store page); source builds leave the mark empty and hide all update controls.
- **Shared between the two clients**:
  - **Read-only conversations** keep their history and draft. Both clients check `session.prompt@1` to decide whether the user can send. When the bridge withholds it, the clients use its [reason](../../design/components.md#7-bottom-area) to distinguish `version_unknown` from `untested_version`. The bridge reports `agent.support = untested` in both cases. The node enables `allow_untested_writes` for known versions in the supported range. Unknown versions stay read-only.
  - **The ABP client engine** runs the same contract test cases in TypeScript (`@agent-bridge/client`) and Swift (`AgentBridgeKit`). Both clients project [changes in tool rows](sessions.md#changes-in-tool-lines) and [background work in a session](sessions.md#background-in-a-session) the same way from ABP state, events and capabilities, and the actions they offer must also pass the gateway's [method policy](api.md#31-abp-native-methods-gateway-authenticates-then-hands-to-the-aggregator).
  - **Session titles** come from ABP on both clients. A [user title](sessions.md#session-titles) supplied at creation appears in the first summary and takes precedence over later agent titles, just like a rename.
  - **Active goals** come from `Session.extras` on both clients. The [composer](../../design/components.md#7-bottom-area) shows a `goal` entry with nonblank text unless its status is `completed`, `done` or `cleared`. A paused goal or one without a status stays visible. CoveKit applies the same rule to the background view. This projection leaves the stored snapshot and timeline intact.
  - **Returning to a chat** restores the last snapshot and its browsed pages from memory. Each client keeps up to eight dismissed conversations per domain. The client restores the ABP draft and subscribes with its cursor as `after`. A chat opened offline shows its cached history and resumes from the same cursor on reconnect. If there is no cached history, the client automatically subscribes and displays the conversation when it reconnects. Sending and answering cards wait for a fresh snapshot or the end of replay. A reset, rewind or expired cursor replaces the draft with a fresh tail.
  - **Cove client logic**: whatever can live on the hub lives on the hub; what must run in the client is written as language-neutral use cases (`design/usecases/`) that both clients' tests run.
  - **API calls** all follow `ops/`: the desktop imports the zod definitions from `@cove/backend/ops` by package name, and the Swift types and call table are generated from it (see [operations.md](operations.md#2-operation-table-ops)). Both clients receive the agent ID, device ID and reasons in `agent_unavailable` error data. Model-switch errors and history receipts share [`ServiceSwitchReason`](api.md#15-fields-the-gateway-writes-into-ext_cove); card cancel reasons use `InteractionCancelReason`, which `ops/` takes from ABP's known values; on iPhone both are generated Swift types. Limits both clients share come from [`SHARED_CONSTANTS`](api.md#2-version-negotiation-and-connection-setup).
  - **Design tokens and strings**: the design tokens (color, type size, spacing) generate the desktop's CSS variables, and the iOS theme implements the same tokens in Swift; the string tables generate both clients' localization resources separately (`scripts/generated.json`).
  - **Design spec**: one shared spec, with platform differences in their own subsections.
- **Push notifications**: see [push.md](push.md).

## Where data lives

| Data | Where |
|---|---|
| Original session records, events, terminal output, questions and receipts, queued messages | The hub's Postgres (ABP managed storage); the source is the agent's own record files on the node's disk |
| Incremental writes not yet delivered to the hub | The node's outbox, `~/.cove/node/outbox/` (deleted once acknowledged; the node's other local files are in [storage.md](storage.md#node-local-files)) |
| Creator relations, inter-agent messages and their state, operation audit records, service-switch receipts | The hub's Postgres. Service-switch receipts are kept with the triggering message's `input_id` in `session_switches` |
| Domain settings (attachment limit, backup rules); scheduled tasks and run history once they exist | The hub's Postgres (see [Hub configuration](deployment.md#hub-configuration), [schedules.md](schedules.md)) |
| Deferred work (push, scheduled triggers, cleanup) | The hub's Postgres, in one job table (see [storage.md](storage.md#hub-to-do-table)) |
| Backups | `backups/` under the hub data directory (location configurable). The certificate's private key, `master.key`, the APNs key and the database password are encrypted with the recovery key into one bundle; the public certificate, `config.json`, the database dump and attachments are stored unencrypted, and the recovery key is not in the backup ([storage.md](storage.md#automatic-backup-and-failure-recovery)). Restoring is [planned](../roadmap.md#next) |
| Hub identity, configuration, attachment files, APNs key, master key, recovery key | The hub data directory (certificate key and hub id, `config.json`, `files/`, `apns/`, `master.key` for encrypting third-party keys, and the recovery key for the key bundle in encrypted backups). They move with the directory and the fingerprint stays the same ([moving a hub](deployment.md#deploying-and-moving-the-hub), [storage.md](storage.md#recovery-keys)) |
| Third-party services (vendor, configuration; shared by the whole domain) and their encrypted keys | The hub's Postgres (see [models.md](models.md#4-key-storage)) |
| Agents on each device: version, login method, expiry | The hub's Postgres (probed and reported by the node) |
| Agents' subscription login credentials | Only on that device, kept by the agent itself; the hub never touches them |
| Temporary copies of third-party keys | Node memory, a 0600 launch file under `~/.cove/node` (deleted when the session ends) and the agent's environment. A Claude Code child process may inherit the key; the terminal manager's launch environment does not contain it (see [models.md](models.md#4-key-storage)) |
| Closed (archived) sessions | Kept in hub storage indefinitely, never deleted automatically; the agent's original records also stay on the node |
| Devices in the domain (hardware ID, platform, roles, resource usage, last seen), node and client credential hashes, pairing code hashes, APNs tokens, notification preferences | The hub's Postgres (see [tables.md](tables.md)) |
| Repository, branch and worktree lists | Looked up live on the node, cached by the hub |
| Live terminals | The terminal manager (herdr-core) holds processes, screens and scrollback; the node keeps a headless xterm.js per terminal (screen plus 2000 lines of scrollback) and the terminal multiplexer (in memory) |
| Which terminal belongs to which session | The `cove.session` label on the terminal (stored by the terminal manager); a restarted node re-attaches by it. Launch facts per session (agent, directory, processes) are in the node's `terminals.json` ([storage.md](storage.md#node-local-files)) |
| Node id, node credential, hub address list, temporary copies of attachments to send | Local files on the node (no database). [Service install and uninstall](deployment.md#install-upgrade-and-uninstall), startup and diagnostics share one node directory, taken from `--node-dir`, then `COVE_NODE_DIR`, then `~/.cove/node` |
| Domain list, client credentials | Desktop: `domains.json` in the app's user data, with each credential sealed by `safeStorage` in the main process. iOS: Keychain (this device only). What else clients keep locally: [boundary.md](boundary.md#what-clients-cache-what-they-show-when-offline) |
| Session list and conversation cache | In the app, per domain; can be cleared and fetched again at any time |
| A session's turns and items (session page, `cove read`) | ABP's projection of turns and items in the hub's managed storage; the visible terminal screen is in the node's headless xterm.js |
| How far a session has been seen (a time, compared with the latest activity to show "unread") | Kept once on the hub and synced through `seen_at` in `_cove/session/list`: seen on any client counts as seen |
| Drafts, reading positions, branch expansion state, UI preferences | In the app on this device; not synced |
| Later extensions (assistant, memory, to-dos) | The hub |
