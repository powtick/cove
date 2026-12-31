# Topics

A **topic** (「话题」) is a main session together with every session it sent out, directly or not, under a name the user gave it. Topics are the built-in hub module `topics`: switched off in the hub configuration, `topic/*` returns `module_disabled` and clients do not show the page ([extensions.md](extensions.md#1-built-in-hub-modules)).

All of it lives on the hub. Nodes and ABP know nothing of topics, and a session in a topic behaves like any other: sessions stay peers ([agent-comms.md](agent-comms.md)), and nothing is added to what an agent reads or writes.

In code a topic is a `SessionTopic`, because `Topic` is what a client subscribes to with `_cove/watch`.

## 1. What is in a topic

- **One main session.** The user talks to it. It can be closed while the topic goes on, and it can be replaced (§2).
- **What a session of the topic sends out joins by itself**: `cove create` in a session records its creator, and the new row takes the creator's topic in the transaction that inserts it, whichever way the hub hears of the session first ([tables.md](tables.md), `requests`). A fork joins the topic its parent is in when it is recorded.
- Sessions the user opens and sessions of automations join none.
- A session is in one topic at most, and is not moved by itself: there is no operation for it.
- **A topic made of an existing session** (`topic/create`) takes along all it ever sent out, closed ones too, and those it took over from. The search follows `created_by` and `replaced_by`; what is in another topic already stays there, with what it sent out. Forks made before the topic are not found this way.
- **Dissolving** a topic takes only the topic away. Its sessions stay, or the hub closes them all when asked to.

Only the App makes and changes topics. Agents and people at a terminal can look: `cove topic ls` and `cove topic get <name or id>`.

## 2. Another main session

`topic/replace` opens a new session the way `session/create` does. What the topic becomes travels in the launch's stamp (`ext._cove.topic`), so a reply that never comes loses nothing. In the transaction that records the new session:

1. the topic's main session changes, if it still is the one the user meant to replace;
2. the former one gets `replaced_by`, and so does everyone it had taken over from: the column always names the latest;
3. a `topic_close` job is written, which closes the former one.

Nothing is told to the agents. The first message of the new session is the user's, and the App only suggests one.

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
| `topic/get` | `{ topic }` → `{ topic, sessions: TopicMember[] }`: the main one first, each followed by what it sent out, closed ones included. On the CLI `topic` can be a name; one that several have is `conflict` | — | C·CLI | — | `cove topic get` |
| `topic/start` | `session/create`'s and `{ topic_name }` → its result and `{ topic }` | as `session/create`: `name_taken`, `agent_unavailable`, `service_not_for_agent`, `file_exists`, `branch_exists`, `branch_checked_out`, `not_found`, `not_a_repo`, `conflict`, `git_failed`, `worktree_created_session_failed`, `launch_failed`, `host_unreachable` | C | — | Topics (new topic, new session) |
| `topic/create` | `{ session, name }` → `{ topic }`. `conflict { current }` when the session is in a topic | — | C | — | Topics (new topic, a session that is there); session menu |
| `topic/replace` | `session/create`'s and `{ topic, replaces }` → its result and `{ topic }`. `conflict { current }` when `replaces` is not the main session any more | as `topic/start`: `name_taken`, `agent_unavailable`, `service_not_for_agent`, `file_exists`, `branch_exists`, `branch_checked_out`, `not_found`, `not_a_repo`, `conflict`, `git_failed`, `worktree_created_session_failed`, `launch_failed`, `host_unreachable` | C | — | Topics (replace the main session) |
| `topic/rename` | `{ topic, name, version }` → `{ topic }`. `conflict { current }` | — | C | — | Topics |
| `topic/dissolve` | `{ topic, close_sessions: boolean }` → `{}` | — | C | — | Topics |

- All sessions of a topic, as the lists show them: `session/list { topic, include_archived: true }`. `CoveSession.topic` says which one a session is in, `replaced_by` which session took over from it. After a topic is dissolved, only its open sessions are pushed again: a closed one still naming a topic that is not in `topic/list` is in none.
- `topic/start` and `topic/replace` are `session/create` with more to it, with the same launch progress, retries by `request_id` and settling after a lost reply. They are operations of their own so that `session/create`, which agents may call, has no parameter that makes a topic.

```ts
SessionTopic = { id, name, main_session, open: int, waiting: int, closed: int, version: int, created_at, updated_at }
               // open counts the main session too; waiting are those of them that wait for the user. name: 80 characters at most, need not be unique
TopicMember  = { id, name?, title?, main: boolean, parent?, status: "working" | "waiting" | "failed" | "idle" | "closed", agent, device, repo?, branch? }
               // parent: who sent it out, absent at the outermost level (forks, former main sessions). device, repo: names
```

### 4.2 Topic

| topic | key | Where the initial value comes from | What is pushed | When pushed | M |
|---|---|---|---|---|---|
| `session_topics` | — | `topic/list` | The whole `SessionTopic` / removed ids | Made, renamed, another main session, dissolved; a session joins, closes, is resumed, starts or stops waiting | M8 |

### 4.3 Error

| Name | Error class | retryable | Fields | Appears in |
|---|---|---|---|---|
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
