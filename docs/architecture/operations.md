# Operations, the gateway and reliable delivery

This document defines how the hub receives every request:

- the unified gateway;
- the operation table;
- how to recover after a write operation crashes;
- how errors are returned;
- version negotiation between parts.

Overall topology is in [overview.md](overview.md), code rules in [conventions.md](conventions.md).

`session/interrupt` and `session/close` also pass through this operation entry point to stamp `ext._cove.by`. When the CLI operates a session on its behalf, the hub writes the originating session per socket identity, kept with `turn.interrupt` and `session.close` respectively. When answering inside a session, the hub records the source from the calling credential as `app` or `cli`, and on success withdraws the notification with the matching `occurrence`. When the terminal handles it directly, withdrawal is triggered by the committed timeline event.

## 1. Hub gateway: every request passes through here

ABP does not do authorization: its aggregator handles and forwards native requests itself (`session/*`, `input/*`, `interaction/respond`, etc.) and terminal input frames; extension requests carrying `host` or `session` in their parameters are also forwarded straight to that node, without reaching handlers registered by the hub's extensions.

So registering handlers only for `_cove/*` cannot intercept permissions, audits and identity. The hub adds a gateway layer between client connections and the aggregator, and every entry point passes through it first. The gateway first splits the ABP frame, sees which method it is, then decides whether to admit it.

A domain has one user: no members, sharing or per-person visibility. The gateway must distinguish where a request comes from, not who can see what.

**Entry points**:
- the app's WebSocket (ABP frames plus `_cove/*`);
- HTTP for attachments;
- the command line relayed from a node;
- scheduled tasks inside the hub;
- extensions later.

**Every request goes through these in order**:
1. **Identify**: identity is determined by the authenticated connection, not by self-reported fields in the request:
   - client credential → which client (on which device);
   - for the command line relayed from a node, with `ABP_SESSION_ID`, the node verifies the session is running locally and the hub verifies the device the session belongs to. Without a session number, it runs as the device itself. When creating a session, the node fills in the default agent from the calling session, the hub fills in the default device from the authenticated connection, and then maps the CLI's directory to a workspace or worktree on the target device. For `worktree rm` the hub resolves names within that repository and accepts exact IDs from any directory. An explicit `--on` must match the target. On create and resume, the hub resolves the CLI's `--service` to a provider ID, looking first by ID, then by target agent and full name. Create uses the target agent's own login unless the caller passes `--service`. Resume uses the archived session's agent and saved service by default. The hub checks the latest device probe for create, resume and confirmed fork before reserving a name or making a checkout. Both the hub and mock hub check the cached probe before checking whether the node is online. They return `agent_unavailable` with the agent, device and reasons when the agent cannot run. See [Command-line interface](agent-comms.md#command-line-interface).
   - scheduled tasks, extensions → assigned inside the hub.
2. **Authorize** once in the gateway using the operation table.
   - The operation’s `callers` must include the caller kind. The device owner and an agent in a session both use `cli`. A session ID supplies attribution, audit identity and context defaults without changing permissions. `plugin/approval`, `plugin/answer` and manual `plugin/deliver` require the authenticated client connection. Neither a node relaying CLI operations nor a session answering an agent interaction can decide a hub plugin request.
   - The operation’s module must be enabled. Push, scheduled tasks, plugins, topics, IM channels and backup return `module_disabled` when disabled (see [extensions.md](extensions.md#1-built-in-hub-modules)).
   - An authenticated caller can operate all sessions and devices in the domain, with no further scoping by session or device. Files pane unwatch carries only the watch number, and it is checked that the watch was created on this connection.
   - `request/get` queries only the caller's own requests. For one-time codes issued to clients, it queries `code_used` within the validity period by authenticated client and issuing request number. After the redemption transaction commits, the gateway sends [`_cove/code/used`](api.md#44-other-notifications) only to the issuing client; shared device subscriptions carry no request number.
   - The gateway audits native ABP methods by category (`read`, `prompt`, `answer`, `interrupt`, `configure`, `lifecycle`, `terminal.write` in `METHOD_CATEGORIES`). Terminal input frames count as `terminal.write`, and `terminal/attach` and `terminal/take_control` go through this step too. The gateway records the authenticated caller for `session/set_meta` under `configure`. `cove rename` changes only the title. The gateway rejects attempts by the app or `cove call session/set_meta` to set `archived` or patch `ext._cove`.
   - A rejection returns ABP's `forbidden` (`-32008`), with `data.category` holding the rejected category.
3. **Stamp**: Cove's extra information goes into the `_cove` namespace of `ext` (ABP specifies that `ext` keys are `_<namespace>`), such as `_cove.from`, `_cove.origin`, `_cove.created_by`.
   - These fields are written only by the gateway; any `_cove` from the client is discarded.
   - The gateway writes the source into `ext._cove.by` for `session/close` and `session/interrupt`, see [api.md](api.md#15-fields-the-gateway-writes-into-ext_cove).
   - `session/close { mode: "terminate" }` can return success before the process exits. The hub archives after confirming exit, and pre-check and resume before archiving return `already_live`. If an authorized close request confirms that an already-existing session does not exist on the node side, the hub adds the archive. Repeated requests follow the same archived state, and transport errors and authorization rejections are not treated as exit.
4. **Audit**: an audit row written for ABP records the original request's `input_id` or `idempotency_key`, which can be cross-checked against letters, card answers and CLI errors by number. Record the operation to be written in the operation record, with its source (which client or device, which session's agent, which scheduled task or extension), in the same short transaction as the operation's status.
5. **Dispatch**:
   - `_cove/*` is handled by the hub itself, and regardless of whether the parameters carry `session` or `host`, it is never handed to the aggregator for forwarding; what needs a node (`_cove/worktree/*`, for example) is authorized and audited by the hub and then sent to that node itself;
   - when the target node is offline, immediately return `host_unreachable` without queueing (see [agent-comms.md](agent-comms.md));
   - everything else is admitted to the aggregator.

**What a connection can do is limited**:
- Client connections are rejected for `sessions/list`, `sessions/watch`, `session/create` and `session/resume`, which move to `_cove/*`. The gateway also rejects `sessions/import` and `session/adopt`. The app's and CLI's `session/agent_message` and `session/background_stop` are handed to the aggregator after authorization and archive checks, audited as `prompt` and `interrupt` respectively, and pass ABP targets and idempotency keys as is. How each ABP native method is admitted is in `ops/abp-policy.ts` (see [api.md](api.md#31-abp-native-methods-gateway-authenticates-then-hands-to-the-aggregator)).
- Node connections can upload the outbox, answer requests relayed from the hub, and forward local command lines. At startup they verify terminal labels through `archived_sessions`, scoped by the hub to the device authenticated on the connection. Local command lines carry the identity the node recognized (a session, or this device) and also pass through the gateway. `_cove` operations are limited by caller per the operation table, and ABP methods are forwarded per the CLI whitelist in `ops/abp-policy.ts`, with no subscriptions or terminal channels that depend on app connections. A node advertising `topic_homes` handles `topic/home` operations for local provisioning and staged transfers.
- **How it is tested**: send the same operation from the app, the command line and a scheduled task, and check that allow/deny, the source recorded in the audit, and invalidation after revocation are all the same.

## 2. Operation table (`ops/`)

All operations are registered in one place, the single source of truth.

**Each operation registers**:
- name;
- input and output (zod schemas);
- the allowed caller kinds in `callers`. Every current and future CLI command must give the device owner and agents in sessions identical access, including when an App-only operation gains a CLI command.
- which module it belongs to (none means core, always on);
- whether to audit;
- whether the result carries a secret (if so it is not stored in `requests`, and replaying the same number returns `result_unknown`);
- possible error names. An operation may list a shared error when it has its own reason to return it, as `session/create` and `worktree/remove` do for CLI worktree lookups.
- whether it can be retried;
- default values and limits the clients need.

**Naming** (the operation table test checks each, see [checks.md](checks.md#3-script-checks)):
- operation names use `resource/action`, each segment lowercase with underscores, such as `task/create` and `worktree/create`, with a `_cove/` prefix on the wire. Format: `^[a-z][a-z0-9_]*(/[a-z][a-z0-9_]*)+$`.
- Error names are `snake_case` noun phrases, such as `result_unknown`. Format: `^[a-z][a-z0-9]*(_[a-z0-9]+)*$`.
- Event names are `snake_case` past tense, such as `task_run_started`, same format as error names.
- Names are unique in the table; Cove error names do not collide with ABP error names.
- A letter lookup through `session/read` keeps input delivery separate from the recipient’s `wait_state`. The hub can answer with the latter alone while the input event is still in transit.
- ABP's own methods and errors keep their original names and are imported from its public package (`@agent-bridge/protocol`), not copied.

**All operations** are listed item by item in [api.md](api.md#3-operations) (sessions, projects and files, devices, domain, model services, scheduled tasks, notifications and presence), defined in `ops/`, and both places change in the same commit.

**Derived from the table**:
- TypeScript generates no files: the desktop, the simulated hub and release scripts import `@cove/backend/ops` by package name and use the zod schemas and derived types directly. Desktop protocol registration and packaging share the pairing link's `CONNECT_LINK_SCHEME`, and the release scripts and push configuration share the Apple team id and bundle identifier checks;
- Generation (`backend/scripts/gen-ops.ts`, registered in `scripts/generated.json`): one JSON Schema for each type and for each method's parameters and return under `ops/generated/schema/` (ABP types stay as `$ref`, and same-named ABP schemas exported as is from `ops/` such as `TerminalDisplay` also reuse ABP's JSON Schema and Swift types), the error-name to command-line exit-code mapping in `ops/generated/exit-codes.json`, and `apple/`'s `CoveOps.swift` (method name → parameter and return types and how long to wait for the answer, notification names, error names, client default constants, the selection order of all built-in agents, the rule for a plugin's short name and the [model registration rules](models.md)).
- APNs locating fields, the encryption envelope and the decrypted body are also generated with the operation contract, and the phone notification extension reads the same types.
- Swift types are generated by ABP's Swift generator from these JSON Schemas (`bun run abp:codegen --schema … --module CoveKit` at the repository root); Cove writes no separate type generator. Method parameter and return types are called `<operation-name>Params` and `<operation-name>Result` (`session/list` → `SessionListParams`), with a `Cove` prefix when the name collides with ABP;
- CLI subcommands and descriptions, shared by the `cove` skill and `cove help`. Every operation the CLI may call has a line in `OP_USAGE` that says when to use it, which `cove help call` prints. The error guide supplies both the text `hint:` line and the JSON `hint` field. The local `cove notices` command prints the embedded third-party notices without reading hub configuration or contacting a hub.

CI compares whether generated artifacts are up to date (`check:generated`, see [checks.md](checks.md)). "Append only, never remove" is not promised: operations, fields and error names can be renamed or removed; when client versions do not match, upgrade as required by section 5, and write no compatibility layer.

**Composite actions are done by the hub**: for example "open a session in a new worktree". The client calls once, the hub handles two steps and defines the result of intermediate failure: if the launch fails, reclaim the freshly created, clean checkout. If the user already has changes, keep the checkout and return `worktree_created_session_failed`.

The simulated hub and the gateway use the same Cove and ABP error names and status codes. Editing a queued input after it has been delivered returns `input_not_editable`, and clients refresh using the input state in the subscription. Native queue edits use the same prompt authorization as sending. Only an explicit `all: true` on `input/cancel` permits withdrawing other queued messages.

- `fs/browse` has the target node list one page of visible directories, and the hub matches project ids for this page, the current directory and any drive roots from a Windows node by device and real path.
- For `worktree/remove`, the hub returns `not_found` for an unknown device, a mismatched `--on`, an unregistered directory during name lookup or a missing worktree. A name in a registered plain directory returns `not_a_repo`. If multiple worktrees in the repository share a name, both `worktree rm` and `create --worktree` return `conflict { message }` asking for the worktree ID. The hub sends only the resolved ID and optional `force` to the node. An offline node or lost reply gives `host_unreachable`. The node checks again for `not_found`, then checks for `is_main_worktree`, `worktree_has_sessions` and, unless forced, `uncommitted_changes`. A failed Git removal returns `git_failed`.
- Projects are paginated by device and node registration position. `repo/move` and `repo/remove` are written to disk by the target node, and the hub updates the list and the `worktrees` subscription from the full report it subsequently receives. A missing project returns `not_found` for both. On move, if the given `before` is not on the same device, `not_found` is returned too. Before removal the hub checks unarchived sessions and in-flight launches, and the node checks local terminals. If the project still has sessions it returns `repo_has_sessions`; there is no forced removal option. The hub resolves CLI project references before saving a versioned [topic project list](topics.md).
- ABP's `sessions/list` paginates by last activity descending. The hub's `_cove/session/list` provides pagination and cursors by open order, and a single session's state change keeps its position. [Session list](api.md#41-session-list-_covesessionlist--topic-sessions)

**Contract tests** exercise every operation through dispatch with valid and invalid input and a disallowed caller where one exists. The gateway tests compare the full decision for both CLI identities on every operation open to `cli`. Module operations get a `module_disabled` case, and non-idempotent writes get a replay case.

## 3. Reliable delivery of write operations

After the hub sends a write operation, the node may have already started a process but crashed before replying, or may never have received it. All the hub sees is a timeout. Blithely resending might create two sessions; not resending might leave it stuck "in progress".

- **Request numbers**:
  - each write operation that may be retried carries a stable request number.
  - The hub persists in one short transaction: the request number, scope, parameter fingerprint, state (pending / dispatched / done / failed / unknown result) and the audit record.
  - The same request number returns the existing result. A repeated `plugin/deliver` joins the in-flight call. On restart the receipt pins the input and original destination. A confirmed child result or an accepted input completes delivery with no new write. See [request ids](api.md#14-request-ids-and-unknown-result).
- **Dispatch**:
  - the request number is carried along when dispatching to the node: the required `idempotency_key` of `session/create` and `session/resume`, and the `input_id` of `session/prompt` and `session/steer` (resending the same `input_id` gives a receipt with `replayed: true`).
  - ABP records `idempotency_key` in memory for only ten minutes and forgets it on Bridge restart, so deduplication relies on the hub's persistent record, with ABP's as a second line.
  - external actions such as starting a process can be queried by request number to see whether they were done: the node keeps what it did for 24 hours, and after reconnecting the hub checks "unknown result" ones by request number.
- **Uncertain results**:
  - mark a still-dispatched request unknown and keep it queryable without automatic replay. A live summary with the matching hub launch and request stamps can complete a create, even if the answer was lost.
  - the client shows "unknown whether it succeeded", the user checks with `_cove/request/get`, and after looking decides to retry or inspect.
- **Completion events**: claim by the specific `input_id` or that turn; an arbitrary turn of the target session cannot stand in for it.
- **Scheduled tasks**:
  - each scheduled run uses the task and planned time as its unique key. Plugin events and their run assignments commit together. CLI event forwarding uses a separate keyed operation. Only the App’s `plugin/deliver` can consume the submitted Inbox events. Card actions use `through` for Done, Later and Send. Sending again after a success takes a fresh request id and `again` equal to the input id the person saw. List actions always require the exact version. Read the [card destinations](plugins.md) with its event.
  - manual "run now", the scheduled trigger and the end of a run hold the task's row while they decide what may start, so no more run at once than the task allows.
- **Breakpoints to test**:
  - crash before and after commit;
  - crash after dispatch and before the reply;
  - replay of the result event.

## 4. How errors are returned

- **Expected failures** (bad input, no permission, module disabled, offline, conflict): returned with the unified result type, with error names from the table's error list (`ops/errors.ts`, listed in [api.md](api.md#7-error-names-and-cli-exit-codes)), never thrown. Error codes use only ABP error classes, with details in `data.name`.
- **Unexpected errors**. For each `internal` the operation layer records one `op_failed` line with the operation name, request id and, when there is a session, the session id. The request id prefers the write operation's idempotency key, and reads use the RPC or node-forwarded request id. The reason code distinguishes a missing handler, a handler returning `internal`, and a thrown exception. Exceptions record only allowed diagnostic codes, not raw error messages, credentials or request bodies.
- **ABP errors** are passed through as is (`stale_request`, `already_resolved`, `unknown_session`, `input_draft`, etc.), and command-line exit codes follow the table's mapping.
- **Do not swallow errors**: write no empty `catch`, and do not judge state from error text.

## 5. Version negotiation

The phone, desktop, hub, node and terminal manager (hc) are not upgraded at the same time.

**Four things to negotiate**:
- the ABP protocol version (`protocol_versions` in `initialize`; no intersection returns `unsupported_version`);
- the version of Cove extensions (`_cove/*`);
- the protocol between node and hub;
- the protocol between node and terminal manager (checked when the node connects; not new enough reports `terminal_host_incompatible`, see [terminals.md](terminals.md#3-the-herdr-core-adapter)).

**Rules**:
- when a connection is established both sides report the ranges they support and work by intersection (the client ↔ hub handshake is in [api.md](api.md#2-version-negotiation-and-connection-setup)).
- **Node too old**: return `node_outdated`, put its sessions read-only first, push it to upgrade, and restore after the upgrade (see [overview.md](overview.md#translation-on-the-node-and-remote-upgrades)). Terminals live in the terminal manager, so agents keep running while the node upgrades.
- **Client too old**: the hub returns `client_outdated` with the minimum required version. The app marks the affected domain as requiring a newer client. Other compatible domains remain usable. Install a newer build as described in [Building the apps](deployment.md#building-the-apps).
- **Hub too old** (the app updated first): the app marks the domain as requiring a hub update. "Update all" needs a hub the app can talk to, so run `cove hub upgrade` on the hub device (see [deployment.md](deployment.md#install-upgrade-and-uninstall)).
- **Do not write compatibility layers**: do not keep old fields or old operations for old versions, and do not write downgrade branches.
- Always ignore unrecognized fields.
- Before the first version where parts are not upgraded together (the first public release or the first TestFlight), settle the version numbers and minimum versions for these (see [roadmap](../roadmap.md#open-questions)).
