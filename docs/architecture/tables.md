# Hub tables
This document lists every table on the hub: columns, constraints, indexes and lock order. The rules for creating tables, writing to the database and changing tables on upgrade are in [database.md](database.md), the API in [api.md](api.md), and what nodes and clients store locally in [storage.md](storage.md#node-local-files) and [boundary.md](boundary.md#what-clients-cache-what-they-show-when-offline).

- The hub uses Postgres 18 (PGlite for development); nodes use no database.
- Running the migrations under `hub/db/migrations/` in order yields the current table structure; columns and constraints follow them, and this document only keeps why they were built this way.
- A domain has one user: no tables for members, sharing or accounts, and who did what is recorded in `audit_log`'s source.

---

## 1. General rules (applied to these tables)

- **id**: `text`, UUIDv7, injected by the caller (pure state machines do not generate ids). ABP session ids follow ABP.
- **Time**: Cove business tables always use `timestamptz`, with values from the injected clock, not `default now()`. Every business table has `created_at` and `updated_at` (not repeated below). ABP hosted tables follow ABP's development version (§2).
- **Optimistic locking**: objects modified concurrently by several clients (domain settings, devices, tasks, services) have `version int not null`, updating with `where version = $old`, and a mismatch returns `conflict`.
- **Soft delete**: devices, nodes, sessions and model services never delete rows (sessions, audits, runs and tasks must point at them); use `removed_at` / `revoked_at`. Other objects are deleted when they should be.
- **`jsonb` holds only**: `Actor`, a task's rule and action, a service's non-secret configuration, the whole cache blocks reported by nodes, and to-do parameters. Anything queried, sorted or joined by is an ordinary column. ABP's records and projections do not use `jsonb`; they store the original text (§2).
- **Timeouts**: business connections use `statement_timeout = DB_STATEMENT_TIMEOUT_MS` (5 seconds) and `lock_timeout = DB_LOCK_TIMEOUT_MS` (2 seconds); the connection verifying the structure uses its own `SCHEMA_LOCK_TIMEOUT_MS`, and the two sets of constants are separate.
- **Scale**: one user per domain, a few to a few dozen devices; sessions and events dominate, all in the ABP hosted tables.

---

## 2. ABP hosted tables (M1, `0001_abp_store.sql`)

Replicate ABP's development SQLite structure (`abp/tools/dev/src/store/schema.ts`) onto Postgres, implementing ABP's `Store` interface (`hub/db/abp-store/`), which must pass `@agent-bridge/conformance`'s store suite. Table names keep the `abp_` prefix; Cove adds no columns to these tables, and business code does not write them directly (only through the `Store` interface or the aggregator).

| Table | Columns | Primary key / index |
|---|---|---|
| `abp_meta` | `key text`, `value text not null` | PK `key` (records the ABP storage structure version) |
| `abp_sessions` | `session text`, `epoch integer not null default 0` | PK `session` |
| `abp_raw` | `session text`, `seq bigint`, `record text not null` | PK `(session, seq)` |
| `abp_term` | `session text`, `seq bigint`, `entry text not null`, `bytes bytea` | PK `(session, seq)`; kept empty ([storage.md](storage.md)) |
| `abp_epochs` | `session text`, `epoch integer`, `decoder text not null` | PK `(session, epoch)` |
| `abp_events` | `session text`, `epoch integer`, `seq bigint`, `envelope text not null` | PK `(session, epoch, seq)` |
| `abp_cursors` | `session text`, `path text`, `cursor text not null` | PK `(session, path)` |
| `abp_turns` | `seq_id bigserial`, `session text not null`, `epoch integer not null`, `id text not null`, `pos bigint not null`, `turn text not null` | unique `(session, epoch, id)`; index `(session, epoch, pos, seq_id)` |
| `abp_items` | `seq_id bigserial`, `session text not null`, `epoch integer not null`, `id text not null`, `turn text not null`, `pos bigint not null`, `item text not null` | unique `(session, epoch, id)`; index `(session, epoch, turn, pos, seq_id)` |
| `abp_interactions` | `seq_id bigserial`, `session text not null`, `epoch integer not null`, `id text not null`, `turn text` (nullable), `interaction text not null` | unique `(session, epoch, id)`; index `(session, epoch, turn, seq_id)` |
| `abp_summaries` | `session text`, `host text` (nullable), `workspace text` (nullable), `archived boolean not null`, `last_activity_at text not null`, `summary text not null` | PK `session`; indexes `(last_activity_at desc, session desc)`, `(host)` |

- **All payload columns use `text`**: the store suite requires records and events to round-trip exactly (unknown types, non-ASCII, base64 all byte-identical), and `jsonb` reorders keys and rewrites numbers.
- **`last_activity_at` uses `text`**: ABP's pagination token carries this string as is, and only the RFC 3339 original text compares correctly.
- **`seq_id`**: replaces SQLite's `rowid`, ordering the same `pos` by "first appearance"; updating a row does not change `seq_id` (`on conflict … do update` leaves it alone).
- **Writes are serialized per session**: the same store queues by session and call order first, then takes a connection from the pool. The transaction locks the existing `abp_sessions` row or creates the missing one with one statement, obtaining the current epoch. After the lock, each group of appends checks the first sequence against the stream's maximum and writes in one statement. Sequences within each group must increase in input order. Raw and terminal sequences span epochs. Event sequences are local to one epoch. Multiple sessions can run concurrently, and two same-sequence writes to the same store accept only the first to arrive.
- Each `writeBatch` is one transaction. The store groups up to 1024 writes by table between epoch changes. Repeated projection keys retain their first position and last value, and each cursor path retains its last value. Starting an epoch first flushes earlier groups so its checks and pruning see every preceding write.
- The DDL of these tables belongs to Cove's migration files (`0001_abp_store.sql`, written together with `abp_meta`'s `schema_version`); `abp-store/` only reads and writes data, never creating tables.
- The session list joins `abp_summaries`. Sessions with pending requests and background information on one page share one query, taking attributed subagent pending sessions by the current epoch from the `abp_interactions_agent_pending` partial index.
- Task output looks up tool items by `(session, epoch, id)`. A Monitor uses the `abp_items_monitor` partial index, taking only numbered Monitor events, locating by session, epoch and task number, paging in reverse by `(pos, seq_id)`.
- Push recovers the agent parent-child relationships and permission sources from the latest state and capability updates before each page begins, via the `abp_events_state` and `abp_events_capabilities` partial indexes, taking one each in reverse by `(session, epoch, seq)`. Session summaries are merged and updated and cannot represent the state when the request occurred.
- Indexes and notification queries use `abp_projection` only when extracting JSON fields, ignoring null characters and lone surrogates PostgreSQL cannot decode. Hosted records still store the original JSON text, and events and bodies are parsed from the original directly.

---

## 3. Cove business tables

### 3.1 M1 (`0002_core.sql`)

#### `domain_settings`: domain settings (key-value)

| Column | Type | Constraint |
|---|---|---|
| `key` | `text` | PK; check `key in ('name', 'backup', 'connection', 'recovery', 'automations')` |
| `value` | `jsonb` | not null; shape defined by `ops/` zod (per key) |
| `version` | `int` | not null |

- `name` = `{ name }`; `backup` = `{ auto, path, keep_daily, keep_weekly }`; `connection` = `{ attachment_max_bytes }` (the value in the hub configuration is only the initial value at domain creation); `automations` = `{ paused }` (every scheduled task paused as a whole); `recovery` = `{ method: "random" | "passphrase" }` (written only by `cove hub`).
- One row per category, each with its own `version`, so `domain/update_settings` carries a version per category (api.md §3.5). Adding a category extends the key constraint in a new migration, `not valid` first then `validate`. Who changed it is in `audit_log`.
- Runtime state (backup results, update progress) is not kept here, but in `backups`, `updates` / `update_targets`.

#### `domain_profiles`: retained, unused

Domains have no user profile any more, and no operation reads or writes this table. It stays until the next release drops it ([two-release rule](database.md#4-migrations-on-upgrade)): domain creation still writes one row, the domain's name as its placeholder name, so a hub rolled back to the previous release still finds it, and existing names and avatars are kept, not deleted.

| Column | Type | Constraint |
|---|---|---|
| `only_row` | `boolean` | PK, default true, check true |
| `name` | `text` | Required, non-empty after trimming |
| `avatar_ref` | `text` | Nullable, FK → `files(ref)` on delete restrict |

#### `devices`: a device (one physical machine)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `hardware_id` | `text` | Nullable; partial unique `where hardware_id is not null and removed_at is null` (can be added back after removal) |
| `name` | `text` | not null; partial unique `(lower(name)) where removed_at is null` (the CLI's `--on <device-name>` relies on it; on pairing or joining, duplicates get a suffix `iPhone (2)`) |
| `platform` | `text` | not null; check `in ('macos', 'linux', 'windows', 'ios', 'ipados')` |
| `arch`, `os_version`, `model` | `text` | Nullable |
| `is_hub` | `boolean` | not null default false; partial unique `(is_hub) where is_hub` |
| `last_seen_at` | `timestamptz` | Nullable |
| `removed_at` | `timestamptz` | Nullable (when this machine has no node in use, no unrevoked client, and is not the hub, written by the remove-node or revoke-client transaction as "device wrap-up" (§4); afterwards no longer listed, releasing the device name and hardware id; the row is kept so historical sessions can show the device name) |
| `version` | `int` | not null |

- **Merge rule**: merge into one by `hardware_id` (the node and desktop on the same computer are one device); when the hardware id cannot be read, create a new row (12-07).
- Client-only devices (phones, tablets): iOS does not report a hardware id, and re-pairing carries `client_id` to reuse the original row (api.md §5.1 `ClientInfo`); only a new pairing is a new device.
- Re-pairing with a `client_id` for a client that was revoked: revive the original `clients` row (clearing `revoked_at`) and device row (clearing `removed_at`; if the device name or hardware id was taken by another device in use meanwhile, create a new row).

#### `nodes`: the node role on a device

| Column | Type | Constraint |
|---|---|---|
| `device_id` | `text` | PK; FK → `devices(id)` on delete restrict |
| `host_id` | `text` | not null; unique (ABP's host id) |
| `version` | `text` | not null (as reported by the latest hello) |
| `protocol` | `int` | not null |
| `install` | `text` | not null; check `in ('docker', 'direct')` |
| `joined_at` | `timestamptz` | not null |
| `last_connected_at` | `timestamptz` | Nullable |
| `removed_at` | `timestamptz` | Nullable |

- The host name is stored only in `devices.name`. The gateway finds the node by `nodes.host_id` and joins the device via `device_id`. Lists and pushes take the current name, so renames show even while offline.
- Online state, outbox errors and live resources are only in hub memory (they only make sense while the node is connected; after a hub restart they are known again when the node reconnects).
- **Re-joining after removing the same device** (merged into the original device row by hardware id, for example the desktop is still in use and only the node was removed): the original `nodes` row is revived — clear `removed_at`, refresh `version`, `protocol`, `install`, `joined_at`, keep the original `host_id` (so it matches historical sessions' `abp_summaries.host`), and issue a new credential. No new row is inserted, so the primary key does not conflict and `sessions.node_device_id` still points correctly.

#### `clients`: paired clients (app, desktop)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `device_id` | `text` | not null; FK → `devices(id)` on delete restrict |
| `kind` | `text` | not null; check `in ('desktop', 'ios')` |
| `app_version` | `text` | not null |
| `notify_pending`, `notify_done`, `notify_error`, `notify_sound` | `boolean` | not null default true |
| `last_seen_at` | `timestamptz` | Nullable |
| `revoked_at` | `timestamptz` | Nullable |
| `revoke_reason` | `text` | Nullable; check `in ('logout', 'revoked', 'restored')`; check `(revoked_at is null) = (revoke_reason is null)` |

- Index: `(device_id)`.
- The hub fetches desktop updates when an unrevoked desktop client joins to a non-removed `devices` row with `platform = macos`.
- The four notification switches are read and written together, so they stay here without splitting the table. Push goes to every unrevoked client, each per its own switches.

#### `credentials`: credentials (hashes only)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `kind` | `text` | not null; check `in ('client', 'node')` |
| `token_hash` | `bytea` | not null; unique (SHA-256, 32 bytes) |
| `client_id` | `text` | FK → `clients(id)` on delete cascade |
| `node_device_id` | `text` | FK → `nodes(device_id)` on delete cascade |
| `last_used_at` | `timestamptz` | Nullable (written at most once per minute) |
| `revoked_at` | `timestamptz` | Nullable |

- check (by kind): `client`: `client_id` non-null, `node_device_id` null; `node`: the reverse.
- Indexes: `(client_id)`, `(node_device_id)`.
- A client credential stays valid until the client is revoked (`client/revoke`) or logs out of the domain on this machine; revocation is per device and does not touch other clients.
- **Restore** (`cove hub restore` to an earlier snapshot, not moving the same data): after recovery, one transaction revokes all `client` credentials (`clients.revoke_reason = 'restored'`) and pauses all tasks (`paused_reason = 'restored'`), keeping `node` credentials so sessions are not interrupted.

#### `one_time_tokens`: one-time tokens (pairing codes, node join)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `kind` | `text` | not null; check `in ('pairing', 'node_join')` |
| `issued_by` | `text` | Nullable, FK → `clients(id)` on delete cascade, the issuing client |
| `request_id` | `text` | The original issuing request number, both empty or both set with `issued_by` |
| `secret_hash` | `bytea` | not null; unique (SHA-256) |
| `state` | `text` | not null; check `in ('pending', 'used')` |
| `credential_id` | `text` | FK → `credentials(id)` on delete set null; the credential issued when used |
| `expires_at` | `timestamptz` | not null (all 10 minutes) |
| `used_at` | `timestamptz` | Nullable |

- Who creates: connected clients calling `client/create_pairing` or `node/create_join`, or the command line on the hub device (via the management socket).
- When issued by the management socket both columns are empty. For client issuance, redemption state within the validity period is queried by the `(issued_by, request_id, expires_at)` index. Request numbers are unique per client across operations, and are kept longer than the code's validity. There are also `(kind, expires_at)` and `(credential_id)` indexes.
- Use = `update … set state = 'used', used_at = $now where secret_hash = $h and state = 'pending' and expires_at > $now`, and 0 rows means "absent, used or expired". Expired ones are cleaned by `jobs`.

#### `sessions`: Cove's session row (one row per ABP session)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK (= ABP session id; no foreign key into `abp_*`) |
| `node_device_id` | `text` | not null; FK → `nodes(device_id)` on delete restrict |
| `created_by` | `jsonb` | not null (`Actor`, for showing the source and for `session/list` filtering by creator) |
| `name` | `text` | Nullable, check matching `^[a-z0-9_-]{1,32}$`. Consistent with `ext._cove.name`, kept through archiving, cleared on resume if the original name is taken |
| `request_id` | `text` | Nullable (the request number that created it; used to claim it when the result is unknown) |
| `workspace_id` | `text` | Nullable (the project registration id chosen at hub startup, written for ordinary directories too. No foreign key to the project cache) |
| `worktree_id` | `text` | Nullable (the worktree id on the node; no foreign key, as `device_workspaces` is only a cache) |
| `subdir` | `text` | Nullable (the working directory relative to the workspace; read by resume, fork and `launch_params` after the in-flight launch is deleted) |
| `purpose` | `text` | Nullable; check `purpose in ('agent_setup')` (temporary terminal that installs, updates or signs in to an agent; not in the list) |
| `opened_at` | `timestamptz` | not null (the moment opened or resumed; the list is ordered by it) |
| `archived_at` | `timestamptz` | Nullable (written by the hub when the session ends, cleared on resume) |
| `archive_close` | `jsonb` | Nullable. When the hub confirms closing an orphaned session, saves `{ at, ext }` together with the archive time, cleared on resume; the list returns it in the same `summary.close` shape. |
| `notify_epoch`, `notify_seq` | `bigint` | The consumed ABP timeline position, initially 0 |
| `seen_at` | `timestamptz` | Nullable (where seen; moves forward when any client has seen it: `update … where seen_at is null or seen_at < $new`) |
| `topic_id`, `replaced_by` | `text` | Nullable. The topic it is in, and the session that took over from it as the main one ([topics.md](topics.md#5-table)) |
| `search_text` | `text` | not null default '' (title, repository, branch and device name joined, lowercased; updated by the hub when the summary changes) |

- Indexes:
  - `(opened_at, id) where archived_at is null and purpose is null` (active sessions, paged by open order);
  - `(archived_at desc, id desc) where archived_at is not null and purpose is null` (archived);
  - non-null `name` unique among active sessions; a separate index for non-null names of archived ones for lookup;
  - ordinary sessions created by agents indexed by `(created_by ->> 'session', opened_at, id)`;
  - `(node_device_id)` (filtering by device, finding above sessions when removing a node);
  - partial unique `(request_id) where request_id is not null` (finding by it when verifying "unknown result");
  - `gin (search_text gin_trgm_ops)` (`pg_trgm`, bundled in the official `postgres:18` image; when PGlite lacks it, fall back to a sequential `ilike` scan, affecting development only).
- **List**: `_cove/session/list` takes all (excluding temporary terminals), paging by `(opened_at, id)` with keyset pagination (the cursor is these two values), and state changes do not move position.
- **Fork**: the new row's `workspace_id`, `worktree_id` and `subdir`, plus provider, model id and level, are copied from the parent session.
- **Unseen**: time is used, not turns, since ABP summaries have no turn sequence; `seen_at` is compared with `last_activity_at`.
- **Only Cove's own facts are stored**: source, directory, open and archive times, where seen, search text. Title, state, repository and branch are not copied but taken from the ABP summary. `archived_at` is recorded when the hub decides to archive (synced on ABP's side by the hub sending `session/set_meta { archived: true }`).
- Relationship with `Session.ext._cove`: `ext._cove` is a copy for clients, written by the gateway; **queries look only at this table**.

#### `requests`: request ids

| Column | Type | Constraint |
|---|---|---|
| `scope` | `text` | Caller: `c:<client_id>`, `s:<session_id>` (an agent in a session), `d:<device_id>` (the command line in a terminal outside Cove), `t:<task_id>` |
| `session_name` | `text` | Nullable; the occupied name is partially unique while state is `pending`, `dispatched` or `unknown` |
| `request_id` | `text` | |
| `op` | `text` | not null |
| `params_hash` | `bytea` | not null (SHA-256 of the normalized parameters) |
| `state` | `text` | not null; check `in ('pending', 'dispatched', 'done', 'failed', 'unknown')` |
| `node_device_id` | `text` | Nullable (which device it was dispatched to; when `unknown`, asked after the node reconnects) |
| `result` | `jsonb` | Nullable |
| `error_name` | `text` | Nullable |
| `expires_at` | `timestamptz` | not null (`REQUEST_KEEP_MS` = 24 hours, then cleaned by `jobs`) |

- Create or resume occupies the name before starting. A create duplicate returns `name_taken`; a resume duplicate releases that request's name, and on successful resume the old name is cleared. Other name occupations are released when the request settles, and kept until verification or expiry when the result is unknown.
- PK `(scope, request_id)`; indexes `(expires_at)`, `(node_device_id) where state = 'unknown'`.
- Operations whose result contains a secret (`client/create_pairing`, `node/create_join`) record only `done`, with `result` empty; calling again with the same number returns `result_unknown`.
- Operations that need a node use two short transactions: insert `pending` → change to `dispatched` before dispatch → change to `done` / `failed` in the transaction that receives the result. Disconnect after dispatch changes it to `unknown`, and it is **not replayed automatically**.
- A live hosted summary can settle a `dispatched` or `unknown` create for the same scope, request ID and node. Only the writer that inserts the session records its file uses and settles the request. On reconnect the hub also sends `request_status` (api.md §6) and settles unknown requests the node recognizes.

#### `audit_log`: operation audit (append-only)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK (UUIDv7, ordered by time) |
| `at` | `timestamptz` | not null |
| `actor` | `jsonb` | not null (`Actor`: which client or device, which session's agent, which scheduled task or extension) |
| `op` | `text` | not null (`_cove/…` or ABP method name) |
| `category` | `text` | Nullable (ABP method category) |
| `session_id` | `text` | Nullable |
| `target` | `text` | Nullable (id of a device, client, task, etc.) |
| `outcome` | `text` | not null; check `in ('ok', 'error')` |
| `error_name` | `text` | Nullable |
| `request_id` | `text` | Nullable |

- No foreign keys (the audit must outlive what it points at). Indexes `(session_id, id) where session_id is not null`, `(target, id) where target is not null`.
- Visible only through `cove audit` (12-07); kept for `AUDIT_KEEP_DAYS` (default 180) days, cleaned by `jobs`.
- What is recorded: all write operations, all `forbidden`; read operations are not recorded. Message bodies are not recorded.

#### `files`, `uploads`, `file_uses`: attachments

`files`: content (deduplicated by hash)

| Column | Type | Constraint |
|---|---|---|
| `ref` | `text` | PK (SHA-256 hex; the file is at `files/<first two chars of ref>/<ref>`) |
| `size` | `bigint` | not null |
| `mime` | `text` | not null (verified by the hub against the file header) |
| `kind` | `text` | not null; check `in ('image', 'file')` (judged by file header; whether to send as an image or a file is chosen by the client in the ABP input, see api.md §1.6) |

`uploads`: one upload

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `name` | `text` | not null |
| `mime` | `text` | not null |
| `size` | `bigint` | not null |
| `received` | `bigint` | not null default 0 (the resumable offset; `HEAD` returns it) |
| `ref` | `text` | FK → `files(ref)` on delete restrict; filled only when complete |
| `expires_at` | `timestamptz` | Nullable (`UNSENT_UPLOAD_TTL_MS` = 7 days; set to null when used) |

- Indexes: `(ref)`, `(expires_at) where expires_at is not null`.

`file_uses`: who used this attachment (deciding whether a node can fetch it, and whether it can be cleaned)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK; `domain_logo` for the domain's logo, which has no session |
| `ref` | `text` | not null; FK → `files(ref)` on delete restrict |
| `session_id` | `text` | FK → `sessions(id)` on delete cascade; Nullable |

- partial unique `(ref, session_id) where session_id is not null`; indexes `(session_id)`, `(ref)`.
- A client with a credential can download it; the node only gets attachments used by local sessions or carried by an in-flight launch.
- Scheduled tasks add `task_id` (§3.4).
- Cleanup: only when an `uploads` entry expired and neither `file_uses` nor a retained `domain_profiles.avatar_ref` references this `ref` is the `files` row and the file deleted.

#### `device_agents`: agents on a device (node probe results)

| Column | Type | Constraint |
|---|---|---|
| `device_id` | `text` | FK → `devices(id)` on delete restrict |
| `agent` | `text` | ABP agent id |
| `name` | `text` | not null |
| `installed`, `installable` | `boolean` | not null |
| `version` | `text` | Nullable |
| `login_state` | `text` | not null; check `in ('ok', 'required', 'expired', 'unknown')` |
| `models` | `jsonb` | Nullable, subscription models, levels, defaults and image capability probed by the node |
| `login_method`, `login_account` | `text` | Nullable |
| `login_expires_at` | `timestamptz` | Nullable |
| `checked_at` | `timestamptz` | not null |

- PK `(device_id, agent)`. On receiving `agents_probed` the whole group is replaced in one transaction.
- Stored so the device card can still show agent icons and versions while the node is offline.

#### `device_workspaces`: projects and worktrees on a device (cache reported by node)

| Column | Type | Constraint |
|---|---|---|
| `device_id` | `text` | FK → `devices(id)` on delete restrict |
| `id` | `text` | workspace id (= ABP workspace id) |
| `data` | `jsonb` | not null, the projects and checkouts reported by the node |
| `position` | `integer` | not null, ≥ 0, report order within the device with topic homes grouped last. Only ordinary projects expose this index as their position. Index `(device_id, position)` for ordered pagination |
| `path` | `text` | A stored column generated from `data.path`, not null; index `(device_id, path)` for matching the directory page |

- `repo/remove` checks unarchived ordinary sessions by device and project. The hub checks in-flight launches before and after querying the database, matching by `sessions.workspace_id`. Sessions without this value, such as adopted ones, are matched by the summary written in the same transaction or by the `worktree_id` under the project. Removing the registration only updates the project cache; archived rows and summaries are kept, and resume resolves by the original path and writes back the new project and checkout id.
- PK `(device_id, id)`. On receiving `worktrees` it updates positions and data in one transaction and removes absent projects. A position-only change also pushes that project. A Git project's `data.local_branches` keeps the last reported local branch names, used to judge while the node is offline whether an archived session's original branch still exists. CLI directory lookup includes retained home identities so that implicit directory selection skips topic homes even after dissolution. The source of truth is the node's local `repos.json` ([storage.md](storage.md#node-local-files)).

#### `backups`: backup records

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `trigger` | `text` | not null; check `in ('auto', 'manual', 'pre_upgrade')` |
| `state` | `text` | not null; check `in ('running', 'ok', 'failed')` |
| `path` | `text` | not null |
| `size_bytes` | `bigint` | Nullable |
| `error_name` | `text` | Nullable |
| `started_at` | `timestamptz` | not null |
| `finished_at` | `timestamptz` | Nullable |

- partial unique `(state) where state = 'running'` (only one at a time); index `(started_at desc)`.
- How many to keep is decided by domain settings `backup.keep_*`; deleting backup files deletes the row too. A backup taken before a migration has a row only while it runs beside the hub; [storage.md](storage.md#automatic-backup-and-failure-recovery) says how long it is kept.

#### `jobs`: to-do items

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `kind` | `text` | not null (a fixed name, see below) |
| `dedupe_key` | `text` | not null |
| `params` | `jsonb` | not null |
| `run_at` | `timestamptz` | not null |
| `deadline_at` | `timestamptz` | Nullable |
| `attempts` | `int` | not null default 0 |
| `last_error` | `text` | Nullable |
| `state` | `text` | not null; check `in ('pending', 'failed')` (deleted when done) |

- unique `(kind, dedupe_key)`; index `(state, run_at)`.
- Kinds (names written in `hub/jobs/kinds.ts`):
  - M1: `backup_daily`, `cleanup_uploads`, `cleanup_requests`, `cleanup_tokens`, `cleanup_audit`, `cleanup_terminal_log`, `cleanup_migration_backups`, `backfill_<n>`;
  - M2: `push_send`, `push_withdraw`, `push_escalate`, `cleanup_notifications`;
  - scheduled tasks: `task_due` (one row per task that has a next time, `dedupe_key` = the task id, replaced with a new row whenever that time changes), `cleanup_task_runs`; topics: `topic_home` (backfill after explicit replacement, keyed by the new session), `topic_close` (`dedupe_key` = the session to close);
  - M7: `update_round`.
- M1's kinds are resident: one row each (`dedupe_key` an empty string), not deleted when done but `run_at` changed to schedule the next. The cleanups are written at the hub's first startup and run once immediately; `backup_daily` is written only after the domain is created, first running at the next local 3 a.m. A cleanup batch that deletes a full `CLEANUP_BATCH` rows runs again immediately, otherwise after `CLEANUP_INTERVAL_MS` (1 hour); `cleanup_uploads` and `cleanup_terminal_log` skip this round when a backup is running.
- After a failure it backs off per the rule the kind declares (`JOB_RETRY_FIRST_MS` = starts at 1 minute and doubles, up to `JOB_RETRY_MAX_MS` = 1 hour); resident kinds never give up, and `last_error` stays until the next success; ones with an attempt limit or past `deadline_at` are recorded as `failed` and deleted after `FAILED_JOB_KEEP_MS` (7 days). The hub takes only kinds it recognizes; other kinds written by a newer hub are left alone.

### 3.2 M2 (`0004_push.sql`)

#### `push_registrations` (one row per iOS client)

| Column | Type | Purpose |
|---|---|---|
| `client_id` | `text` | Primary key, references the client, cascading delete |
| `generation` | `text` | A new value per registration, used to void invalid receipts |
| `environment` | `text` | `production` or `sandbox` |
| `token_hash`, `token_ciphertext`, `token_nonce` | `bytea` | Locate the token with a keyed digest, the ciphertext is decrypted when sending, the nonce is 12 bytes. Environment and digest are unique together |
| `public_key`, `key_id` | `bytea`, `text` | 32-byte X25519 public key and receiver key id |

Deleted on logout or revocation. When a token of the same environment is reassigned to another client, the old ownership and delivery records are cleared together.

#### Notifications, receivers and replay

Desktop presence is registered by in-process notification connections. They are cleared on disconnect, and each client's notification delivery and reconnect snapshot still come from persisted `notification_deliveries`.

| Table | Primary key | Fields and purpose |
|---|---|---|
| `notifications` | `key` | The logical key is a digest of domain, session, request kind and request number. `id` is unique across the table and computed from the current occurrence. Also stores `session_id, request_id, occurrence, revision, kind, interaction_kind, background, preview, state, event_at, posted_at, withdrawn_at`. The nullable `background jsonb` records the item id, kind and known outermost agent id. Categories are `pending/done/error`, states are `posted/withdrawn` |
| `notification_deliveries` | `(notification_key, client_id)` | The actually assigned receiver. `previous_id` points at the id to replace, `attempted_id` records the id last attempted to APNs, with cascading deletes on both foreign keys |
| `notification_receipts` | `key` | Dedupe digest and `session_id`, cascading with the session |

- A message that failed before terminal delivery uses a request key derived from the input id and an occurrence equal to its creation timestamp. The latest revision wins on replay. An input that succeeds without a failure creates no notification row.
- `notifications` is indexed by `(session_id, state, event_at)` and withdrawn ones by `withdrawn_at`. The desktop stream syncs only this client's valid assignments, with title, agent id and device name fetched live.
- `cleanup_notifications` cleans withdrawn content older than `NOTIFICATIONS_KEEP_DAYS` (7 days) in batches, keeping the dedupe digest. While push is off only digests are recorded. Replay does not revive cleaned notifications, and the same session can still receive old events that were never handled.
- The timeline advances page by page: lock the session and update the consumer cursor first, then batch-write notifications, receivers and to-dos. Later operations only update the desktop escalation to-do's deadline, with presence kept in memory.

### 3.3 M3

Letters and agents' operation records are defined separately in M3 per agent-comms.md; "what other agents did" on a session is first read from `audit_log` (`actor.kind = agent` and `session_id` = this session), without a new table.

### 3.4 Scheduled tasks (`0005_automations_plugins.sql`, `0006_task_options.sql`)

#### `tasks`: scheduled tasks

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `name` | `text` | not null |
| `triggers` | `jsonb` | not null (`TaskTrigger[]`) |
| `action` | `jsonb` | not null (`TaskAction`; the model stores the real model id, not the level) |
| `max_running` | `int` | not null; check 1 to 10 |
| `when_full` | `text` | not null, default `queue`; check `in ('queue', 'skip')`. What becomes of a due time while `max_running` runs go on |
| `close_session`, `same_session`, `report` | `boolean` | not null; the first two default false, `report` true |
| `session_id` | `text` | FK → `sessions(id)` on delete set null, indexed. The session a task with `same_session` goes on in |
| `paused_reason` | `text` | Nullable; check `in ('user', 'once_done', 'restored', 'event_limit')`. A task is paused when it has one |
| `next_at` | `timestamptz` | Nullable. The `task_due` job with another time is not this task's any more |
| `failure_seen_at` | `timestamptz` | Nullable ("unseen failure" = the last failure's `finished_at` later than it, with no success after that failure) |
| `created_by`, `updated_by` | `jsonb` | not null (`Actor`) |
| `version` | `int` | not null; moves on edits, not when the schedule goes on |

#### `task_runs`: run records

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK. Also the request id and the message id of what the run sends |
| `task_id` | `text` | not null; FK → `tasks(id)` on delete cascade |
| `planned_at` | `timestamptz` | not null |
| `trigger` | `text` | not null; check `in ('schedule', 'manual', 'event')` |
| `event_data`, `event_input` | `jsonb` | Nullable. Event ids, latest title and grouping fields survive source cleanup. Keep the prepared input only until launch resolves |
| `state` | `text` | not null; check `in ('queued', 'running', 'ok', 'failed', 'stopped', 'skipped')` |
| `reason` | `text` | Nullable (`TASK_RUN_REASONS`, or the name of the error a launch met) |
| `session_id` | `text` | FK → `sessions(id)` on delete set null |
| `turn_id` | `text` | Nullable. The turn whose end is this run's, once known |
| `summary` | `text` | Nullable |
| `exit_code` | `int` | Nullable (terminal commands) |
| `started_at`, `finished_at` | `timestamptz` | Nullable |
| `closes` | `boolean` | not null, default false. The run succeeded and its session is still to be closed |
| `opens` | `boolean` | not null, default false. The session this run opens is the one its task goes on in; a change of the task takes it back |

- partial unique `(task_id, planned_at) where trigger = 'schedule'` (one due time does not run twice); indexes `(task_id, created_at desc, id desc)`, `(task_id, created_at, id)` over queued and running ones, `(session_id)`, `(finished_at) where closes`.
- Whoever adds, starts or ends a run holds the lock of its task, so the number running never passes `max_running`.
- The session of a run is found by `sessions.request_id`, also when the launch's answer was lost.
- Each task keeps only the most recent `TASK_RUNS_KEPT` = 500 finished runs, cleaned by `cleanup_task_runs`.

#### Changes to other tables

- `file_uses` adds `task_id text` FK → `tasks(id)` on delete cascade; partial unique `(ref, task_id) where task_id is not null`; index `(task_id)`; check `num_nonnulls(session_id, task_id) = 1 or id = 'domain_logo'`. An attachment a task no longer uses expires like an upload that was never sent, unless a session uses it.
- `notifications` adds `task_id text` FK → `tasks(id)` on delete cascade and `reason text`, and `session_id` becomes nullable: a run that never got a session is still told about. at least one of the two is required except for plugin requests. `notification_receipts.session_id` becomes nullable too.
- `domain_settings` accepts the key `automations`, and an existing domain gets its row.

### 3.5 M6 providers and models (`0002_core.sql`)

| Table | Columns | Types and constraints |
|---|---|---|
| `providers` | `id`, `agent`, `name` | text, primary key id, (agent, name) unique among valid rows |
| | `config_text` | text, sanitized and normalized native configuration |
| | `secrets_ciphertext`, `secrets_nonce`, `key_last4` | bytea, bytea, nullable text. Valid rows carry AES-256-GCM ciphertext and a 12-byte nonce, with the provider id as associated data |
| | `version`, `created_at`, `updated_at`, `removed_at` | Version starts at 1. Times are timestamptz, only the removal time nullable |
| `provider_models` | `id`, `provider_id` | text primary key and foreign key to providers(id), restricted delete |
| | `name`, `identity` | text, raw model ID and the identity after folding aliases. (provider_id, identity) unique among valid rows |
| | `context_window`, `efforts`, `default_effort`, `image_input` | positive bigint, jsonb string array, nullable text, boolean |
| | `other`, `version`, `removed_at` | nullable text native settings, positive integer version, nullable timestamptz |

Providers paginate by id, and models within a group by (provider_id, id). Editing the same registration locks the provider first. Removing a provider empties the ciphertext, nonce and suffix in the same transaction, and the whole group leaves the menu. Removing a model keeps its stable id, and archived sessions use it to prompt for a new choice.

`sessions.service_id` and `model_id` reference the two registration tables respectively, `model_effort` records this choice, and subscription providers and models have empty foreign keys. Fork inherits the choice. Archived resume takes the current raw model name by stable id. A choice that takes effect only on the next message is kept in `pending_switch`, and on success the effective choice is updated once and the pending value cleared.

#### `session_switches`, switch history receipts

One row per trigger input, growing independently per session, kept after archiving. Committed together with the `sessions` choice, not written to ABP hosted tables.

| Column | Types and constraints |
|---|---|
| `id` | text primary key, a time-ordered id generated by the hub |
| `session_id`, `input_id` | text, the former referencing `sessions(id)` and deleted with the session. The two columns are jointly unique, and replays look up this pair |
| `result` | jsonb, the receipt's `target`, `outcome`, optional `reason` and `restored`, read and written whole. Does not store message bodies, launch configuration or credentials |
| `created_at`, `updated_at` | timestamptz, unchanged after writing. `created_at` is the receipt's `at` |

Index `(session_id, id desc)` for paging history. On a successful switch, the gateway also hands the public receipt to ABP with the input, and ABP records it on the user message.

### 3.6 M7 (`0006_updates.sql`)

#### `updates`, `update_targets`: all-updates

`updates`

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `version` | `text` | not null |
| `state` | `text` | not null; check `in ('running', 'done', 'failed')` |
| `started_at` | `timestamptz` | not null |
| `finished_at` | `timestamptz` | Nullable |

- partial unique `(state) where state = 'running'`; index `(started_at desc)`.
- A late node success locks the latest `updates` row before correcting its failed `update_targets` row. It clears the error and sets the round to `done` when all targets are done, preserving `finished_at` and leaving jobs alone. `node_removed` and hub failures stand. `update/retry` opens a new round (a new row) targeting online devices not yet on the target version at the time; if the hub is already on the target version, no hub row is created.

`update_targets`

| Column | Type | Constraint |
|---|---|---|
| `update_id` | `text` | FK → `updates(id)` on delete cascade |
| `device_id` | `text` | FK → `devices(id)` on delete restrict |
| `role` | `text` | not null; check `in ('hub', 'node')` |
| `state` | `text` | not null; check `in ('pending', 'updating', 'done', 'failed')` |
| `error_name` | `text` | Nullable |

- PK `(update_id, device_id, role)`: the hub's device usually has a node too, giving two rows in a round (hub first, node after); index `(device_id)`.
- `UpdateRound.total / done / failed` count only `role = 'node'` rows; the hub row is given separately (api.md `UpdateRound.hub`).
- When an old hub version starts and sees a `running` round while it is not the target version → the hub row and the whole round are marked `failed`, and no node is pushed ([boundary.md](boundary.md#all-updates-m7)).

---

### 3.10 Plugins (`0005_automations_plugins.sql`)
#### `plugin_libraries`: repositories plugins come from
| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `url` | `text` | not null; unique (`https`, without `.git`) |
| `name` | `text` | not null |
| `single` | `boolean` | not null (one plugin instead of a library) |
| `commit_id` | `text` | not null (the commit the archive in `plugins/libraries/` is of) |
| `offers`, `skipped` | `jsonb` | not null (`PluginOffer[]`; folders that cannot be used, and why) |
| `checked_at`, `created_at`, `updated_at` | `timestamptz` | not null |

#### `plugins`: installed plugins
| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `library_id` | `text` | FK → `plugin_libraries(id)` on delete set null |
| `library_path` | `text` | Nullable (its folder in the library) |
| `key` | `text` | not null; unique (the short name) |
| `folder` | `text` | not null (under `plugins/installed/`; another one for each version) |
| `manifest` | `jsonb` | not null (`PluginManifest` of the installed version) |
| `icon` | `text` | Nullable (SHA-256; the file is in `plugins/icons/`) |
| `account` | `jsonb` | Nullable (`{ id, name }`; empty until signed in) |
| `secrets_ciphertext`, `secrets_nonce` | `bytea` | Both or neither (AES-256-GCM with `master.key`, bound to `id`) |
| `settings` | `jsonb` | not null |
| `login_expired`, `enabled` | `boolean` | not null |
| `cursor` | `text` | Nullable (where the plugin goes on receiving) |
| `version` | `int` | not null (counts edits, not what the plugin reports) |
| `created_at`, `updated_at` | `timestamptz` | not null |

- Index: `(library_id) where library_id is not null`.

#### `plugin_accounts`
An installation keeps its original account in `plugins`. Additional runtime rows have an independent `id`, cascading `plugin_id`, account identity, encrypted secret pair, settings, enabled and expiry flags, cursor, version and timestamps. The installation lock serializes sign-in across slots. A unique index protects additional provider IDs and another allows only one unfinished extra sign-in.

#### `plugin_events`: events received
Nullable `account_id` and `account_name` preserve provider identity. The account/type index supports filtered pagination. Additional account event IDs are qualified internally. Nullable `provider_event_id` preserves the exact external ID for those rows. Other rows use `event_id` verbatim. Inbox rows retain `plugin_account` independently of the active login.

- Required text columns are `id` (UUIDv7 primary key in receipt order, allocated under the installation lock), `plugin_id` (cascading FK to `plugins`), `event_id` (the service id), `type` and `title`. Also required are `happened_at` and `received_at` (timestamptz) and `test` (boolean).
- Optional fields are `key`, `summary` and `body` (text), `source`, `link`, `actor` and `blocks` (JSONB), and `inbox_entry` (text FK to `inbox_entries`, set null on deletion and indexed with occurrence time and id).
- Unique `(plugin_id, event_id)`. Indexes on `(plugin_id, id desc)`, `(plugin_id, type, id desc)` and `received_at`. `cleanup_plugin_events` expires events after 30 days. `check_plugin_libraries` checks for new versions daily.

Card actions split a group at a receipt id. The older part takes a new entry id and the same `event_group`. The unseen tail keeps its id and notification. An arrival combines outstanding parts before updating the count.

**`plugin_event_messages`** stores `input_id text` (primary key), a unique pair of `scope` and `request_id`, optional `run_id`, `session_id` and `topic_id`, a SHA-256 digest of the full input, the caption, display cards in JSON and `created_at`. The session index supports history lookups. The topic id survives dissolution so a former lead cannot become a default session. An App hand-off also saves `request_hash`, the random event boundary `marker`, the resolved `target_session` if any, and `resume`. This reconstructs the exact input without retaining a second copy of the event body. A committed `session_id` is the durable reply. Receipts survive plugin removal and event expiry. **`plugin_event_links`** joins events to these inputs with cascading foreign keys, an input index, and a nullable `prior_input`, and a partial unique index on `(event_id, coalesce(prior_input, ''))` for manual links. Each event can have one initial manual delivery and one successor per observed input. A failed successor releases its own slot and leaves the previous receipt intact. Only an App hand-off sets `manual`. A CLI forward and an automated run have independent links. Lock the events in id order before allocating a receipt. Device I/O starts only after commit.

**`plugin_inbox_types`** stores the enabled pairs of installation id (cascading FK) and event type as the primary key. `sources jsonb` is null for all sources. Nullable `account_id` preserves an explicit first-account selection with or without a folder filter. Its folder IDs stay literal, with the provider in each source. Additional accounts use qualified source IDs so 0.1.28 cannot mistake them for first-account sources. Event entries carry indexed `event_group` and `event_notice` identifiers plus `event_details jsonb` for a compact summary.

**`plugin_approvals`** has a text primary key `id` shared with the inbox, a frozen `snapshot jsonb` (installation, tool, account, arguments, caller, card and optional file metadata including SHA-256 digests and opaque references), `state text` constrained to pending or running, and `expires_at timestamptz` indexed on pending rows. All are required. The snapshot survives plugin removal until the hub records a result. Recovery decodes each row separately so a malformed snapshot cannot block the others.

## 4. Lock order
When one transaction locks several tables, **follow the order below**, and within a table by primary key ascending (written in `hub/db/lock-order.ts`, referenced by repository code, with tests checking the order of every multi-table transaction):

```
domain_settings → devices → nodes → clients → credentials → one_time_tokens
→ providers → provider_models → session_topics → topic_homes → sessions → session_switches → tasks → task_runs → files → domain_profiles → uploads → file_uses
→ plugin_libraries → plugins → plugin_events → plugin_approvals
→ updates → update_targets → backups → push_registrations → notifications → notification_deliveries → notification_receipts
→ device_agents → device_workspaces → turn_reports → delegations → requests → jobs → audit_log
```

Pairing and node joining lock the code row first, then register devices and credentials in the order above, and finally mark the locked code as used.

ABP hosted tables are written only in `abp-store/`'s own transactions, never in the same transaction as the tables above.

| Action | Which locks / writes (in order) |
|---|---|
| Pairing | `one_time_tokens` (read by code with `for update`) → `devices` (find by `client_id` or hardware id, or create; clear `removed_at` on revival; add a suffix on duplicate names) → `clients` (reuse, revive or create) → `credentials` (create) → `one_time_tokens` (mark used; roll everything back if 0 rows) → `audit_log` |
| Node joining | `one_time_tokens` (read by code with `for update`) → `devices` (find by hardware id or create; add a suffix on duplicate names) → `nodes` (create, or revive the original row) → `credentials` → `one_time_tokens` (mark used) → `audit_log` |
| Remove node | `devices` (`for update`) → `nodes` (set `removed_at`) → `clients` (read: any unrevoked on this machine) → `credentials` (revoke node credentials) → `sessions` (write `archived_at` for unarchived ones); device wrap-up. After the transaction, wrap up in the ABP hosted tables the way agent exit is handled (unanswered cards cancelled, inputs in flight recorded as unknown, sessions marked ended, summaries marked archived, see [sessions.md](sessions.md#close-archive-and-resume)) |
| Revoke client / log out of domain | `devices` (`for update`) → `nodes` (read) → `clients` (mark revoked) → `credentials` (revoke) → `push_registrations` (delete) → `audit_log`; device wrap-up |
| Session creation, second step | `sessions` (insert) → `uploads` (clear the expiry of used uploads) → `file_uses` → `requests` (change to `done`) → `audit_log` |
| Message triggering a service switch | `sessions` (clear the pending value, update the choice on success) → `session_switches` (insert the receipt). Process exit and resume wait outside the transaction |
| Session end archiving | `sessions` (write `archived_at`) → `notifications` (withdraw) → `audit_log` |
| Task due | `domain_settings` (read) → `tasks` (`for update`, check that the job's time is still `next_at`) → `task_runs` (insert `running`, `queued` or `skipped`) → `tasks` (next time) → `jobs` (delete this one, insert the next) |
| Task run starts or ends | `tasks` (`for update`) → `task_runs`. The launch itself happens outside the transaction |
| Plugin decision | `plugin_approvals` → `inbox_entries` |
| Plugin event | `plugins` for update → `plugin_events` (deduplicate) → `inbox_entries` in id order → cursor on the locked plugin |
| Remove a node being updated | After device and session wrap-up, the removal transaction locks `updates`, then marks the corresponding `update_targets` failed; when the whole round ends it deletes the corresponding `jobs` |
| All-updates start | `updates` (insert) → `update_targets` (insert) → `jobs` (`update_round`) → `audit_log` |
| After restore | `devices` (`for update`) → `nodes` (read) → `clients` → `credentials` → `tasks` → `jobs` (delete task due times) → `audit_log`; device wrap-up |

- **Device wrap-up**: every transaction that removes a node or revokes a client (removing a node, revoking a client / logging out of the domain, after a restore) checks, in the same transaction, for each affected device: no node in use, no client in use, and not the hub → write `devices.removed_at` (lock order as above, with `devices` before `nodes` and `clients`). Written in one place, `hub/db/repos/devices.ts`, called by several transactions. Re-pairing with a `client_id` revives per the rules in the `devices` section.
- No network requests inside transactions: what needs a node (creating a worktree, starting a session) happens between two short transactions.
- A deadlock or lock timeout returns `db_busy` (`retryable`), and only operations carrying a request number are retried once by the entry point.
- The database structure is verified with a Postgres advisory lock (key `SCHEMA_ADVISORY_LOCK_KEY`).

## 5. Migration files
| File | Content |
|---|---|
| `0001_abp_store.sql` | All of §2 |
| `0002_core.sql` | `domain_settings`, `domain_profiles`, `devices`, `nodes`, `clients`, `credentials`, `one_time_tokens`, `providers`, `provider_models`, `sessions`, `session_switches`, `requests`, `audit_log`, `files`, `uploads`, `file_uses`, `device_agents`, `device_workspaces`, `backups`, `jobs`, enabling `pg_trgm` |
| `0003_updates.sql` | `updates`, `update_targets`. On hub restart, confirm the first step by target version; on node reconnect, continue the round by the reported version and the persisted target. |
| `0004_push.sql` | `push_registrations`, `notifications`, `notification_deliveries`, `notification_receipts` |
| `0005_automations_plugins.sql` | `tasks`, `task_runs` and the changes in §3.4; `plugin_libraries`, `plugins` and `plugin_events` (§3.10) |
| `0006_task_options.sql` | The options of a task added after its first release (§3.4) |
| `0007_topics.sql` | `session_topics`, and `topic_id` and `replaced_by` of `sessions` ([topics.md](topics.md#5-table)) |
| `0008_inbox.sql` | `inbox_entries`, `inbox_epoch`, `inbox_seq` and `inbox_since` of `sessions` ([inbox.md](inbox.md#5-table)), `report` of `tasks` (§3.4) |
| `0009_topic_homes.sql` | [Topic homes and projects](topics.md) with retained names and one active copy per topic, `sessions.report_default`, `delegations` keyed by session and input with immutable return paths, optional wake epoch and a renewable wait, and `turn_reports` keyed by session, turn, recipient and phase (question occurrence or final), with receipt or stable input ID, destination, body and send status. A `turn_report` job per delegated input retries pending mail in `seq_id` order across restarts. |
| `0010_plugins.sql` | `plugin_approvals`, a plugin's requests and events in `notifications` and `inbox_entries` with its id and display name, event blocks, delivery receipts and inbox routing (§3.10), and events as triggers of tasks |
| `0011_plugin_accounts.sql` | Additional plugin accounts, event ownership and inbox identity (§3.10) |

- Change tables in a new migration; shipped files are append-only, see [database.md §4](database.md#4-migrations-on-upgrade). `schema_migrations` is maintained by the migration program, with `version integer` as the positive integer primary key, and required `checksum text` and `applied_at timestamptz`.
