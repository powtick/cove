# Topics

A **topic** (「话题」) is a main session together with every session it sent out, directly or not, under a name the user gave it. Topics are the built-in hub module `topics`: switched off in the hub configuration, `topic/*` returns `module_disabled` and clients do not show the page ([extensions.md](extensions.md#1-built-in-hub-modules)).

The hub keeps membership and an ordered list of projects. Each topic also has its own directory on the main session's device. Agents remain peers ([agent-comms.md](agent-comms.md)).

In code a topic is a `SessionTopic`, because `Topic` is what a client subscribes to with `_cove/watch`.

## 1. What is in a topic

- **One main session.** The user talks to it. It can be closed while the topic goes on, and it can be replaced (§2).
- **What a session of the topic sends out joins by itself**: `cove create` in a session records its creator, and the new row takes the creator's topic in the transaction that inserts it, whichever way the hub hears of the session first ([tables.md](tables.md), `requests`). A fork joins the topic its parent is in when it is recorded.
- Sessions the user opens and sessions of automations join none.
- A session is in one topic at most, and is not moved by itself: there is no operation for it.
- **A topic made of an existing session** (`topic/create`) takes along all it ever sent out, closed ones too, and those it took over from. The search follows `created_by` and `replaced_by`; what is in another topic already stays there, with what it sent out. Forks made before the topic are not found this way.
- **Dissolving** a topic takes only the topic away. Its sessions stay, or the hub closes them all when asked to.

Only the App makes, renames, replaces and dissolves topics. People at a terminal and agents, including delegated sessions, can read topics and edit their repository lists.

## 2. Another main session

`topic/replace` opens a new session the way `session/create` does. What the topic becomes travels in the launch's stamp (`ext._cove.topic`), so a reply that never comes loses nothing. The transaction locks the topic before its home and session rows. When recording a replacement:

1. the topic's main session changes, if it still is the one the user meant to replace;
2. the former one gets `replaced_by`, and so does everyone it had taken over from: the column always names the latest;
3. a `topic_close` job is written, which closes the former one.

The first message of the new session is the user's, and the App only suggests one.

- **The launch fails**: nothing changed.
- **Two devices at once**: with an old main session in `replaces` nothing is opened, `conflict` with the topic as it is. If both had started already, the one recorded first wins; the other gets the same `conflict`, and its session stays in the topic as an ordinary one.
- **Letters to the former one**: a write by an agent or from the command line answers `session_replaced { session }`, open or closed, and the CLI's hint says where to send it. It is not `archived`, whose advice is to resume. The user's own messages from the App are treated as in any session: they can still write to it, or resume it.

## 3. Closing in the background

The former main session, and all sessions of a topic dissolved with them, are closed by one `topic_close` job each ([storage.md](storage.md#hub-to-do-table)): the main one first, then by age. A client that leaves or a hub that restarts in between changes nothing. A session on a device out of reach is asked again every minute until it is closed; one whose process is gone is archived like any orphan.

## 4. Operations, topic and error

The columns are those of [api.md §3](api.md#3-operations), [§4.2](api.md#42-_covewatch-the-remaining-topics) and [§7](api.md#7-error-names-and-cli-exit-codes).

### 4.1 Operations (`_cove/topic/*`, M8)

| Operation | Parameters → return | Errors | Who | Page | Screen |
|---|---|---|---|---|---|
| `topic/list` | `{ query?, recent?, agents_only?, after?, limit? }` → `{ items: SessionTopic[], next?, cursor }`. Oldest first by default. The picker matches names and main repositories, excludes terminal leads and pages by latest member activity then id, newest first | — | C·CLI | Paginated | Topics (list); `cove topic ls` |
| `topic/get` | `{ topic }` → `{ topic, sessions: TopicMember[] }`: the main one first, each followed by what it sent out, closed ones included. The CLI accepts a name and infers the current session’s topic when omitted. A name shared by several topics gives `conflict` | — | C·CLI | — | `cove topic get` |
| `topic/start` | `session/create`'s with optional `place` and `{ topic_name, repos?: TopicRepoInput[] }` → its result and `{ topic }` | as `session/create`: `name_taken`, `agent_unavailable`, `service_not_for_agent`, `file_exists`, `branch_exists`, `branch_checked_out`, `not_found`, `not_a_repo`, `conflict`, `git_failed`, `worktree_created_session_failed`, `launch_failed`, `host_unreachable`, `topic_home_failed`, `capability_missing` | C | — | Topics (new topic, new session) |
| `topic/create` | `{ session, name, repos?: TopicRepoInput[] }` → `{ topic }`. `conflict { current }` when the session is in a topic | — | C | — | Topics (new topic, a session that is there); session menu |
| `topic/replace` | `session/create`'s with optional `place` and `{ topic, replaces }` → its result and `{ topic }`. `conflict { current }` when `replaces` is not the main session any more | as `topic/start`: `name_taken`, `agent_unavailable`, `service_not_for_agent`, `file_exists`, `branch_exists`, `branch_checked_out`, `not_found`, `not_a_repo`, `conflict`, `git_failed`, `worktree_created_session_failed`, `launch_failed`, `host_unreachable`, `topic_home_failed`, `capability_missing` | C | — | Topics (replace the main session) |
| `topic/repos` | `{ topic, version, repos: TopicRepoInput[] }` → `{ topic }`. Replaces the whole list, `conflict { current: SessionTopic }` on a stale version | — | C·CLI | — | Topics (repositories) |
| `topic/rename` | `{ topic, name, version }` → `{ topic }`. `conflict { current }` | — | C | — | Topics |
| `topic/dissolve` | `{ topic, close_sessions: boolean }` → `{}` | — | C | — | Topics |

- All sessions of a topic, as the lists show them: `session/list { topic, include_archived: true }`. `CoveSession.topic` says which one a session is in, `replaced_by` which session took over from it. After a topic is dissolved, only its open sessions are pushed again: a closed one still naming a topic that is not in `topic/list` is in none.
- `topic/start` and `topic/replace` are `session/create` with more to it, with the same launch progress, retries by `request_id` and settling after a lost reply. They are operations of their own so that `session/create`, which agents may call, has no parameter that makes a topic.

```ts
SessionTopic = { id, name, main_session, home?: TopicHome, repos?: TopicRepo[], open: int, waiting: int, closed: int, version: int, created_at, updated_at }
               // open counts the main session too; waiting are those of them that wait for the user. name: 80 characters at most, need not be unique
TopicRepoInput = { device, workspace, note?: string } // ids, note up to 1024 characters, at most 200 entries
TopicRepo = TopicRepoInput & { device_name, name, path, removed: boolean }
TopicHome = { device, device_name, ready: boolean, path?, workspace?, files? }
TopicMember  = { id, name?, title?, main: boolean, parent?, status: "working" | "waiting" | "failed" | "idle" | "closed", agent, device, repo?, branch? }
               // parent: who sent it out, absent at the outermost level (forks, former main sessions). device, repo: names
```

When the topics module is enabled, `hello.constants.topic_repos_max` advertises hub support even before the first topic exists. The optional `topic_repo_note_max_chars` limits each trimmed note in UTF-16 code units. Node support is separate. A missing `place` on start or replacement selects the home. An explicit place keeps the session there and prepares the home separately. Read connectivity from `Device.node.online` by device id. Removed projects keep their last name, path and note. Device renames refresh the home and all projects on affected topic subscriptions. A save resolves each device and workspace pair once, rejects duplicates and keeps missing entries only when already on the list. The list is a guide and does not limit where sessions can work.

When ready, open the file panel with `home.files` as the `session` parameter to `fs/*` and `home.path` as the root. This opaque file target needs no running session. Both `CoveWorkspace.home_topic` and `CoveSession.home_topic` identify the topic by id. Both expose optional `home_name` with its current or last name. Keep excluding home workspaces after dissolution.

During a move, `session/launch_progress` for this request carries `stage: "creating_session", copy: { bytes, total_bytes? }`. The source must be online. A node without home support answers `capability_missing` when the home is required. An unreachable node gives `host_unreachable`. Creation and transfer failures give `topic_home_failed { device, reason }`. The hub and node use `TopicHomeReasonSchema` in `ops/errors.ts`. Unknown errors map to `io_error`.

| Failure | Allowed reasons |
|---|---|
| Creation and registration | `already_exists`, `git_init`, `git_commit`, `register_failed`, `missing_home` |
| Transfer and validation | `unsafe_directory`, `unsupported_entry`, `invalid_path`, `invalid_offset`, `short_read`, `short_write`, `source_changed`, `verification_failed`, `invalid_reply` |
| Session and general failures | `interrupt_failed`, `missing_summary`, `still_running`, `io_error` |
| Filesystem | `EACCES`, `EPERM`, `ENOSPC`, `EDQUOT`, `EROFS`, `ENOENT`, `EEXIST`, `EBUSY`, `ENAMETOOLONG`, `EMFILE`, `EIO`, `ELOOP`, `ENOTDIR`, `ENOTEMPTY`, `EXDEV` |

### 4.2 Topic

| topic | key | Where the initial value comes from | What is pushed | When pushed | M |
|---|---|---|---|---|---|
| `session_topics` | — | `topic/list` | The whole `SessionTopic` / removed ids | Made, renamed, list saved, home ready, another main session, dissolved; a session joins, closes, is resumed, starts or stops waiting | M8 |

### 4.3 Error

| Name | Error class | retryable | Fields | Appears in |
|---|---|---|---|---|
| `topic_home_failed` | -32004 | Yes | `device`, `reason` | Creating, copying or verifying a home |
| `session_replaced` | -32004 | No | `session` | Writes from the command line to a session another took over from |

## 5. Table

`session_topics` (`0007_topics.sql`)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `name` | `text` | not null, not empty |
| `main_session` | `text` | not null; unique; FK → `sessions(id)`, checked at commit, because a topic is written before the session it starts with |
| `version` | `int` | not null default 1 |
| `created_at`, `updated_at` | `timestamptz` | not null |

- `sessions` got `topic_id` (FK → `session_topics(id)` on delete set null) and `replaced_by` (FK → `sessions(id)` on delete set null), each with a partial index.
- **Joining against gathering**: inserting a session keeps its creator's row share-locked until commit, and `topic/create` repeats its search until it finds no more. A session sent out at that moment is in the topic either way.
- The counts are not stored; they come from the hosted summaries when a topic is read.

Migration `0009_topic_homes.sql` adds `session_topics.repos` (JSON snapshots, default empty) and `topic_homes` keyed by topic and device. Each row records a path, workspace and topic name. Renames update every copy. Dissolving retains those rows and directories while revoking file handles.

## 6. Home lifecycle

Nodes advertise `topic_homes` in their control hello. Explicit locations let a session open even when the home is unavailable. A background job after replacement and a connection from either device trigger backfill. An active row identifies the source independently of the main session. Until both devices support homes and the copy succeeds, the new device reports `ready: false` even if a stale copy exists. Only topics without a registered home can start from a template. A topic made of an existing session keeps its cwd. Explicit launch locations are respected. Home creation needs the capability when no other place is specified.

The node builds `~/.cove/topics/<topic id>` once, with English instructions for the main session in `AGENTS.md` and an outline of `progress.md`, registers the project through the same directory identity checks as `repo/add` and uses the ordinary launch and startup dialog path. Git is optional. Only the initial commit uses a fallback identity. The project setting [autoMemoryEnabled](https://code.claude.com/docs/en/memory#enable-or-disable-auto-memory) disables Claude Code's automatic memory in this project. On definite launch failure, the node compares the complete tree including Git metadata before reclaiming an untouched new directory. The node retrieves the main session’s [hook context](agent-comms.md) from the hub, including from a pending launch before the session row exists.

The hub serializes replacements and interrupts working or waiting turns before transferring a home. Pending input, missing summaries and idle summaries with a running turn prevent a move until the session is confirmed stopped. Through launch, writes to the old main return retryable `conflict { reason: "topic_moving" }`. Reports wait for the successor or resume delivery on failure. These holds expire with the hub process. The hub rechecks the source digest and latest turn after installation before launching. A change fails the move with `source_changed`. The source counts regular file bytes before the first chunk. The hub reports the total and transferred bytes and relays bounded chunks, including hidden files and uncommitted content. The sender checks the source again after its last chunk. The receiver checks the digest of the staged tree, moves any earlier copy aside, then renames the staged directory into place. Interruptions leave the original authoritative. Only recording a successful main session selects the new location. The source stays on disk. There is no continuous replication. A missing registered home fails with `missing_home`. A pending registration on an offline source waits for reconnection before a move.
