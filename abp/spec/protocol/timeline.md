# Timeline: turns and items

A session's timeline is a list of turns, and every turn holds items: user and agent messages, reasoning, tool calls, plans, dividers, notices, errors and cards. The adapter's decoder derives them from the raw records, so they can be computed again; the bridge numbers them as events. This document describes the item envelope, turns, the item types, tool calls, to-dos and plans, streamed text (`stream.delta@1`), how large output is cut and read back, usage, context and limits, and the events that carry all of it.

Related: [wire.md](wire.md) · [sessions.md](sessions.md) · [sync.md](sync.md) · [input.md](input.md) · [interactions.md](interactions.md) · [terminal.md](terminal.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## Items

The type is `Item` ([`schema/Item.json`](../../schema/Item.json)). Its envelope is the same for every item type; `body` holds the typed content.

| Field | Set by | Rule |
| --- | --- | --- |
| `id` | The decoder | Derived from native ids (Claude Code's uuid, a tool call id, …). Replaying the same records with the same decoder version gives the same id. |
| `turn` | The decoder | Required: every item belongs to a turn. |
| `pos` | The bridge | The sort key: the `seq` of the `item_added` event that brought the item, within its epoch. Decoders leave it 0. `item_updated` keeps the original value. |
| `rev` | The bridge | The version, from 1; every update adds 1. A receiver keeps the copy with the higher `rev`. |
| `parent` | The decoder | The parent item. Items of a sub-agent hang under the tool call that started it. |
| `actor` | The decoder | Who produced it: `Actor` with `kind` `user`, `agent`, `subagent`, `system` or `tool` (unknown values count as `system`). `id` is set only for a sub-agent. A `user` has no id: ABP does not identify people, and a product that does puts it into `ext`. |
| `created_at` | The decoder | The agent's time from its record; without one, when the bridge observed the record. |
| `updated_at` | The decoder | The last update. |
| `final` | The decoder | False while the item still changes (streamed text, a running tool call); true once it is settled. |
| `hidden` | The decoder | Not shown by default: context the agent injected, system reminders. Clients may fold it away. |
| `fallback` | The decoder | Plain text for the item. A client that does not understand `body` shows it. |
| `source` | The decoder | `ItemSource`: the `decoder` name (`claude-code/terminal`), its `decoder_version`, the raw `channel` the item mainly rests on, and the `records` (`raw_seq` values) it was derived from. |
| `ext` | The decoder, from the raw record of the client's call | Extension data from a client call. A user message that delivered a client input carries that input's `ext`; it survives decoding again in a new epoch ([overview.md](../overview.md#ext-stored-verbatim)). |

- **Sources, in order of trust**: the session record, then hooks, then the screen. When a hook or the screen produces an item first, the record that arrives later updates the same item (same id, `rev` + 1). Adapters therefore MUST take item ids from native ids that both sides carry (Claude Code's `prompt_id`, tool call ids).
- Items are ordered by `pos` only, never by time. Times disagree after crash recovery and when several files are merged.

## Turns

A turn is one cycle of input and the agent's work on it. The type is `Turn` ([`schema/Turn.json`](../../schema/Turn.json)).

- `pos`: the sort key, the `seq` of the `turn_started` event within its epoch. Set by the bridge.
- `id`: the native turn id when there is one (Codex's `turn_id`, Claude Code's `prompt_id`), else one the decoder derives by its rules.
- `initiator`: who started the turn: the user, or `system` when, for example, a background task woke the agent.
- `wake` records the [background notification](#background-notifications) that caused this turn, when known.
- `input`: the client input that started the turn, when the decoder could match it.
- `status`: see below.
- `stop_reason`: why the agent stopped, as the agent says (open: `end_turn`, `max_tokens`, `refusal`, `cancelled`, `error`, …).
- `error`: for `failed`, the `name` and `message`; names are those of the `error` item.
- `usage`: the turn's token usage ([Usage, context and limits](#usage-context-and-limits)).
- `duration_ms`: the duration the agent recorded. It is never computed from timestamps; without a record it is absent.
- `ext`: the `ext` of the input that started the turn.

| `status` | Meaning |
| --- | --- |
| `running` | The turn runs. |
| `completed` | Evidence shows it ended normally (a Stop hook, an OSC 7501 done report, the end line of a session record). |
| `interrupted` | Evidence shows it was interrupted. |
| `failed` | Evidence shows it ended with an error. |
| `unknown` | It ended, without evidence of how. |

Unknown values count as `unknown` when `ended_at` is set, and as `running` otherwise.

"Completed" needs evidence. In a session with no hooks, where only the screen is read, every turn ends as `unknown`.

Turns have no `rev`. `turn_updated` carries the whole turn and replaces it by id.

## Item types

`ItemBody` ([`schema/ItemBody.json`](../../schema/ItemBody.json)) is tagged by `type`. A type the receiver does not know is kept verbatim, including its `type`, and shown as `fallback`; read bodies through `knownItemBody` in `@agent-bridge/protocol`.

| `type` | What it is |
| --- | --- |
| `user_message` | A message from the user, from a client, or from another agent |
| `agent_message` | Text from the agent, in Markdown |
| `reasoning` | The agent's reasoning |
| `tool_call` | One tool call and its result ([Tool calls](#tool-calls)) |
| `background_event` | A visible [background notification](#background-notifications) in the receiving turn |
| `plan_document` | A plan written in plan mode (not a to-do list) |
| `compaction` | The context was compacted |
| `boundary` | A divider on the timeline |
| `config_changed` | A setting changed |
| `notice` | Something to show, such as the output of a local command |
| `error` | An error from the agent |
| `card` | Output of an agent feature that has no type of its own |
| `interaction` | Where an interaction sits on the timeline |

Searching, fetching, running commands, editing files, updating to-dos and starting sub-agents are all tool calls, told apart by `kind` and their content blocks; they have no item types of their own. Output of an agent feature without a type of its own is a `card` (a review result is `kind: "review"`, for example). The output of a local command (what `/cost` prints, for example) is a `notice` with `name: "command_output"`; clients never parse the agent's own tags. Usage is not an item: a turn's usage is `Turn.usage`, and context use and limits are on the session.

The fields that need a rule:

- **`user_message`**
  - `text` is what the user wrote. The adapter strips the agent's own wrapping and any context the agent injected.
  - `attachments` are `Attachment` references: `kind` (`image` or `file`; unknown values count as `file`), `name`, `mime` and `ref`. `ref` is opaque and never a local path. For an attachment decoded from raw records it is `raw:<raw_seq>:<index>`, and the product reads the content back from that raw record; without a `ref` only the name is shown.
  - `input_id` is set when the message delivered a client input ([input.md](input.md)). Text typed at the local terminal has none.
  - `delivery` is the route the message took: `prompt` (it started a turn), `steer` (it joined the running turn) or `queued` (it waited and started the next turn). Absent when not known.
  - `origin` says where it came in (unknown values count as `terminal`): `client` (an ABP client, including what a product sends for another session, a schedule or a chat, and a message the bridge sent for a client's answer, such as feedback on a rejected plan), `terminal` (typed at the local terminal), `agent` (another agent, as the agent's own records say: a teammate, a sub-agent), `system` (injected by the agent itself, for example a background task waking it).
  - `from` is set only for `origin: "agent"`, by the decoder, from what the native records say (`session`, `agent`, `name`). A message a product forwards between sessions is `origin: "client"`, with its source in `ext`.
- **`agent_message`**: `phase` is `commentary` (progress notes) or `final` (the answer); absent when the agent does not tell them apart. An in-turn delivery has `delivery: "async"`. It can include `questions`, each with a nonempty `title` and optional suggested `options`. The client always permits free text. These messages remain visible when folding. They neither count as a final answer nor open an interaction. To reply, send ordinary input through an available prompt or steering capability. Local Markdown links use `file:///absolute/path` on the session host. Preserve URI escapes and fragments. A link grants no file access.
- **`reasoning`**: `text` is whatever reasoning text is available; `summary` says the text is a summary, not the original; `redacted` says there was reasoning but its text is not available (only a token count, for example). `tokens` and `duration_ms` come from the agent's record.
- **`plan_document`**: `text` in Markdown; `path` where the agent wrote the plan as a file (often outside the workspace, in the agent's own directory); `status` is `proposed`, `approved`, `rejected` or `superseded` (unknown values count as `proposed`). Approving a plan is a separate `plan_approval` interaction ([interactions.md](interactions.md)).
- **`compaction`**: `trigger` is `manual` or `auto` (unknown values count as `auto`), with `tokens_before` and `tokens_after` when known.
- **`boundary`**: `kind` is `clear` (the context was cleared), `resume` (an older native session was resumed), `fork`, `rewind`, or `native_changed` (the native id changed for another reason; unknown values count as this). `native_id` is the agent's own id after the divider. The ABP session stays the same ([sessions.md](sessions.md#what-a-session-is)).
- **`config_changed`**: `key` is the config option id (`model`, `effort`, `mode`, …), with `from` and `to`.
- **`notice`**: `level` is `info` or `warning` (unknown values count as `info`); `name` is a stable name (open: `hook_error`, `command_output`, `interrupted`, …).
- **`error`**: `name` is open (`api_error`, `overloaded`, `rate_limited`, `usage_limit`, `auth`, `context_full`, `refusal`, `internal`, …). For a usage limit, `resets_at` is the reset time when it can be expressed in UTC, and `resets_text` the time as shown when it cannot. `ends_turn` says whether the error ended the turn; absent means true, so that a state never hangs.
- **`card`**: `kind` is open (`review`, `goal`, `_<ns>.<x>`, …); a kind the client does not know is shown as a generic card. `text` is Markdown. `data` holds structured details interpreted by `kind` (the findings of a review, for example); clients may ignore it. `actions` lists the agent actions offered on the card, as `AgentAction.id` values ([input.md](input.md)).
- **`interaction`**: the interaction id. The interaction itself arrives in its own events ([interactions.md](interactions.md)).

### Background notifications

When an idle agent starts a turn because of a background notification, [`session.background_wake@1`](../capabilities/session.background_wake@1.yaml) supplies `Turn.initiator.kind = "system"` and [`Turn.wake`](../../schema/TurnWake.json). There is no client input or user message for this delivery. Keep the wake through `turn_updated`.

The decoder emits a visible `background_event` item in that turn, with `actor.kind = "system"`, no `parent` and `hidden` absent or false. This keeps it visible when hidden items and child conversations are filtered out. Give it a plain-text `fallback`. Its body carries `kind`, `task?`, `agent?`, `text` and optionally the monitor event number `seq` (from 1 within that task). Use the same source fields in `wake`, with `event` pointing to the item's id when available.

| `kind` | Source |
| --- | --- |
| `background` | A background command or other task ended |
| `monitor` | A monitor delivered an event |
| `schedule` | A timer or cron schedule delivered a prompt |
| `subagent` | A child reported back |

Use `task` for a [background task id](sessions.md#background-work) and `agent` for a [child id](sessions.md#sub-agent-index) when known. These links survive eviction from the recent list. A consumer can still display the event text when its source is unavailable.

A notification delivered **during** a turn (for example a queued command consumed mid-turn) adds an event to that turn. It leaves the initiator and any existing wake untouched. A completion recorded without delivery updates the task, child or original call only. Neither case starts a new turn. A system turn on its own is insufficient evidence of a wake.

## Tool calls

One call is one item. When the native records hold the call and its result as two entries, the result **updates the same item** (`rev` + 1).

The `tool_call` body:

- `call_id`: the native call id. When the agent's record has none (agy: its hooks do), the adapter takes it from the hook, or derives one from the position when no hook came.
- `name`: the native tool name.
- `kind`: the normalized kind (`ToolKind`, below); clients pick icons and rendering by it.
- `title`: one line, such as `Run npm test` or `Edit src/a.ts`.
- `status`: `ToolStatus`, below.
- `input`: the tool input, verbatim. `null` when only the result is known.
- `locations`: the files the call touches (`path` as a `Path`, optional `line`).
- `content`: normalized result blocks (`ToolContent`, below).
- `output`: the verbatim output as `Bounded` text, when it cannot be normalized.
- `error`: why it failed.
- `interaction`: the approval interaction of this call.
- `subagent` on `kind: "task"` shares [the child index's fields and id](sessions.md#sub-agent-index). Its status is `running`, `completed`, `failed`, `cancelled` or `unknown` (the fallback). A separately bridged child also has `session`.
- `mcp`: for MCP tools, the `server` and the `tool`.
- `background`: the call was started in the background.
- `started_at`, `ended_at`, `duration_ms`: as the agent recorded them.

| `ToolKind` | Meaning |
| --- | --- |
| `read`, `edit`, `delete`, `move` | Read, change, delete or move a file |
| `search` | Search files by name or content |
| `execute` | Run a command |
| `fetch`, `web_search` | Fetch a web page, search the web |
| `task` | Start a sub-agent |
| `monitor` | Watch a stream and deliver events |
| `schedule` | Schedule a one-shot or recurring prompt |
| `todo` | Update the to-do list |
| `plan` | Submit a plan, leave plan mode |
| `question` | A tool that asks the user a question |
| `think` | Think |
| `other` | Anything else; unknown values count as `other` |

| `ToolStatus` | Meaning |
| --- | --- |
| `pending` | Started, waiting for approval or not running yet |
| `running` | Running |
| `completed` | Finished |
| `failed` | Failed |
| `denied` | The approval was refused |
| `cancelled` | Interrupted |
| `unknown` | Over, without a result record (the turn was interrupted, the session ended) |

Unknown values count as `running` while the item is not final, and as `unknown` once it is.

`ToolContent` ([`schema/ToolContent.json`](../../schema/ToolContent.json)) blocks are tagged by `type`. A receiver skips block types it does not know.

| `type` | Content |
| --- | --- |
| `text` | Plain output (`Bounded`) |
| `diff` | A change to one file: `path`, `change` (`add`, `modify`, `delete`, `move`), `old_path` for a move, and the available text as a unified `patch` or fragments (`old_text`, `new_text`) |
| `command` | A command that was run: `command`, `exit_code` as recorded, combined `output`, `cwd` |
| `matches` | Search hits or web results: `items`, each with any of `path`, `line`, `title`, `url`, `preview` |
| `todo` | A to-do list as the call wrote it: `entries` |
| `image` | An image: `mime` and an opaque `ref` |
| `session` | A sub-agent bridged as a session of its own: its `session` id |

**File changes.** Read every `diff` in `tool_call.content`, in order. A call may affect several files or contain several fragments for the same file. The target is `path`, with `old_path` giving the source of a move. For a deletion `path` names the removed file. The enclosing call's `status` applies to its content. A running call may show proposed edits that the result will refine. A failed or cancelled call does not establish that the edits took effect.

- A `patch` contains the two file headers (`---`, `+++`) and numbered unified hunks (`@@ -… +… @@`). The line ranges come from the agent.
- Otherwise show `old_text` and/or `new_text` as recorded fragments. Additions can have just the new text and deletions just the old text. Missing text differs from a known empty string.
- When no text is available, show the paths and operation only. This can occur on a binary file or a failed edit. Missing text alone does not identify a binary file.

**Paths.** Every normalized path field is a `Path` ([`schema/Path.json`](../../schema/Path.json)). Inside the workspace, `path` is relative to the workspace root. Outside it, `path` is what the agent reported, with the home directory written as `~`, and `outside` is true. The verbatim `input` and `output` are not rewritten and may hold absolute paths; a product that must hide them does so at its own boundary.

**Bounded text.** Long texts are `Bounded` ([`schema/Bounded.json`](../../schema/Bounded.json)): the `text`, possibly cut short; `bytes`, the size of the original in UTF-8 bytes; and `truncated`, absent when the text is complete. See [Truncating large output](#truncating-large-output).

**Merge rules.** Conformance tests these for `tool_call`:

1. The call arrives first: the item is created with `status: "running"` (or `pending` when it waits for approval) and `final: false`.
2. The result arrives: the same item gets the new `status`, `content` and `output`, and `final: true`.
3. The result arrives first (the call is outside the history that was read, or its line was lost): the item is created with `input: null` and the status the result gives.
4. A call still without a result when its turn ends becomes `cancelled` (when there is evidence of an interruption) or `unknown`. A new user message or an interruption also settles such open calls, so that a later question is not blocked behind them.
5. Results come only from the agent's own records. They are **never guessed from text**, and neither are exit codes or durations.

**Sub-agents.** A call that starts a sub-agent has `kind: "task"`. The sub-agent's own items have `parent` set to that call and `actor.kind: "subagent"`, and share the parent session's timeline (Claude Code's sub-agent record files and agy's sub-sessions can be shown this way). A sub-agent can also be bridged as a session of its own (Codex's sub-threads have their own session records). Then the call has `subagent.session`, and the sub-session's `Session.parent` points back.

```json
{
  "id": "toolu_01",
  "turn": "t-3",
  "pos": 57,
  "rev": 2,
  "actor": { "kind": "agent" },
  "created_at": "2026-11-30T10:02:13.004Z",
  "updated_at": "2026-11-30T10:02:19.870Z",
  "final": true,
  "fallback": "Run npm test (exit 1)",
  "body": {
    "type": "tool_call",
    "call_id": "toolu_01",
    "name": "Bash",
    "kind": "execute",
    "title": "Run npm test",
    "status": "failed",
    "input": { "command": "npm test" },
    "content": [
      {
        "type": "command",
        "command": "npm test",
        "exit_code": 1,
        "output": { "text": "1 failing\n  upload retries on timeout", "bytes": 37 },
        "cwd": { "path": "." }
      }
    ],
    "error": "exit code 1",
    "started_at": "2026-11-30T10:02:13.004Z",
    "ended_at": "2026-11-30T10:02:19.870Z"
  },
  "source": { "decoder": "claude-code/terminal", "decoder_version": "1.0.0", "channel": "transcript", "records": [212, 219] }
}
```

## To-dos and plans

**To-dos** (`session.todos@1`, [card](../capabilities/session.todos@1.yaml)):

- A tool call that updates the to-do list is decoded as `kind: "todo"`, with a `todo` content block.
- `Session.todos` always holds the latest list, whatever history is paged in, and changes through `session_updated`. It is a `TodoList` ([`schema/TodoList.json`](../../schema/TodoList.json)): the `entries`, the `item` they came from, the owning `turn` for turn-scoped lists, and `updated_at`.
- Each `TodoEntry` has `text`, `status` (`pending`, `in_progress`, `completed`, `cancelled`, `failed`, `skipped`; unknown values count as `pending`), `active_text` (how to say it while in progress: "Running the tests") and an `id` when the agent gives one. Without ids, a client compares entries by text and by how often the text occurs.
- Claude Code can declare the capability when the user's setup turns on its to-do tool. In agy, a successful `update_steps` replaces the entire list, including an empty list. A failed update, a malformed list or a child agent's list leaves the main list intact. Codex exposes a checklist only when its model successfully invokes `update_plan`. The plan menu itself provides no steps.

**Plans**: a plan written in plan mode is a `plan_document` item. When the user must approve it, there is also a `plan_approval` interaction ([interactions.md](interactions.md)).

## Streamed text

Streamed text (`stream.delta@1`, [card](../capabilities/stream.delta@1.yaml)) is **not an event**. It is not numbered and not stored; like `session/status` it travels in a notification of its own, `session/item_stream`, whose parameters are an `ItemStream` ([`schema/ItemStream.json`](../../schema/ItemStream.json)):

- `session`, `item`: the item being streamed.
- `rev`: the stored version of the item that this text extends.
- `chunk`: the chunk number for this item and this `rev`, from 1 and increasing by 1.
- `field`: `text` (append to `body.text`) or `output` (append to `body.output.text`).
- `append`: the text to append.

Rules:

- The bridge sends it only to clients that declared `stream.delta@1` in `initialize` ([wire.md](wire.md#capabilities-in-both-directions)) and are subscribed to the session, not while they are still catching up.
- Mistakes are detected by chunk number, not by character offsets (which would raise the question of UTF-8 or UTF-16 units). When `rev` is not the client's version of the item, or `chunk` does not follow the previous one, the client drops its streamed text and waits for the next `item_updated`. It does not need to subscribe again.
- When the item settles, a numbered and stored `item_updated` always follows, with the complete text and `rev` + 1. A client that did not declare the capability gets only that event.
- So the numbered events of a session are the same on every connection ([overview.md](../overview.md#invariants), invariant 3); streaming is only an extra preview.
- The terminal form produces no streamed text: the session records of Claude Code, Codex and agy are written one whole block at a time, and hooks also carry whole text. The capability is there for structured forms and for live text read from the screen.

```json
{
  "jsonrpc": "2.0",
  "method": "session/item_stream",
  "params": { "session": "0193a5c2-7d1e-7c3b-9f2a-5b6c7d8e9f01", "item": "msg-88", "rev": 1, "chunk": 4, "field": "text", "append": " the retry limit" }
}
```

## Truncating large output

- Only tool output is cut: a `Bounded` text of a tool call (its `output`, and the texts of its content blocks) longer than `max_item_text` (a bridge setting, default 64 KiB) is cut by the bridge. Messages, reasoning and other texts are never cut by the bridge. It keeps the start and the end, half each, joined by a line with `…`, and sets `truncated: "bridge"`. `bytes` keeps the size of the original, which is still in the raw records.
- A text the agent itself cut short has `truncated: "agent"` (agy caps command output at about 10 KB and says where the whole output is; Claude Code saves large output to a file).
- `item/content` (`item.full_content@1`, [card](../capabilities/item.full_content@1.yaml)) reads the original back.

Parameters of `item/content`:

- `session`, `item`.
- `field`: `text`, `output`, `input`, or `content.<n>` (zero-based index in the full `content` array). For a diff this selects `patch`, then `new_text`, then `old_text`, whichever is present first. There is no separate selector for the other side of a two-sided fragment.
- `offset`: where to start in the original, in bytes. Default 0.
- `length`: at most this many bytes. The default and the maximum are 1 MiB, and never more than half of `max_frame_payload`.

The result is an `ItemContentResult` ([`schema/ItemContentResult.json`](../../schema/ItemContentResult.json)): `text` (this part of the original, cut at UTF-8 character boundaries), `offset` (where it actually starts), `total_bytes` (the size of the original) and `eof` (whether it reaches the end). A client reads a long original in several calls.

Where the original comes from:

- Cut by the bridge: from the raw records the item rests on (the bridge reads them with `read_raw` and decodes them again).
- Saved to a file by the agent (Claude Code's large output files): the decoder has the file read into raw records as well (`follow`; the path must pass the adapter's `accepts` check), so the item holds the whole output, the bridge cuts it, and `item/content` reads it back as above. A file location in agy's output is not read yet.
- Cut by the agent and not saved anywhere: the call fails with `truncated_by_agent`.

For Claude Code the originals are in the raw records, its large output files included (the record keeps only the first 30 000 characters of such an output). For Codex the session records hold a command's output up to 65 536 characters (the start and the end of a longer one), which is what the item holds (`truncated: "agent"` at that length). agy caps output at about 10 KB; whether its saved file can be read is not confirmed.

## Usage, context and limits

**Turn usage.** `Turn.usage` is a `TurnUsage` ([`schema/TurnUsage.json`](../../schema/TurnUsage.json)): input, output, cache read, cache write and reasoning tokens, as far as known.

- `completeness` says whether this is all of the turn's usage: `complete`, `partial` or `unavailable` (unknown values count as `partial`).
- `cost` holds only a cost the agent reported (`amount`, `currency`). ABP never estimates cost; a product's own estimate goes into `Turn.ext`.

**Context.** `Session.context` is a `ContextUsage` ([`schema/ContextUsage.json`](../../schema/ContextUsage.json)): `used_tokens`, `window_tokens`, `percent` (when only a percentage is known, from the screen), `source` (`agent` or `screen`) and `updated_at`. After a compaction or a clear it is cleared (`null` in the patch): it is not known again until the next reply.

**Limits.** `Session.limits` lists `UsageLimit` windows ([`schema/UsageLimit.json`](../../schema/UsageLimit.json)):

- `name`: the window, such as `5h` or `7d` (open).
- `used_percent`.
- `resets_at`: set only when the reset time can be expressed in UTC.
- `resets_text`: the reset time as shown (from the screen, for example a local time without a time zone), when it cannot be converted.
- `state`: `ok`, `warning` or `exceeded` (unknown values count as `ok`).

## Events

Everything on the timeline reaches clients as numbered events. Each one travels in an `EventEnvelope` ([`schema/EventEnvelope.json`](../../schema/EventEnvelope.json)), the parameters of the `session/event` notification: the `session`, the `epoch`, the `seq` within it, and the `event`. Cursors, replays and snapshots are in [sync.md](sync.md).

`Event` ([`schema/Event.json`](../../schema/Event.json)) is tagged by `type`:

| `type` | Payload | Meaning |
| --- | --- | --- |
| `session_updated` | `patch` (`SessionPatch`) | Top-level fields of the session changed: state, capabilities, settings, … ([sessions.md](sessions.md#sessionpatch)) |
| `turn_started` | `turn` | A turn started |
| `turn_updated` | `turn` | A turn changed (it ended, its usage arrived); replaces it whole |
| `item_added` | `item` | A new item |
| `item_updated` | `item` | An item changed; replaces it whole when `rev` is higher |
| `interaction_opened` | `interaction` | The agent waits on an interaction ([interactions.md](interactions.md)) |
| `interaction_updated` | `interaction` | An interaction changed (answered, withdrawn, expired, where it can be answered from); replaces it whole when `rev` is higher |
| `input_updated` | `input` (`PendingInput`) | A pending input changed ([input.md](input.md)) |
| `filtered` | `event_type`, optional `item` | A placeholder for an event this subscription filters out (`sync.filter@1`); it only advances the cursor ([sync.md](sync.md)) |

- An event type the receiver does not know is kept verbatim: it advances the cursor and changes nothing. Read events through `knownEvent` in `@agent-bridge/protocol`.
- Updates replace whole objects; only `session_updated` patches, field by field ([overview.md](../overview.md#update-semantics)).
- `reduceEvent` and `applyEnvelope` in `@agent-bridge/protocol` apply events to a snapshot; `SnapshotDraft` applies them one after another without copying the timeline for each. Every client that applies the same events to the same snapshot reaches the same state.
