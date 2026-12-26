# Storage, sync and offline recovery

Cove uses a **hub hosted storage** model: all persistent data in the domain is stored uniformly in the hub's PostgreSQL and data directory; nodes have no database, keeping only agents' raw record files and a lightweight local outbox. The data placement table is in [overview.md](overview.md#where-data-lives).

When a session is created successfully, the audit row targets the new session id and records the caller identity and request number. `cove audit` paginates from newest to oldest by audit row id, with `--session` filtering the target session and `--target` filtering targets such as devices, clients or tasks. When both are specified, their intersection is used. `_cove/session/ops` paginates, by target session and cursor, operations successfully performed by other agents.

## Hub hosted storage and the node outbox

The ABP engine and adapters on the node translate raw agent output into the unified model, and writes complete through "local outbox → sequential upload to the hub" (ABP's hosted storage capability `bridge.hosted_store@1`: the node keeps only the outbox `ShippedStore`, and the hub's aggregator holds the store):

1. **Write means land on disk**: every write the node engine produces (raw records, events, terminal output, read offsets, timeline, session list) is first appended to the local outbox `~/.cove/node/outbox/`, and once written it counts as persisted, without blocking the engine waiting for the network.
2. **Sequential upload, deleted on confirmation**: the node sends the outbox to the hub in order over the WebSocket to the hub; the hub writes to PostgreSQL then confirms, and the node deletes the corresponding entries on receiving the confirmation. While normally online the outbox is nearly empty; when disconnected it accumulates locally and is uploaded in order on reconnect; resending entries the hub already has is treated as confirmation and idempotently not duplicated. The hub locks the session and commits each outbox batch in one transaction. During replay it groups interleaved events and projection rows into bounded multi-row writes, flushing before an epoch change. See [hosted table write ordering](tables.md).
3. **No message loss on disconnect**: hook events and terminal output also go through the outbox, and are not lost while disconnected.
   - **Report explicitly when the disk is full, never silently drop**: when the outbox cannot be written (disk full, no permission), the node reports a fixed error and reports it to the hub, and the app marks this device red with the reason stated; writes are never quietly dropped, nor pretended to be persisted. After space is freed, writing and uploading continue from the breakpoint.
4. **Reconciliation on restart and local file versioning**: on restart the node knows each session's processed offset from the local outbox without depending on the hub being online, and continues incremental reads of record files; the outbox (`~/.cove/node/outbox/`) and other local state files carry version numbers and are upgraded in place when the node upgrades. On every reconnect to the hub it reports all sessions it holds in full for reconciliation (not only on state changes). For a Cove launch, the first live summary can recover a missing session row and complete its matching create request in the transaction that stores the summary. The hub checks the authenticated host and the stamped caller and request number. A starting or failed process cannot confirm a launch. Adopted sessions are registered by the hub in the same transaction that saves the summary carrying `_cove.origin = "adopted"`, under the reporting node's device; retransmission reuses the same row.
5. **Aggregator hosted read path**: `@agent-bridge/aggregator` on the hub aggregates the session lists of all nodes; lists, subscriptions, history and single content are answered by hub storage. When expanding a tool output truncated by the Bridge, the hub re-decodes that entry's raw record with the same adapter as the node. Paging and renaming still work while the node is offline. Background items and attributed pending requests are queried by the current epoch through the [hosted table's partial indexes](tables.md). The indexes only parse characters PostgreSQL can represent, and the original text is kept as the JSON text written by ABP, taking the original directly when reading output and events. Sending input and terminal operations require an online node. The hub pushes to clients only after committing events. When a client subscribes before a new session's first batch of logs arrives, the snapshot cursor is `{ epoch: 1, seq: 0 }`. After the hub commits the first batch of events, it pushes from sequence 1 to the original subscription. If the node is offline at that time and the first summary has not landed, the hub first saves the user-changed title, applies it when the summary arrives, and syncs it to the node after reconnecting.

> Two alternatives were given up: "remote sync writing straight to the `Store`" (a hub disconnect would stall the node and lose hooks/terminal output) and "each node with its own database + the hub keeping a copy" (double storage, and the copy lacking raw records and terminal output).

## Node-local files

The node has no database; everything lives in `~/.cove/node/` (directory 0700, files 0600; on Windows the modes are not applied). JSON files all carry `"format": 1`, and writes go to a temporary file first then rename. Local IPC uses `cli.sock` on Unix and a named pipe named from the node directory on Windows; the hook discovery link `.cove/hook.sock` is replaced there by `.cove/hook.json`. On Windows registered repository paths and worktree checkouts compare case-insensitively with either separator.

| File | Content | Written by | Milestone |
|---|---|---|---|
| `identity.json` | `{ format, device_id, host_id, credential, hub: { id, addrs[], fingerprint } }` | On join, credential rotation, `addrs_changed` | M1 |
| `run.json` | `{ format, pid, started_at, stopped_at? }`, only the most recent, `stopped_at` omitted while running, written only after a clean stop | node startup and exit | M1 |
| `outbox/` | The ABP `ShippedStore` outbox (format owned by ABP; deleted on hub confirmation) | Bridge | M1 |
| `repos.json` | `{ format, repos: [{ id, path, added_at, source: "discovered" \| "added" }] }`: array order is the device's project order. Newly registered directories are appended to the end, and re-registration keeps the original position. `repo/move` atomically writes the new order; `repo/remove` removes only the corresponding registration, leaving the directory and Git content unchanged. Registering the same path again generates a new id. The node reports the full list in array order, and worktrees are read live by `git worktree list` | `repo/add` manual import; automatic registration by path (`source: "discovered"`) on first session creation, adoption, or resuming an archived session of a removed project | M1 |
| `terminals.json` | `{ format, last_display?, terminals: [{ session, terminal, pid?, foreground_pid?, shell_session?, agent?, run?, workspace_id?, cwd?, subdir?, native_id?, setup?, display? }] }`: terminals managed by the node. [Display facts](terminals.md#5-who-answers-terminal-queries) brought by the terminal surface are recorded in `display` per physical terminal, and the node's most recently received one in `last_display`. Self-started ones are reattached by `cove.session` label, and archive is still checked by label when records are missing. `sessions.archived_at` on the hub is authoritative, as ABP summaries may not be synced yet. Adopted ones are reattached by terminal address, root process and the foreground agent's `foreground_pid`. When sharing a terminal with a Cove ordinary shell, the agent gets its own record with `shell_session` pointing at the shell session. Deleted when the session ends | Terminal layer | M1 |
| `requests.json` | `{ format, requests: [{ request_id, op, state: "done" \| "failed", result?, at }] }`: numbered write operations dispatched by the hub, kept for 24 hours, answering the hub's "unknown result" checks | Each dispatch with a request number | M1 |
| `staged/<session>/` | Attachment staging, deleted after writing into the agent | When sending messages | M1 |
| `launch/<session>.json` | Temporary settings for Claude Code on a third-party service (0600), deleted when the session ends, leftovers cleaned on node startup | Launcher | M2b |
| `launch/<session>.env.json` | 0600 launch wrapper file containing variable names to clear and Codex's credential for this launch, read by `cove exec` | Launcher | M6 |
| `launch/<session>.models.json` | 0600 Codex native model catalog containing the current provider's public model capabilities | Launcher | M6 |
| `../bin/cove`, `../bin/cove.prev` | Current and previous binaries on macOS and Linux | Self-upgrade | M7 |
| `../bin/cove.exe`, `../bin/cove.new.exe`, `../bin/cove-<old version>.exe` | Installed, staged and previous Windows binaries. A repeated version may have a numeric suffix such as `_1` before `.exe`. Startup clears stale staging files. The node tries to remove unused versions at startup, on update reconciliation and at session exit, preserving the pending rollback image. | Installer and self-upgrade | M7 |
| `update-pending.json` | Target, previous version, paths, start time and optional round. Windows records the stable path and the versioned rollback path. Reconnect reports completion or rollback. | Self-upgrade | M7 |

- On `SIGTERM`, `SIGINT` or `SIGHUP`, the node records one `node_signal` line with `signal`, `pid` and the parent process id at the time `ppid`, then wraps up normally. At startup, if the previous run has no clean-exit record, it records `node_previous_unclean_exit` with `previous_pid` and `previous_started_at`. `at` is the discovery time; the actual exit time and signal source are unknown. It is not reported on the first run, and read/write failures only record `node_run_record_failed`.
- The terminal manager records only the wrapper command and the launch environment without credentials. When a session ends, this launch's settings, wrapper files and model catalog are cleaned up. The list of confidential directories is defined per platform in node code.
- On the hub's device, the node's `~/.cove/node/` and the hub's data directory are separate (with a Docker deployment the hub is in the container and the node on the host machine).

## PostgreSQL and file storage

The hub depends on only one database connection string, `database_url`, and is not bound to where Postgres is installed.

- **ABP hosted tables**: each node's raw records, events, terminal output, read offsets, timeline and session list (must pass `@agent-bridge/conformance`'s store suite). All are uploaded by nodes, with one exception: a removed node never uploads again, and the hub itself writes the wrap-up of its sessions the way agent exit is handled (unanswered cards cancelled, inputs in flight recorded as unknown, startup-blocked hints cleared, sessions marked ended, summaries marked archived, see [sessions.md](sessions.md#close-archive-and-resume)); removed nodes still hang behind the aggregator, and their sessions are still listed and readable. Write ordering within a session is in [Hub tables](tables.md).
- **Cove business tables**: devices in the domain (roles, hardware identity, resource usage, last online), node and client credential hashes, pairing codes, APNs tokens and notification preferences, session creation relations (`created_by`), letters and state between agents, the full operation audit (actor, time, target session, action), scheduled tasks and run records (see [schedules.md](schedules.md)), third-party services and encrypted keys, agent login state on each device (see [models.md](models.md)), domain settings (see [deployment.md](deployment.md#hub-configuration)), to-dos (see [below](#hub-to-do-table)). Each table's columns are in [tables.md](tables.md), and the rules for creating tables, transactions and zero-downtime migrations are in [database.md](database.md).
- **File directory**: attachment binaries are stored under `files/` in the hub data directory and kept with the session; files not referenced by a session or used as the domain's logo (or by an avatar retained from earlier releases, [tables.md](tables.md#domain_profiles-retained-unused)) 7 days after upload are deleted automatically.
  - **Limits**: ordinary files use the domain setting (default 500 MB), and images follow the agent-reported limit; a message has at most 10. Photos on the phone are first converted to JPEG with the long edge reduced to 2048 before upload.
  - **Transfer**: clients upload via HTTP `POST /files/uploads`, and clients download via `GET /files/<ref>` while nodes use `GET /node/files/<ref>` (see [api.md](api.md#5-http-entry-points)). Both sides write to disk as they receive, never reading it all into memory, and can resume from the breakpoint after a disconnect.
  - **Stored by content**: files are named by content hash, never changed after being stored, and identical files are stored once. In-progress uploads go in `files/.uploads/<upload-id>`; after completion the `files` row is written first, then the file is moved into its content position; on hub startup, files with a written row but not yet placed are placed, and ones without an upload row are discarded.
  - **Type**: judged by the first few bytes; PNG, JPEG, GIF, WebP, HEIC/HEIF and AVIF count as images, and PDF is recognized as `application/pdf`; when a client says image but the bytes do not match, it is treated as an ordinary file (`application/octet-stream`), and others keep the client's type.
  - **Cleanup** (`cleanup_uploads`, 500 rows per batch): expired uploads are deleted, along with unfinished ones and their partial files; when there is no upload, no session uses it, and nobody has uploaded the same content again within 7 days, the row is deleted then the file. When deleting a file it is first moved aside, then the row checked again, and if someone happened to finish uploading the same content meanwhile it is put back.

- **Plugins**: `plugins/` in the hub data directory holds the installed packages, icons and the libraries' archives ([plugins.md](plugins.md)); accounts, settings and events are in the database.

## Behavior bounds when the hub is offline

Cove does not implement client fallback direct connections during hub failure; system availability rests on the hub running continuously (deployment methods in [deployment.md](deployment.md)):

- Agent processes running on nodes are unaffected and keep executing; new permission requests cannot reach the hub, so the node's hook entry point immediately returns "no decision" and falls back to the agent's native terminal question (visible and operable on the app's terminal surface once the hub recovers).
- The app shows this domain offline and can still read the locally cached session list and conversations (state dots hollow), without affecting other domains.
- The node keeps writing translation results, hook messages and terminal output to the local outbox, and uploads them in order once the hub's connection is restored (or after a [smooth migration](deployment.md#deploying-and-moving-the-hub)), losing no events.

## Hub to-do table

Everything on the hub that is "to be done later" or "to be retried after failure" goes uniformly into one to-do table (`jobs`), handled by one background program in the hub. This is an internal hub table, unrelated to the user's to-dos of the future.

- **What goes in**:
  - push: sending APNs, withdrawal, and notifications postponed to the phone based on presence (see [push.md](push.md#by-presence-which-client-it-goes-to));
  - scheduled tasks' next due time (see [schedules.md](schedules.md#2-scheduling));
  - the daily automatic backup; cleaning up expired attachments, pairing codes and run records beyond the retention count; batched backfill after migrations (see [database.md](database.md#4-migrations-on-upgrade)).
- **Each row records**: kind (a fixed name), dedupe key, parameters (`jsonb`), when to do it, deadline, number of attempts, last error name, state. Kind plus dedupe key is unique, so writing the same thing twice still counts as one.
- **What the background program does**:
  - sets only one timer for the earliest row; writing a new item wakes it early.
  - due rows are fetched in small batches, one short transaction per batch; deleted when done.
  - each kind's handling is written as a pure function with the clock injected from outside. On failure it retries with backoff per the rules that kind declares; beyond the attempt count or past the deadline it is recorded as failed, leaving the error name for command-line diagnostics, and deleted after a while.
  - after a hub restart it continues the unfinished rows. The same thing may be done twice, so every kind must be repeatable: push deduplicates by notification id.
- Phone sending and withdrawal each queue by "notification logical key, client", and escalation queues by logical key. The consumer cursor and receiver allocation advance in the same transaction, and network sends happen after commit. Failed sends back off starting from one minute, with at most eight attempts. Disabling push cancels its to-dos.
- After the backup module is disabled, the background program skips the daily backup row. The pre-migration backup at startup still runs.
- **Why only one table**: if push, scheduling and cleanup each wrote their own queueing, timers and retries, a hub restart could easily miss one. In one place, resumption, retries and timeouts are written once, and "what the hub still owes" is visible in one place.

## Automatic backup and failure recovery

**Only the hub needs backup**, and the hub does it itself.

- **What it does**:
  - exports Postgres with `pg_dump` (custom format). The hub image bundles `pg_dump` and `pg_restore` of the same major version as the server (18); with a direct install without Docker, `cove doctor` checks the version;
  - packs the non-secret parts of the hub data directory: `config.json` (with the password removed from `database_url`), the hub id and certificate, `files/`, and `installed/` and `icons/` of `plugins/`; a library's archive is downloaded again when needed. Attachments are content-addressed files, and their references are backed up with the database. Only settled files are backed up, skipping dot-prefixed temporary directories such as `.uploads` and `.retiring`. Attachments are content-addressed and never change. Manual and daily backups hard-link to the same file in the last successful backup where possible, copying only new attachments or ones across filesystems.
  - keys and the certificate are packed separately into a "key bundle" encrypted with the recovery key: the hub certificate private key, the APNs push key, the database password, the master key `master.key`. The recovery key itself is not included in the backup (see [the next section](#recovery-keys));
  - the three together make one backup. The database export and attachments are not encrypted in the first version: backups live by default on the hub's local disk, together with the data directory. Encrypting the whole backup when it goes to a NAS or cloud drive comes later (see [roadmap](../roadmap.md#later)).
  - a backup is a subdirectory under the backup directory (start time plus backup id) containing `db.dump`, `data/` (non-secret files and attachments), `keys.bundle` (the key bundle) and `manifest.json`. `manifest.json` records the hub id, hub version, schema fingerprint, start time and attachment list, and is atomically renamed from a temporary file at the end. A backup without it is incomplete. A database password written in `database_url` also goes into the key bundle.
  - when an existing database has a pending [migration](database.md#4-migrations-on-upgrade), it is first backed up to `backups/` in the data directory, without a `backups` row and not cleaned up per the retention policy. The migration backup hard-links settled attachments in `files/` directly, copying only across filesystems. On the next startup, the hub only cleans, in this directory, subdirectories matching the backup naming rules and lacking `manifest.json`, skipping symlinks. The manifest's schema fingerprint is computed from the migration numbers and checksums in the database ledger, including records kept on rollback, and the original fingerprint in the database is kept through a baseline transition. Before a domain is created there is no recovery key, so the manifest is marked `before_setup` and only the database export and non-key files are kept.
- **When**:
  - after "daily automatic backup" is turned on, it runs once at 3 a.m. every day (the hub device's local time), on by default. It is done by `backup_daily` in the to-do table, which schedules the next one when done; when off it still schedules, just without backing up when due.
  - only one runs at a time. Requesting another while one is running returns `backup_in_progress`.
  - both the app and the command line can "Back up now", the `backup/run` operation.
  - the hub reads and writes as usual during backup: `pg_dump` reads a consistent snapshot without locking tables.
- **How long kept**:
  - 7 daily and 4 weekly backups are kept, changeable in domain settings: the latest of each of the last 7 days that have backups, and the latest of each of the last 4 weeks (Monday to Sunday), and the two groups may overlap. For failures, only the latest is kept (when it is also the most recent), giving the reason for "last backup".
  - the location defaults to `backups/` under the hub data directory and can be changed to another directory or mounted disk.
  - the storage destination is written as an interface, so adding other destinations later (such as object storage) only adds an implementation.
- **Results**:
  - the last backup's time, size, and success or failure reason are written to the database. In the app, tapping the hub in the devices module shows "Last backup" on the "Backup and recovery key" page.
  - failure reasons use fixed names (`Domain.backup.last.error`): `dir_unwritable` (cannot write the backup directory), `disk_full` (disk full), `pg_dump_missing` (`pg_dump` not found), `pg_dump_failed` (database export failed), `interrupted` (the hub stopped part-way; recorded at the next startup), `backup_failed` (other). The partial data of a failed backup is deleted on the spot.
  - on failure, mark it only in these places: the hub's card reads "Backup failed", this domain shows a red dot with the reason on "Last backup"; it is also written to the logs and visible to command-line diagnostics.
- **Recovery**: three cases, each with a different guarantee.
  - **Ordinary restart, brief hub outage**: no backup needed. Unconfirmed node writes are still in the outbox and are uploaded in order after reconnecting, losing nothing.
  - **Whole migration** (the same data moved to another device): stop the hub first, continue using the database's built-in export/import, then move the data directory (see [deployment.md](deployment.md#deploying-and-moving-the-hub)). The master key and recovery key travel with the data directory, so no input is needed. Nothing is lost.
  - **Rolling back to an old backup** (the database is corrupt, accidentally deleted, or the hub's device died and only the backup remains): stop the hub and run `cove hub restore <backup>` (not built yet; see the [roadmap](../roadmap.md#next)). It checks the hub version this backup corresponds to, then imports the database, restores the data directory and unlocks the key bundle.
    - if the data directory still exists, the recovery key in it is used to unlock, with no input; with only the backup, the recovery key or passphrase must be entered (if lost, see [the next section](#recovery-keys)).
    - the hub identity comes back, the public key fingerprint is unchanged, and clients and nodes need no re-pairing.
    - **Data after the backup is lost**: writes the hub confirmed have been deleted from the nodes' outboxes and cannot be recovered. The agents' own raw records are still on the nodes, and the conversation can be read again, but terminal output, receipts and Cove's own records (letters, operation audit, task runs) return to the moment of the backup.
    - after recovery, if the hub finds a node's progress newer than its own, it handles it as "reconcile again from the backup moment", not treating the missing stretch as success.
    - each backup records the recovery point and the attachment list it references; during backup, the attachments in the list are not cleaned up.
- **Node disk damage is recoverable**: because raw records and terminal output are all hosted on the hub as is, even if the agent record files on the node are cleared or the whole device fails, the raw records can be written back to their original paths, or to another node with the same repository, to continue recovering the session (details in [sessions.md](sessions.md#close-archive-and-resume)).

## Recovery keys

- **Two keys, one job each**:
  - **Master key** (`master.key`): randomly generated on first startup, protecting the third-party keys stored on the hub and the fingerprints of registration requests (see [models.md](models.md#4-key-storage)).
  - **Recovery key**: used only to encrypt and unlock the key bundle in backups.
  - both live in the hub data directory, permission 600. Hub restarts and whole-directory moves need no input; only recovery with the data directory gone and just the backup left requires a person to enter it.
- **Choose one when creating the hub**, at `cove hub setup`; re-running does not change it:
  - **Randomly generated**: the hub generates a recovery key string, shown only this once by `cove hub setup`, to be copied down or stored in a password manager. A later export, only on the hub device with `cove hub key export`, is not built yet; the app has no export button.
  - **Self-chosen passphrase**: at least 16 characters. The hub derives the recovery key from the passphrase with a slow KDF (scrypt, built into the runtime, no dependency); only the derived key is stored in the data directory, not the passphrase, so it cannot be exported and relies on the person remembering it.
  - the key bundle is encrypted with AES-256-GCM. The header is unencrypted and states which method is used; for a self-chosen passphrase it also records the KDF parameters and salt, so old bundles remain decryptable after raising the parameters later.
- **What happens if the recovery key is lost**:
  - if the data directory still exists, there is no effect: the hub runs as usual and backups continue. A randomly generated one can still be exported from the hub again.
  - with only the backup, run `cove hub restore <backup> --without-keys` to recover as usual, with only the key bundle undecryptable:
    - all third-party services survive, but keys cannot be decrypted and must be re-entered one by one;
    - the hub generates a new certificate private key, the public key fingerprint changes, and clients and nodes must re-pair;
    - the APNs push key must be uploaded again;
    - the database password is regenerated (with a non-Docker direct install, write it into `database_url` again).
  - all other data is unaffected: sessions and conversation records, attachments, devices, scheduled tasks, domain settings.
- **Why only these are encrypted**:
  - if leaked they can be used directly: third-party keys cost money, the certificate private key can impersonate the hub, and the push key can send pushes to the app.
  - session data is not encrypted in the first version: backups by default live on the same disk as the data directory, and whoever can read that disk could already read the data directory. Whole-backup encryption is added when backups go to a NAS or cloud drive.
- **Exporting the recovery key**: only on the hub's device with the command line `cove hub key export`, never over the network, and there is no such entry in the app.
