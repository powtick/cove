# Input

Clients drive a session by sending input: prompts that start a turn, steering that joins the running turn, slash commands, agent actions, rewinds and forks, interrupts and setting changes. The bridge accepts an input, stores it, types it when the composer is available, and tracks it until the agent's own records show it arrived. Every accepted input has an id the client chose; it is both the idempotency key and the handle of a `PendingInput` that every client sees. The bridge mirrors the native queue and holds inputs while the terminal cannot take them. This document covers `session/prompt`, pending inputs, delivery and idempotency, the queue, steering, interrupts and idempotency keys, rewind, edit and resend and fork, settings, slash commands and agent actions.

Related: [wire.md](wire.md) · [sessions.md](sessions.md) · [timeline.md](timeline.md) · [sync.md](sync.md) · [interactions.md](interactions.md) · [terminal.md](terminal.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## Types

The types are zod schemas in `@agent-bridge/protocol`; their JSON Schema is in [`schema/`](../../schema/).

| Type | Schema file | What it is |
| --- | --- | --- |
| `InputPart` | `packages/protocol/src/input.ts` | One part of an input: `text`, `file`, `image` or `attachment` |
| `PendingInput` | `packages/protocol/src/input.ts` | An accepted input, until it is over |
| `InputReceipt` | `packages/protocol/src/input.ts` | The answer to an input method |
| `FirstInput` | `packages/protocol/src/input.ts` | An input sent with `session/create`, `session/resume`, `session/fork`, or as the `resend` of `session/rewind` |
| `RewindPreview`, `ForkPreview` | `packages/protocol/src/methods.ts` | The preview step of `session/rewind` and `session/fork` |
| `ConfigOption` | `packages/protocol/src/session.ts` | One setting in `Session.config` |
| `SlashCommand` | `packages/protocol/src/session.ts` | One command in `Session.commands` |
| `AgentAction`, `AgentExtra` | `packages/protocol/src/session.ts` | `Session.actions` and `Session.extras` |
| `SteeringParams`, `AttachmentParams`, `RewindParams`, `ForkParams` | `packages/protocol/src/cards.ts` | Parameters of the capabilities below |

The parameters of every method are in `packages/protocol/src/methods.ts`.

| Method | Capability | Result |
| --- | --- | --- |
| `session/prompt` | [`session.prompt@1`](../capabilities/session.prompt@1.yaml); `file` parts need [`input.mentions@1`](../capabilities/input.mentions@1.yaml), `image` and `attachment` parts need [`input.attachments@1`](../capabilities/input.attachments@1.yaml) | `InputReceipt` |
| `session/steer` | [`session.steering@1`](../capabilities/session.steering@1.yaml) | `InputReceipt` |
| `input/cancel`, `input/resume` | [`session.queue@1`](../capabilities/session.queue@1.yaml) | `{ returned? }`, `{}` |
| `input/send_now` | [`session.queue_edit@1`](../capabilities/session.queue_edit@1.yaml) | `{}` |
| `session/interrupt` | [`session.interrupt@1`](../capabilities/session.interrupt@1.yaml) | `{ returned? }` |
| `session/agent_message` | [`session.agent_message@1`](../capabilities/session.agent_message@1.yaml) | `{ state }` |
| `session/background_stop` | [`session.background_stop@1`](../capabilities/session.background_stop@1.yaml) | `{}` |
| `session/rewind` | [`session.rewind@1`](../capabilities/session.rewind@1.yaml) | `RewindPreview`, or `{ input? }` |
| `session/fork` | [`session.fork@1`](../capabilities/session.fork@1.yaml) | `ForkPreview`, or `{ session, first_input? }` |
| `session/set_config` | [`session.config@1`](../capabilities/session.config@1.yaml) | `{ config, restarted }` |
| `session/command` | [`session.commands@1`](../capabilities/session.commands@1.yaml) | `InputReceipt` |
| `session/action` | [`session.actions@1`](../capabilities/session.actions@1.yaml) | `{ input? }` |

Every change to a pending input reaches every subscriber as an `input_updated` event ([timeline.md](timeline.md#events)).

## `session/prompt`

`session/prompt` starts a turn. Parameters:

- `input_id`: chosen by the client, unique within the session. It is also the input's idempotency key.
- `parts`: at least one `InputPart`. A part of a type the bridge does not know makes the request `invalid_params`: an input is something to carry out, so it is not read leniently.
- `when_busy`: what to do while the agent is busy. `steer` uses the immediate key when working and ordinary submission when idle. If steering is blocked, the receipt includes `now_refused` and the input waits safely. `queue` queues the input (needs `session.queue@1`); `reject` refuses it. The default is `queue` when the session offers `session.queue@1`, else `reject`.
- `expected_run`: act only while `Session.run.id` is this value, so the input never lands in a process that replaced the one the client saw. Otherwise `stale_request`.
- `ext`: carried verbatim with the input ([overview.md](../overview.md#ext-stored-verbatim)). Who sent it, through which channel and for which task go here.

Rules:

- The bridge answers once it has **accepted** the input: it is in the pending list and stored. It does not wait until the input is typed. Later changes arrive as `input_updated`.
- The answer is an `InputReceipt`: the `input_id`, the `state` (`queued` or `sending` for a new input), `replayed: false`, and the input's `ext`.
- The agent is busy while the session is `starting`, or its activity is `working` or `waiting`, or another input is still `sending` (two clients prompting at once: the second waits until the first was delivered or has surely failed, it is not typed right after it). With `when_busy: "reject"` the answer is then `not_idle`, with the session's `state` in `data.current`, and nothing is stored.
- While the session is still `starting`, an input waits in the queue even without `session.queue@1`, so a first input never races the agent's startup.
- While the terminal shows unsent text, a queue-capable session accepts a prompt under the queue policy and waits until the local user has sent or cleared the draft. With `when_busy: "reject"` it answers `not_idle`. If a draft appears during a write, the write step stops with `input_draft`.
- The queue holds at most `queue_max` inputs (default 10). One more gives `queue_full`.
- All parts together, serialized, are at most `max_input_bytes` (default 256 KiB); `ext` at most `max_ext_bytes` (default 16 KiB). Larger ones give `invalid_params`.
- Text that starts with `/` is a slash command and goes to the agent as it is. A command the adapter marks `interactive` (it opens a picker in the terminal, like a model picker) is refused with `command_interactive`; the feature behind it is reached with `session/set_config` or `session/action`. `session/command` runs a known command by name ([below](#slash-commands-sessioncommands1)).
- Inputs a product sends for another session, a schedule or a chat are plain client inputs for ABP: the user message has `origin: "client"`, and the source goes into `ext`.

```json
{
  "jsonrpc": "2.0",
  "id": 21,
  "method": "session/prompt",
  "params": {
    "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d",
    "input_id": "in-7f3a",
    "parts": [{ "type": "text", "text": "Run the tests and fix what fails." }],
    "ext": { "_atrium": { "channel": "phone" } }
  }
}
```

The agent is working, so the input enters the queue:

```json
{
  "jsonrpc": "2.0",
  "id": 21,
  "result": { "input_id": "in-7f3a", "state": "queued", "replayed": false, "ext": { "_atrium": { "channel": "phone" } } }
}
```

### Attachments and file references

| Part | Fields | Capability |
| --- | --- | --- |
| `text` | `text` | `session.prompt@1` |
| `file` | `path`, relative to the workspace root | `input.mentions@1` |
| `image` | `ref`, `mime`, `name?` | `input.attachments@1` |
| `attachment` | `ref`, `name`, `mime?` | `input.attachments@1` |

A part whose capability the session lacks gives `capability_missing`.

- The adapter writes a `file` part the agent's way (its `references` style; `@path` by default). The bridge composes the input's text from the parts, with the references in it.
- `ref` is an opaque reference the product gave. Clients upload files through the product's own interface and get a `ref` back. ABP never carries file contents.
- Parts beyond the card's parameters are refused when the prompt is sent, with `invalid_params`: an image when `images` is false, a file attachment when `files` is false, a MIME type excluded by `image_formats` or `file_formats`, or more than `max_count` attachments.
- Once the input is `sending`, before anything is typed, the bridge outputs `stage_attachment { session, ref }` for each attachment. The product puts the file where the agent can read it (a temporary directory inside the workspace, for example) and answers `attachment_staged { session, ref, path }`. For each attachment whose kind has a size limit (`image_max_bytes` for `image`, `file_max_bytes` for `attachment`, each falling back to `max_bytes` when absent), the bridge then asks the size of the staged file (`stat_file`). The adapter writes the paths into the input the agent's way.
- An `attachment_staged` without `path` means the file could not be staged; a staged file larger than its size limit is refused the same way. Nothing is typed, the input fails with the error name `attachment_unavailable`, and the queue pauses (`send_failed`).
- Every input stages its attachments again; the product may have cleaned up an earlier copy.
- The delivered `user_message` carries the upload references in `attachments` together with their kind (`file` or `image`), name and MIME type when supplied. The message text is the agent's record of the prompt and can contain the local paths.
- Parameters: `input.attachments@1 { images, files, image_formats?, file_formats?, image_max_bytes?, file_max_bytes?, max_bytes?, max_count }` (`AttachmentParams`); `input.mentions@1 {}`.

For Claude Code, Codex and agy, an `attachment` is always a file, even if its name or MIME type suggests an image. All three accept any file type without an adapter size limit and count files and images together (up to ten). They keep the prompt intact and append one `Attachment: <staged path>` line per file, in part order. A file alone starts on the first line. The path stays in the text, including any spaces, without an `@` prefix or a separate paste. The agent decides whether to open it. Products supply single-line paths and enforce their own upload limits.

| Agent | How images and workspace references reach it |
| --- | --- |
| Claude Code | File references as `@path` in the pasted text (a paste opens no completion menu). A staged image (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, up to 5 MiB) as its path, pasted on its own: only a path pasted alone becomes `[Image #N]`, which the record holds instead of the path; a typed space sets it off. |
| Codex | File references as `@path` in the pasted text (a paste opens no completion menu; typed, `@` opens one that puts plugins first). A staged image (`image/png`, `image/jpeg`, `image/gif`, `image/webp`, up to 5 MiB) as its path, pasted on its own, becomes `[Image #N]` (the user message holds a `local_image` part); a typed space sets it off, and Enter waits until the input box shows it. |
| agy | File references as `@path` in the pasted text (a paste opens no completion menu; agy reads the file). A staged image (`image/png`, `image/jpeg`, `image/webp`, `image/heic`, `image/heif`, up to 5 MiB) as its path, pasted on its own: agy attaches it (`📎 1 media attached`) and copies it into the conversation's upload directory; the record's user input lists it under `media` and leaves the path out of the text. A typed space sets it off, and Enter waits until the screen says the images are attached. |

## Pending inputs

A `PendingInput` exists from the moment the bridge accepts an input until it is over. The fields that need a rule:

- `id`: the client's `input_id`.
- `rev`: from 1, one up per change. A client keeps the copy with the higher `rev`.
- `kind`: `prompt` (a new turn; slash commands and agent actions that type into the agent are `prompt` too) or `steer` (into the running turn). Open enum; the fallback is `prompt`.
- `parts`: what is typed. A slash command is the text `/name args`.
- `position`: the place in the queue, from 1. Only while `queued`.
- `item`: the `user_message` the input became, once delivered.
- `retryable: true` keeps a failed prompt pending so a client can explicitly retry it at the head of the queue.
- `error`: for `failed` and `unknown`, why (`name` and `message`).
- `ext`: the `ext` of the request that sent it, verbatim.

| State | Meaning | Over |
| --- | --- | --- |
| `queued` | Owned by the agent (`native: true`) or waiting for a safe write. | no |
| `sending` | Being typed, or typed and waiting for the agent's record. | no |
| `delivered` | The agent's record shows the input. | yes |
| `failed` | Nothing reached the terminal. | unless `retryable` |
| `unknown` | Typed, but never confirmed. **Never sent again automatically.** | no |
| `cancelled` | Withdrawn from the queue, or the client stopped tracking an `unknown` input. | yes |

The enum is open; the fallback is `unknown`. A user sees four outcomes: in progress (`queued`, `sending`), delivered, not delivered (`failed`, `cancelled`), and uncertain (`unknown`).

- Only the bridge engine changes pending inputs and emits `input_updated`. The decoder does one thing: it fills `input_id` on the `user_message` it matched. The engine sees that item and marks the input `delivered`.
- A snapshot holds every pending input that is not over (`queued`, `sending`, `unknown` and retryable `failed`), whatever the paging ([sync.md](sync.md#the-snapshot)). An input that is over leaves that list.

## Delivery and idempotency

**Store before typing.** The bridge stores `input_updated` with `sending` before the first byte of the input reaches the terminal. Each step of the input's step machine also stores an `input` raw record with the `input_id` and what the step did; the first non-draft step also holds the text typed and the input's `ext`. The decoder copies that `ext` into the matched `user_message` (`Item.ext`) and, when the input started a turn, into `Turn.ext`. Decoding again reads it from the raw record, not from the pending list.

**Verifying a draft.** An adapter can check the text in the composer before submitting. Only preparatory steps can be repeated, within the adapter's deadline and attempt limit. The bridge records one delivery candidate when the adapter submits. If the draft cannot be verified, the input stays visible as `unknown` with `paste_unconfirmed`. No submit key was sent and there is no candidate for late confirmation. Manual input in a local or attached terminal interrupts a pasted draft with `unknown/local_input` and leaves the text alone. Both outcomes let later inputs proceed once a fresh frame shows an empty, ready composer. Unexpected write errors retain the ordinary queue hold. Before any write, an adapter that verifies drafts can return the untouched input to the front of the held queue when the composer disappears or a draft, dialog or manual edit intervenes. Multiline draft verification requires bracketed paste mode. If the mode stays unavailable before typing, `failed/paste_unavailable` allows an explicit retry.

**Confirmation comes from the agent's own records**, never from "the keys were written":

| Agent | Evidence that the input arrived (terminal form) | Typical delay |
| --- | --- | --- |
| Claude Code | The `user` line in its session record. Steering while it works shows `queue-operation(enqueue)` first, then `queued_command` when it joins. The `UserPromptSubmit` hook. OSC 7501 `working`. | about 60 to 150 ms |
| Codex | The `UserPromptSubmit` hook. OSC 7501 `working`. The user line in its session record. | hook at once, record about 1.2 s |
| agy | `USER_INPUT` in its session record. The `PreInvocation` hook. OSC 7501 `working`. | about 15 ms |

**Matching an input id.** The decoder keeps candidates in terminal write order. The first step carrying `text` registers the input once, with its id and `ext`. A queued plan, a failure before typing and subsequent keystrokes register nothing. An interaction answer sent as a separate message takes its place when the bridge records `answered` with `text`.

- A user message confirms one matching write. A steer may overtake a queued prompt. Preserve other native candidates on mismatch and local typing. When the agent joins consecutive prompts, attribute each constituent message separately, with its own id and extension. So with a queue the agent gave back to the composer after an interrupt and then sent as one message.
- A new candidate initially expires 60 000 ms after its first text record, or after the recorded `delivery_timeout_ms` if longer. Acceptance suspends this limit. A delivery record marking the input `unknown` starts a separate window for late confirmation. The decoder uses raw `observed_at` times even on replay. A write without a timestamp has no initial age limit. A promotion inferred only from a missing row keeps its candidate until it matches, is cancelled, or the same text is sent again: the agent may still hold the row.

**Actions.** An action has the same place in the queue and the same lifetime. At the head it accepts the next user message regardless of text. The adapter chooses its keys or command, so the bridge knows only its label.

**Queued steering.** A queue acknowledgement can precede an earlier user line. It reserves the earliest matching input still awaiting acceptance, once per acknowledgement, without consuming any candidate. For example, Claude Code reports `queue-operation(enqueue)` before a steer joins the turn (`queued_command`) or becomes the next turn's user line. The bridge keeps waiting across a turn boundary. A match delivers the input once with the recorded `turn` and `delivery`.

**Delivery deadlines.** The bridge uses its own clock for both waits.

- Without a match or evidence of acceptance by `delivery_timeout_ms` (default 15 000) after submission, the input becomes `unknown` with error name `timed_out`. A submission with a verified draft leaves later inputs free to proceed once the composer is available. Other writes pause the queue.
- A native queue acknowledgement suspends both deadlines until the agent releases the row. Otherwise the first `taken` from the decoder suspends the candidate's age limit and replaces the ordinary deadline. The input stays `sending` for up to 10 minutes from that acknowledgement, or `delivery_timeout_ms` if longer. Repeated acknowledgements do not extend the wait.
- If the decoder reports `unmatched` (local typing or a different user message consumed the candidate), the bridge immediately marks the taken input `unknown` with error name `taken_unmatched`. It does the same at the first tick at or past the deadline if the input is still `sending`. This outcome leaves the queue free to advance when the agent is ready and preserves any other hold.

**Late confirmation.** For a candidate still in the ledger, the first `delivery` record with `action: "unknown"` starts a fresh window of 10 minutes or the write's recorded `delivery_timeout_ms` if longer. The ledger applies this transition before checking expiry on that record. A matching user message observed before the new deadline changes the input to `delivered`, clears its own queue hold and lets the next prompt go when the agent is free. At or after the deadline the message cannot confirm that input. Expiry alone leaves the hold in place.

The bridge journals uncertainty and cancellation for replay. Queueing a follower consumes no candidate. A new submission normally ends late matching, including after explicit resume. Local typing, cancellation, a mismatch or expiry still ends eligibility. A delivery record cannot restore a spent candidate.

**Automatically released submissions.** Only when a verified submission times out and the bridge lets later inputs proceed automatically does its first `unknown` delivery record carry `auto_released: true`. The decoder uses that flag and the record's `observed_at` in live operation and replay. An earlier candidate survives a subsequent submission of different normalized text within the same late window. Either message can arrive first. Each confirms only its own id and `ext`. With identical normalized text and no independent evidence, the latest submission owns the confirmation and the older one stays `unknown`. A conflicting native queue or steering preview cannot transfer ownership of the follower or suspend its deadline. Neither explicit resume nor cancellation grants this exception.

**Uncertain inputs are not resent.** A retry keeps the original id. A second terminal write could start another turn. An `unknown` input stays unconfirmed until the agent supplies evidence of delivery.

**Repeated `input_id`**:

- The same `input_id` with the same content returns the existing receipt with `replayed: true`. Its state may be any state, final ones included, with `item` once delivered. Nothing is typed again.
- The same `input_id` with other content gives `idempotency_mismatch`, with the existing receipt in `data.current`.
- When it loads a session, the bridge rebuilds the ids and states of the last `input_retention` inputs (default 1000) from the events. Idempotency holds within that range.

**Restart and exit**:

- A surviving process keeps its native queue across bridge restart. Rebuild positions from stored inputs and reconcile with the screen. Writes with no evidence of acceptance become uncertain.
- When the agent process exits, a send still staging files fails before typing. Outstanding writes become `unknown`, including native rows already promoted to `sending`. Only unsent native rows (`queued`) return to the bridge. A remaining queue pauses with `exited`. The pause survives `session/resume`, which deduplicates `first_input` by its id and parts.

Every accepted `input_id` ends as exactly one `user_message`, or stays `failed`, `cancelled` or `unknown` (invariant 1 in [overview.md](../overview.md#invariants)).

## The queue (`session.queue@1`)

All clients see native rows first, then inputs the bridge holds. A row promoted to `sending` solely because it disappeared from the queue returns to `queued` at its visible position if it reappears, even after it became `unknown` (`taken_unmatched`). A row the terminal has no room to show stays `queued`. A promotion key or a visible steering entry keeps it `sending` through a delayed queue repaint. A busy prompt uses the adapter's queue key as soon as startup, drafts, local typing, dialogs, interactions and earlier writes allow. The ordinary write deadline applies until a visible queue row or the agent’s record confirms acceptance. Wait for that evidence or the delivery deadline before the next queued write or steer. Commands and actions wait for idle and hold later prompts behind them. The queue pauses on failed writes (`send_failed`), uncertainty (`delivery_unknown`, except during draft verification, after a verified submit or on `taken_unmatched`) and loss of a process with queued inputs (`exited`). Restoring a session never automatically resends those inputs.

- For `send_failed` and `delivery_unknown`, new prompts go to the end even if the agent is idle and the queue empty. Rejecting busy prompts, steering or bypassing this hold with `input/send_now` gives `not_idle`. Other pauses still allow a new prompt when idle.
- For a retry, find `queue_paused.input_id` in the snapshot's inputs. Call `input/resume { session, retry: { input_id, expected_rev } }` with that input's current `rev`. A different id or revision or an expired pause gives `stale_request`. Read the current snapshot before acting again.
- A retryable failure goes back to the front with its stored parts and author. An uncertain write resumes only the following inputs. The result `{}` acknowledges the operation. Delivery still comes from `input_updated`. Late delivery or cancellation of the uncertain input clears its own hold.
- Plain `input/resume { session }` skips the failure (cancels any retryable failed prompt) and resumes the other inputs.
- `input/cancel { session, input_id, all? }` cancels a bridge-held input or stops tracking an uncertain one. The native edit key takes the last row (`recall: last`) or the whole group (`recall: all`). Without explicit `all: true` it must take only the requested row, else `input_not_editable` before any key. Clear only a verified returned draft. The result can include `returned`, the verified and cleared inputs in order. If the recall key removes rows and the empty composer fills with text that cannot be verified or cleared, leave the remaining text alone and mark those inputs `cancelled`. The edit reports `input_not_editable` without returning the text. A delivery record wins a race with withdrawal.

### Editing the queue (`session.queue_edit@1`)

`input/send_now` uses the agent's promote gesture on the last native row with the scope above. When promotion recalls the draft before submitting it, a failed verification leaves it in the terminal and cancels the recalled inputs without submitting. A new immediate message can use `session/prompt` with `when_busy: "steer"`. Native queue timing is `joins: tool_boundary` or `next_turn`, independently of steering.

## Steering (`session.steering@1`)

`session/steer` adds input to the running turn. Its parameters are those of `session/prompt` without `when_busy`, plus `turn`: only steer into this turn. The result is an `InputReceipt`.

The capability's parameter `joins` says when the input joins the turn:

| Agent | How | `joins` |
| --- | --- | --- |
| Claude Code | Enter queues. Follow the visible send-now chord (normally Ctrl+X Ctrl+S) for the whole group when offered. | `immediate` |
| Codex | Tab queues. Enter steers. To promote, edit the last row (⇧←) and submit it. | `tool_boundary` |
| agy | Enter queues and Alt+M promotes the group. The send-immediately preference swaps these keys. | `tool_boundary` |

- When the agent is not working, the answer is `not_working`. When `turn` is given and is not the running turn, the answer is `not_working` too: a steering input never lands in the next turn by accident.
- When an interaction is open or a dialog is on screen, the answer is `interaction_pending` and nothing is typed: Enter could answer the dialog.
- A failed steering input is never turned into a prompt.
- What actually happened is in `user_message.delivery`: `steer` (joined the running turn) or `queued` (waited and started the next turn). Clients go by it. With `joins: "tool_boundary"` the message belongs to the running turn or to the next one.

## Interrupt (`session.interrupt@1`)

`session/interrupt { session, turn?, ext?, idempotency_key? }` interrupts the running turn. The answer includes only verified inputs cleared from the terminal composer in `returned`. An unsuccessful recovery still acknowledges the interruption and cancels open interactions. If a local Escape or a remote stop merges rows with an existing draft, leave the draft intact and mark those rows `cancelled`. When the person then sends that draft, the message carries the `input_id` and `ext` of each of them, while the inputs stay `cancelled`. The outcome arrives as `turn_updated`: the turn ends `interrupted` when there is evidence, else `unknown`.

- It works while the agent is `working` or `waiting` with a running turn. Otherwise the answer is `not_working` and no key is pressed. When only background work runs, the answer is `only_background`.
- On the first interrupt step the bridge records `turn.interrupt = { at, ext? }` and publishes `turn_updated`. The receipt stays on later updates and in snapshots, including when the outcome is `unknown`.
- With `turn`, only that turn is interrupted. When it is not the running turn, the answer is `not_working`, so a late interrupt never stops the next turn.
- The step machine checks that the agent really works before it presses a key. Ctrl-C while idle may end the process (Claude Code on a second press, Codex once with an empty input box), and Esc twice on an empty input box opens the rewind picker. An interrupt never ends an idle agent and never opens the rewind picker.
- After the interrupt, the turn's open interactions become `cancelled`, and the queue stays active. Claude Code sends queued prompts. Codex and agy return drafts. On client interrupt, clear verified returned text and mark those inputs `cancelled` with `returned: true`. A local interrupt leaves the draft alone.

| Agent | Keys | Evidence |
| --- | --- | --- |
| Claude Code | Esc | `[Request interrupted by user]` in the session record, then OSC 7501 `idle` |
| Codex | Esc | `turn_aborted` in the session record, the `Interrupt` hook |
| agy | Esc, only while it works | Only OSC 7501 going from `working` to `idle`: there is no `done`, no `Stop` hook and no record of the interrupted step |

## Sub-agent messages and background stops

Both methods address work inside one session. Look up targets in [session state](sessions.md#background-work) by id, never by display name. The corresponding capability must be present even when the target is listed. Before performing a terminal action the adapter verifies the current view and target. On ambiguity it aborts with `unexpected` or `dialog_gone`, without sending to a different destination.

`session/agent_message { session, agent, text, idempotency_key? }` sends nonempty plain text directly to the sub-agent with that id. The message fits `max_input_bytes` as one text part. An id absent from `SessionState.subagents` gives `unknown_subagent`. If the id is present but the adapter cannot uniquely verify the destination, it returns `invalid_target` before sending the text. With `while_running: "reject"` a running child gives `not_idle`. With `"queue"` the adapter can confirm acceptance by the child's own queue. A child able to resume can receive a message under its original id.

The result is `{ state: "queued" }` or `{ state: "delivered" }` according to native evidence. A queued acknowledgement alone produces no delivered item. On delivery a `user_message` with `origin: "client"` belongs to that child's conversation, linked through the launching item when sharing the parent timeline. The parent gains no prompt, user turn or pending input. The adapter must never substitute a request for the parent model to relay the text.

`session/background_stop` accepts exactly one of the following forms. Both also accept an optional `idempotency_key`. Missing, empty or conflicting targets and `all: false` give `invalid_params` before any action.

| Request | Scope |
| --- | --- |
| `{ session, task }` | One id. The task kind must occur in `per_task` and the active entry must have `stoppable: true`. An indexed running child without a background entry can also be stopped by its own id when `subagent` occurs in `per_task`. |
| `{ session, all: true }` | All background shell commands in this session, including unlisted ones. Requires `stop_all: true`, otherwise `capability_missing`. Excludes agents, monitors and schedules. |

An unknown id gives `unknown_task`. A known target that has ended or cannot be stopped individually gives `task_not_stoppable`. If the adapter cannot distinguish the target in the native view, it leaves the picker it opened and returns `invalid_target` without sending a stop key. This includes a lookup that depends on the order of multiple tasks when [`background.unordered`](sessions.md#background-work) is true, even if the order becomes uncertain during navigation. Never widen a single target to a bulk request or substitute `session/interrupt`. The answer `{}` acknowledges the requested action. Wait for the observed outcome in `session_updated` before treating a task as cancelled. A task can finish on its own while the request is in flight.

## Idempotency keys

The rule: a write method that is not idempotent by itself takes an `idempotency_key`. The others do not need one, and have none:

| Methods | Why no key |
| --- | --- |
| `session/prompt`, `session/steer`, `session/command`; `first_input`, `resend` | The input's `input_id` is its key. |
| `input/cancel`, `input/send_now`, `input/resume` | Fenced by the pending input's `rev`: a repeat finds a newer `rev` or a state that no longer allows it. |
| `interaction/release` | Doing it again changes nothing. |
| `sessions/import` | A session imported (or followed) already is skipped. |
| `terminal/*` | Terminal input frames carry their frame number; resizing and taking control again change nothing. |

An `idempotency_key` is optional for `session/interrupt`, `session/agent_message`, `session/background_stop`, `session/set_config`, `session/set_meta`, `session/action`, `session/rewind`, `session/fork`, `session/close`, `interaction/respond` and `interaction/approve_edited`. `session/create`, `session/resume` and `session/adopt` require one ([sessions.md](sessions.md#session-methods)). A new write method follows the same rule.

- The bridge remembers "key → result" for `idempotency_ttl_ms` (default 10 minutes). A repeat returns the first result. A repeat that arrives while the first call still runs gets the same result when it finishes.
- The same key with other parameters gives `idempotency_mismatch`.
- Keys are kept in memory only and are lost when the bridge restarts. That is acceptable: most of these methods have a natural fence of their own (an interaction's `occurrence`, the interrupt's `turn`).

## Rewind, edit and resend, fork

Rewinding and forking change what the session is, so both take two steps: a preview, then a confirmation that carries the preview's token. Each is one method; the preview and the confirmation are told apart by their parameters. Both work only at whole-turn boundaries (Codex can rewind only there).

### `session/rewind` (`session.rewind@1`)

**Preview**: `{ session, to, preview: true }`. The session would go back to just before turn `to` started; `to` and every later turn would be removed. Without `to` the answer is `invalid_params`; an unknown turn gives `unknown_turn`. The answer is a `RewindPreview`:

- `token`: passed back to confirm. It is stale as soon as the timeline changes.
- `turns`: the turns that would be removed.
- `files`: what the agent can do with files: `restore` (put the files back too) and `keep` (rewind only the conversation). Empty when the agent does not handle files.
- `returns_text`: the withdrawn user input, which a client can put back into its input box.

**Confirmation**: `{ session, token, files?, resend?, idempotency_key? }`.

- When the timeline changed since the preview, the answer is `preview_stale` and nothing happens.
- While the agent works (a turn runs or an interaction waits), the answer is `not_idle`, with the session's `state` in `data.current`, and nothing happens: a client that wants to go back while the agent works interrupts it first (`session/interrupt`).
- `files` is one of the preview's choices; the default is `keep`. A choice the preview did not offer gives `invalid_params`.
- `resend` is **edit and resend**: a `FirstInput` sent as a new turn right after the rewind, before any queued input. It is tracked like any input, and its `ext` belongs to that input.
- The answer `{ input? }` comes once the rewind is done; `input` is the receipt of `resend`.
- Every subscriber then gets `session/reset { reason: "rewound" }` and takes a new snapshot of the new epoch ([sync.md](sync.md#cursors-and-epochs)).

The capability parameter is `session.rewind@1 { files }`: whether the agent can restore files. When the user rewinds at the terminal, the decoder reports it and the bridge starts a new epoch in the same way.

### `session/fork` (`session.fork@1`)

**Preview**: `{ session, at?, preview: true }`. The new session would keep the turns up to `at`, the latest turn by default. Forking from an earlier turn needs the capability parameter `at_turn`; without it the answer is `invalid_target`. The answer is a `ForkPreview`: the `token`, how many `turns` the new session keeps, and whether workspace files would be `shared`, `copied` or `unknown`.

**Confirmation**: `{ session, token, first_input?, ext?, idempotency_key? }`.

- When the timeline changed since the preview, the answer is `preview_stale`.
- When the agent's own session id is not known yet, the answer is `not_resumable`.
- From an earlier turn, the agent may fork only at its latest point and then go back in the new process with its rewind step machine ([adapter.md](../adapter.md#step-machines)); such a fork, like a rewind, needs the agent idle (`not_idle` otherwise).
- The product starts the new process through `launch`, as for `session/create` ([sessions.md](sessions.md#sessioncreate)). The launch inherits the parent's permission mode at confirmation if known, even when the fork starts from an earlier turn.
- The answer is `{ session, first_input? }`: the new session, with `origin: { kind: "fork", from_session, from_item }`. The original session does not change.
- The new session's timeline starts with the turns up to the fork point (as many as the preview's `turns`), decoded from the agent's own records: the history the agent copied into the new session's file, or the original's files that file refers to. Its own turns follow them.
- `ext` becomes the new session's `Session.ext` and goes to the product with `launch`.

The capability parameter is `session.fork@1 { at_turn }`: whether the agent can fork from an earlier turn.

### Per agent

| | Claude Code | Codex | agy |
| --- | --- | --- | --- |
| Rewind | Types `/rewind` (Esc Esc on an empty input box opens the same view, but depends on timing): ↑ until the selected row shows the first prompt of the turn to go (counting later turns with the same prompt), Enter; wait for the complete quote and numbered restore options before checking the prompt (a mismatch leaves the view and gives up); then "Restore code and conversation" (`restore`, where offered: without a file change only the conversation is offered, which is the same) or "Restore conversation". The input box gets the withdrawn text back, which the step machine clears. Recorded. | Esc, then Esc once the input box says "esc again" (only while idle, with an empty input box): the transcript view with the last prompt selected (inverse video); ← until the selected prompt is the first one of the turn to go (counting later turns with the same prompt), Enter. The input box gets the withdrawn text back, which the step machine clears once Codex has reloaded (OSC 7501 `working` for a moment). The session record continues in a new segment file. Files are not restored (`files: false`). Recorded. | Types `/rewind` (Esc Esc on an empty input box opens the same view): the prompts oldest first, `(current)` selected at the bottom; ↑ until the selected row is the first prompt of the turn to go (counting later turns with the same prompt), Enter. The input box gets the withdrawn text back, which the step machine clears. agy writes nothing: its next step is numbered again from the rewind point, and the bridge's `done` record shows a client's rewind at once. Files are not restored (`files: false`). Recorded. |
| Edit and resend | After the rewind the input box holds the withdrawn text: clear it, paste the new text, Enter. Recorded. | Same. | Same. |
| Fork | From the latest turn: a new process with `--resume <native id> --fork-session`. From an earlier turn: that fork, then the rewind step machine in the new process, which goes back to the fork point and sends the first input (`--resume-session-at` works only in print mode). The fork's record file is written only with its first message. Recorded. | From the latest turn: `codex fork <id>` in a new process; its record file refers to the original's for the history (`history_base`), which the decoder reads through the bridge (`bases`) and decodes first. From an earlier turn: as for Claude Code (recorded). | Only the TUI's `/fork`, which switches its terminal to the new conversation: the bridge starts another process with `--conversation <id>` and, once it is free, runs the `fork` step machine there (`/fork`, confirmed by `Forked conversation.`), ahead of anything queued, then records `{ kind: "fork", action: "done", from }`. The new conversation's record holds only its own steps; the decoder reads the original's (`bases`) for the history. From an earlier turn: that fork, then the rewind step machine. Recorded. |

## Settings: model, effort, permission mode (`session.config@1`)

The current settings are session data: `Session.config`, a list of `ConfigOption`, updated by `session_updated` ([sessions.md](sessions.md#the-session-object)). The fields that need a rule:

- `id`: `model`, `effort`, `mode`, or one the adapter defines.
- `category`: `model`, `effort`, `mode` or `other`. Open enum; the fallback is `other`.
- `value_source`: where the current value comes from: `reported` (the agent's records), `screen`, `launch` (inferred from launch arguments) or `unknown`. Open enum.
- `choices`: the values known. The list may be incomplete.
- `settable`: whether it can be changed now.
- `applies`: how a change takes effect, `now` or `restart` (below).

`session/set_config { session, id, value, idempotency_key? }` changes one setting. The answer is `{ config, restarted }`: the whole list after the change (the agent may have changed other settings along with it), and whether the agent was restarted. It has no `ext`: a setting may leave no record on the timeline.

- An unknown `id`, or a `value` outside known `choices`, gives `invalid_params`. A setting that is not `settable` gives `action_unavailable`.
- **`now`**: the bridge changes the setting in the running process, by a way that does not write the user's global configuration: a picker's key that switches without saving, a command with an argument, or the Shift+Tab cycle. It answers only once the agent's records or the screen show the new value. If they do not, the answer is `timed_out` and `value_source` stays as it was.
- **`restart`**: used when changing in place would write the global default. The bridge waits until the turn has ended, the queue is empty and no step machine runs. It lets the agent exit normally, then resumes the same native session with new launch arguments (as `bridge.lifecycle@1` does). The launch request's `config` includes the changed setting and the current values of other restart settings and advertised launch options, including the permission mode. Unknown values are omitted. This keeps the current model family when agy changes effort. The ABP session id stays the same and `run` changes. It costs the time a resume takes (6 to 11 seconds for Codex, which replays its record). It needs `bridge.lifecycle@1` and the agent's own session id (otherwise `not_resumable`). Inputs that arrive during the restart are queued.
- No queued input is sent while a setting changes, so a delayed Enter never lands on a picker or a confirmation.
- The bridge never fakes a mode the agent lacks (for example, approving every permission itself to look like an "auto" mode).
- No way of changing a setting writes the user's global default configuration. Recorded scenarios check that the configuration files are the same before and after.

| | Claude Code | Codex | agy |
| --- | --- | --- | --- |
| Current values | Hook common fields (`permission_mode`, `effort`); the session record (model); the status lines around the input box (mode, effort; `value_source: "screen"`) | The session record's `turn_context` and `thread_settings_applied` (model, effort, approval and sandbox, plan mode); the status line (model, effort, plan mode) and the line `Permission selection requested: …` (`value_source: "screen"`) | The model id each step of the record names (`gemini-4-neon-low`: the model `gemini-4-neon`, the effort `low`) and the status line (`[mode · ]<model> · <effort>`); the agent mode only from the status line (`value_source: "screen"`; the default mode shows no name). Recorded. |
| Model | `restart`: `--resume` with `--model`. Never in place: `/model <name>` saves the user's default, and the picker's rows are aliases a model name cannot be matched to (recorded). | `now`: the `/model` picker, the model's row, Enter, then `s` on the reasoning levels (this session only; Enter there saves the default). Confirmed by the status line. Recorded. | `restart`: `--conversation <id> --model <model>-<effort>` (the id of the model with the session's effort). `/model` writes the global default (`model` in `settings.json`) and is not used (recorded). |
| Effort | `now`: the `/model` picker, ←/→ until it shows the level, then `s` (this session only); `/effort <level>` saves the user's default and is not used (recorded). `restart`: `--effort`. | `now`: the `/model` picker, the current model's row, Enter, the level's row, `s` (this session only). Recorded. | `restart`: `--model <model>-<effort>` with the session's model (`--effort` alone falls back to the default model family). `/effort` writes the global default too (recorded). |
| Permission mode | `now`: the Shift+Tab cycle (manual, accept edits, plan, auto), one press at a time, confirmed by the status line; it writes no record until the next turn (recorded). `restart`: `--permission-mode`. | `now`: the `/permissions` picker's preset (`read-only`, `ask`, `approve-for-me`, `full-access`), confirmed by `Permission selection requested: …`; plan mode is the setting `collaboration` (Shift+Tab, confirmed by the status line). Neither writes the configuration (D62). Recorded. | `now`: the Shift+Tab cycle (auto, plan, default, accept edits), one press at a time, confirmed by the status line; it writes no settings (recorded). agy turns auto mode on a few seconds after it starts (after it signed in), which undoes a mode chosen before. `restart`: `--mode` (there is no flag for the default mode). |

## Slash commands (`session.commands@1`)

`Session.commands` lists the commands available, as `SlashCommand`s; changes arrive with `session_updated`. The fields that need a rule:

- `name`: without the slash.
- `input_hint`: a hint for the arguments.
- `source`: `builtin`, `skill`, `user`, `project`, `plugin` or `mcp`. Open enum.
- `interactive`: the command opens a screen in the terminal (a picker). It cannot be run remotely; the feature behind it is reached with `session/set_config` or `session/action`.

`session/command { session, input_id, name, args?, expected_run?, ext? }` runs a command. It is an input like a prompt: it has an `input_id`, a receipt, the same queue rules and the same idempotency. The bridge types `/name args` and Enter; the pending input's text is that line.

- A `name` not in `Session.commands` gives `command_unknown`. An `interactive` command gives `command_interactive`.
- Commands and actions follow the receipt and queue rules of inputs, so they are never typed into the middle of a prompt.
- Running a command is the same for all three agents (verified). It is confirmed by the session record (Claude Code records local commands and their output) or by the screen.

Where the list comes from (Claude Code and Codex recorded):

- Claude Code: built-in commands from a static table per version in the adapter; skills from the skill list in the session record; custom commands from files in the command directories (the adapter names the directories, the product reads the files).
- Codex: built-in commands from a static table of 0.167 (its `/` menu shows no command files; presets live in its configuration behind a picker, D64).
- agy: built-in commands from a static table, taken from its `/` completion menu.

## Agent actions (`session.actions@1`)

Agents have features of their own (a goal, a review, a prompt suggestion, compacting, clearing). Instead of one capability each, there is one mechanism:

- state worth showing goes into `Session.extras` (`AgentExtra`);
- what can be done goes into `Session.actions` (`AgentAction`);
- what it produces is a `card` item ([timeline.md](timeline.md));
- a suggested next prompt is transient status.

The fields that need a rule:

- `AgentExtra.key`: `goal`, or `_<ns>.<x>`. Open. `text` is Markdown. `status` is open, for example `active`, `paused` or `completed` for a goal.
- `AgentAction.id`: a stable id the adapter gives. `kind` is open: `set_goal`, `clear_goal`, `review`, `compact`, `clear`, `_<ns>.<x>`, …. `params` lists the parameters (`text` or `choice`). `available` says whether it can be done now; `unavailable_reason` says why not.

`session/action { session, action, params?, input_id?, ext?, idempotency_key? }` does an action. The answer is `{ input? }`.

- An `action` that does not exist or is not `available` gives `action_unavailable`.
- Most actions type into the agent. Such an action SHOULD carry `input_id`: it is then tracked as an input, and `input` in the answer is its receipt.
- `ext` is allowed only together with `input_id`, because an action that types nothing produces no record; otherwise `invalid_params`.
- Without `input_id`, the answer `{}` comes once the action's step machine is done, or an error names why it stopped.

The suggested next prompt is `SessionStatus.suggestion` (`{ id, text }`, or `null` when cleared). A client takes it by sending it as a prompt.

| Feature | Claude Code | Codex | agy |
| --- | --- | --- | --- |
| Compact, clear (`compact`, `clear`) | `/compact`, `/clear` | `/compact`, `/clear` | `/compact`, `/clear` |
| Goal (`goal`) | `/goal <condition>` and `/goal clear` (`set_goal`, `clear_goal`; recorded) | `/goal <objective>` and `/goal clear` (recorded: the record has the goal and Codex's own context for it, no user message) | None: `/goal` is an unknown command (recorded) |
| Review (`review`, producing `card { kind: "review" }`) | `/review`, which runs the `code-review` skill as a background sub-agent; its result is a `review` card (recorded) | `/review`, then the preset "Review uncommitted changes"; the review runs as a thread of its own, the main record gets its commands and result (recorded) | None: `/review` is an unknown command (recorded) |
| Prompt suggestion | The dim text in the empty input box after a turn, read from the screen (only where the user's setup turns suggestions on, D51) | Not observed | Not observed |
| Local command output (`notice { name: "command_output" }`) | The session record has the output of local commands | Only on screen: `/status` writes nothing to the record (recorded) | Only on screen: `/usage` writes nothing to the record (recorded) |
