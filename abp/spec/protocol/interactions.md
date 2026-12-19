# Interactions

A cancelled interaction may carry `resolution.cancel_reason`. `interrupted` means an interrupt settled the card, `session_closed` means the session ended, `host_removed` means its host was removed, and `turn_ended` covers other turn endings. Readers show a generic cancellation for absent or unrecognized values. Adapters that cancel an open card on an observed turn end record the cause in their decoded results. `resolution.by` still identifies the route and `default` records whether anybody answered.

An interaction is something the agent stops and waits on until someone answers: a permission to run a tool call, a question, a plan to approve, a form, another dialog on screen, a sign-in. Interactions are part of the core protocol and are **always visible** to every client. Whether a client can **answer** one depends on the session's capabilities; one that cannot be answered from a client is still shown, marked "answer at the terminal". Several clients and the person at the terminal may answer the same interaction at once: the first answer wins, every client sees how it ended, and an answer meant for an earlier showing never settles a newer one. This document covers the `Interaction` object, `interaction/respond`, timeouts, stale answers, several clients and the terminal, how each agent's terminal form shows and answers interactions, view-only interactions, held permission hooks, approving with edited input and handing an interaction back to the terminal.

Related: [wire.md](wire.md) · [sessions.md](sessions.md) · [timeline.md](timeline.md) · [sync.md](sync.md) · [input.md](input.md) · [terminal.md](terminal.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## Types

The types are zod schemas in `packages/protocol/src/interaction.ts`, except where noted; their JSON Schema is in [`schema/`](../../schema/).

| Type | What it is |
| --- | --- |
| `Interaction` | Something the agent waits on |
| `InteractionSubject` | What an interaction asks to approve |
| `InteractionOption` | One choice of a permission, plan approval or dialog |
| `Question`, `Answer` | One question of a `question` interaction, and its answer |
| `FormField` | One field of a `form` interaction |
| `Resolution` | How an interaction was settled |
| `RespondParams`, `RespondResult` | Parameters and result of `interaction/respond` (`packages/protocol/src/methods.ts`) |
| `AnswerParams` | Parameters of the `interaction.*@1` answer capabilities (`packages/protocol/src/cards.ts`) |

Interactions arrive as `interaction_opened` and `interaction_updated` events ([timeline.md](timeline.md#events)), in snapshots and in history pages ([sync.md](sync.md)). A snapshot always holds every interaction that still waits for an answer.

| Method | Capability | Result |
| --- | --- | --- |
| `interaction/respond` | by kind, see [Kinds](#kinds) | `RespondResult` |
| `interaction/approve_edited` | [`interaction.edit_input@1`](../capabilities/interaction.edit_input@1.yaml) | `RespondResult` |
| `interaction/release` | [`interaction.release@1`](../capabilities/interaction.release@1.yaml) | `{}` |

## The `Interaction` object

The decoder supplies an interaction; the bridge owns its `occurrence`, `rev` and `answerable`. The fields that need a rule:

- `id`: given by the decoder.
- `occurrence`: a token for this showing of the interaction. It changes whenever the interaction is shown again, its options change, or the way to answer it changes ([Stale answers](#stale-answers)). Every answer carries the occurrence it answers.
- `rev`: from 1, one up per change. A client keeps the copy with the higher `rev`.
- `turn`: the turn it belongs to.
- `title`: one line ("Allow running a command?"). `prompt`: what is asked; also the fallback text.
- `tool_call`: the tool call item the interaction approves.
- `subject`: what to approve: the native `tool` name, its `kind`, a one-line `summary` (the command, path or URL), the `input` to approve (it may be cut short, and the adapter masks sensitive fields), the `diff` of a file change when known, the `plan` text for plan approval (Markdown), the agent's `reason` for asking, and a `warning`.
- `options` (permission, plan approval, dialog), `questions` (question), `fields` (form): what can be answered.
- `answerable`: where it can be answered from now, `client` and `terminal` (open enum). Empty: it can only be looked at. Without `client`, a client shows "answer at the terminal" and no buttons.
- `expires_at`, `on_expire`: when the agent itself stops waiting (a countdown read from the screen, for example) and what it then does (`deny`, `allow`, `ask_terminal`, `unknown`; open). **For display only.**
- `person_only`: the agent wants a person to answer, not automation or another agent. ABP does not know who answers and does not check it; a product may.
- `subagent` identifies the requesting child by its [session index id](sessions.md#sub-agent-index), with optional display name. Nested approvals remain one parent-session interaction with the same id and occurrence wherever they are shown.
- `resolution`: how it was settled ([below](#resolution)).
- `source`: where it came from, as for items: the decoder, its version, the channel, the raw records it rests on.

For permissions, [`interaction.permission@1`](../capabilities/interaction.permission@1.yaml) can report `subagent_source`. With `hook`, use the permission hook's `agent_id` (Claude Code and Codex). With `screen_only` (agy has no permission hook), set `subagent` only when the displayed request can be tied to one child. Never infer ownership from a shared name, focus or the most recent tool call. Without reliable evidence, omit `subagent` and keep the request visible in the parent. The field's absence gives no basis for child-specific notifications. Answering still depends on `answerable` and the current occurrence.

### Kinds

| Kind | What the agent waits for | Answered with |
| --- | --- | --- |
| `permission` | Whether a tool call may run | [`interaction.permission@1`](../capabilities/interaction.permission@1.yaml) |
| `question` | An answer: single choice, multiple choice, free text, several questions | [`interaction.question@1`](../capabilities/interaction.question@1.yaml) |
| `plan_approval` | Approval of a plan, to leave plan mode | [`interaction.plan_approval@1`](../capabilities/interaction.plan_approval@1.yaml) |
| `form` | A structured form (MCP elicitation requests and the like) | [`interaction.form@1`](../capabilities/interaction.form@1.yaml) |
| `dialog` | Another dialog on screen: trust a folder, review hooks, an update notice, … | [`interaction.dialog@1`](../capabilities/interaction.dialog@1.yaml) |
| `auth` | Signing in | no capability: view-only |

The kind is an open enum; the fallback is `dialog`. For a kind it does not know, a client shows the `prompt` and the option labels; when it cannot answer, it says to answer at the terminal. A kind without an answer capability gives `capability_missing` to `interaction/respond`.

### States

| State | Meaning |
| --- | --- |
| `pending` | Waiting for an answer. |
| `resolving` | An answer arrived and is being handed to the agent. |
| `resolved` | Settled. |
| `cancelled` | Withdrawn: the turn was interrupted, the agent stopped waiting, the session ended, or it was dismissed at the terminal. |
| `expired` | The agent's own wait ran out. |

The enum is open. `pending` and `resolving` are open states; any other value, known or not, means the interaction is over. **An interaction that is over never becomes `pending` again** (invariant 2 in [overview.md](../overview.md#invariants)).

When a turn ends, the bridge cancels its open interactions with one exception. On normal completion (`completed`), including later updates to that completed turn, keep an interaction open if `Interaction.subagent.id` identifies a `running` child in the [session index](sessions.md#sub-agent-index). The interaction keeps its original turn, id and occurrence. This also covers requests that first appear after the parent turn completed.

An answer or the child's own call result settles the request as usual. When the child completes, fails or is cancelled, withdraw any of its requests still open, even if the parent turn ended earlier. Cancelling the child also ends its running foreground calls. Its independent background tasks keep their own lifetimes. An [interrupt](input.md#interrupt-sessioninterrupt1) still cancels the interrupted turn's open interactions, and closing the session cancels all remaining open interactions.

### Options, questions and fields

- `InteractionOption.id` is derived from the option's normalized text, so the same option keeps its id when shown again. `label` is the text as shown. An option an adapter adds to the agent's own (telling the agent what to change where its UI takes no text there) has a label of the adapter's, and its id is derived from that label the same way.
- `InteractionOption.kind`: `allow_once`, `allow_session`, `allow_always`, `deny`, `deny_always`, `cancel` (some agents also interrupt the turn; `description` says so), `other`. Open enum; the fallback is `other`. **An unknown kind is never taken as approval.**
- `persists`: choosing the option writes the user's or the project's configuration. A client MUST tell the user so, and send `allow_persist: true` only after the user confirmed.
- `requires_text`: choosing the option needs a text in `reason` (for example what to change in a plan).
- `next_mode`: for plan approval, the permission mode the agent enters after approving.
- `Question.mode`: `single`, `multi` or `text`. Open enum; the fallback is `text`. `allow_other` allows text besides the options. `required` defaults to true. `secret` answers are not echoed.
- `FormField.type`: `string`, `number`, `integer`, `boolean`, `choice`, `multi_choice`. Open enum; the fallback is `string`. `min` and `max` bound a number, or the length of a string or of a selection. `format` (`email`, `uri`, `date`, `date-time`; open) is a hint for strings. `secret` values are not echoed.

### Resolution

- `outcome`: `allowed`, `denied`, `answered`, `cancelled` or `unknown`. Open enum; the fallback is `unknown`.
- `option`, `answers`, `values`, `reason`: what was chosen or written.
- `by.route`: where the decision came from: `client`, `terminal`, `agent`, `timeout` or `unknown`. Who it was is the product's business, in `ext`.
- `default`: nobody answered. It is a fallback, not a person's decision, and is never recorded as a refusal.
- `edited`: approved with edited parameters (`interaction/approve_edited`).
- `ext`: the `ext` of the answer that settled it, verbatim. It is kept when the agent's record corrects the resolution.

For a client response to a question or form, the bridge gives `answered` for `accept` (the default), `denied` for `decline` and `cancelled` for `cancel`. For options, `allow_*` gives `allowed`, `deny*` gives `denied`, `cancel` gives `cancelled` and any other kind gives `answered`. The method `interaction/approve_edited` gives `allowed`.

## Answering: `interaction/respond`

Parameters (`RespondParams`):

- `interaction`, `occurrence`: the interaction and the showing the client saw.
- `option`: for permissions, plan approvals and dialogs, the option id.
- `action` applies to the whole question set or form. Use `accept` (default) to submit, `decline` to refuse or `cancel` to cancel.
- For questions, `accept` takes one `Answer` per question in `answers`, with the chosen option ids and, where allowed, `text`. Where `interaction.question@1` declares `skip_questions`, `answers` may leave questions out: they are skipped, as at the terminal, and at least one answer is needed. Omit `answers` entirely to decline or cancel the set.
- For forms, `values` contains values by field id.
- `reason`: a reason for a refusal, or feedback on a plan (below). It reaches the agent only where the capability's parameter `accepts_reason` is true, or with an option that `requires_text`; otherwise it is dropped.
- `allow_persist`: the user confirmed an option that writes configuration.
- `ext`: becomes `resolution.ext`. `idempotency_key`: see [input.md](input.md#idempotency-keys).

**A refusal's reason and plan feedback** are two different things:

- A permission refusal's reason goes **with** the refusal, inside the turn: the agent reads it as the answer about the call it asked to make and goes on in the same turn (a held hook's deny). `interaction.permission@1` declares it with `accepts_reason`. A message sent after the refusal would start a new turn and set the agent working instead; an adapter that can only do that declares `accepts_reason: false`.
- Plan feedback asks the agent to change its plan: in plan mode, "not approved, change this" starts a new turn in which the agent revises the plan. It belongs to an option, the one that `requires_text`; `interaction.plan_approval@1` has no `accepts_reason`, and a `reason` with any other option is dropped. Where the agent's dialog takes the text, the option is the dialog's own (Claude Code's option 3, the text typed after it). Where its UI takes none, the agent's own refusal stays an option without text, and the adapter adds one of its own next to it that `requires_text`: the same keys, then the feedback as the next message once the agent is free (Codex's "Tell Codex what to change" next to "No, stay in Plan mode", agy's "Tell agy what to change" next to `n`). A client can so reject a plan with or without feedback.
- A message the bridge sends for a client's answer is the client's (`origin: client`): the answer's step machine says it sent it (`sentAsMessage`), the bridge stores the text with the answer (`answered` with `text`, [adapter.md](../adapter.md#raw-records)), and the decoder matches that text at its position in [terminal write order](input.md#delivery-and-idempotency).

The answer is a `RespondResult`: the resolution that took effect.

**Checks, in order**. Nothing changes when one fails.

1. The session offers the capability for the interaction's kind; otherwise `capability_missing`.
2. The interaction is not `resolving`; otherwise `interaction_resolving` with `retryable: true`.
3. The interaction is not over; otherwise `already_resolved`, with the resolution that took effect in `data.current`.
4. `occurrence` is the current one; otherwise `stale_request`.
5. `answerable` includes `client`; otherwise `capability_missing`.
6. The answer is valid; otherwise `invalid_params`, or `persist_not_confirmed`:
   - an `option` is one of `options`; a `persists` option needs `allow_persist: true` (else `persist_not_confirmed`); a `requires_text` option needs a non-empty `reason`;
   - when accepting a question set, every question has exactly one answer; where `interaction.question@1` declares `skip_questions`, answers may leave questions out, but at least one is answered and none twice or unknown. Chosen options belong to that question and a `single` question has at most one. Only `text` questions or those with `allow_other` take text. A `required` question cannot be empty.
   - when declining or cancelling a question set, `answers` is absent. Even an empty array gives `invalid_params`.
   - with `action: "accept"`, every `required` field has a value, and every value fits its field's type, choices, `min` and `max`.
7. `ext` is at most `max_ext_bytes`; otherwise `invalid_params`.

**First answer wins.** The bridge handles a session's requests one at a time.

- The first valid answer moves the interaction from `pending` to `resolving` and hands the answer to the step machine, which replies to a held hook or presses keys.
- An answer that arrives while it is `resolving` gets `interaction_resolving`. The client shows "being handled" and waits for `interaction_updated`.
- An answer that arrives after it is settled gets `already_resolved` with the resolution in `data.current`. The client shows "answered elsewhere".
- When the step machine succeeds, the interaction is `resolved` with `by.route: "client"`. The answer and its `ext` are stored as an `input` raw record, so decoding again settles the interaction the same way.
- When the step machine fails (the dialog is gone, it timed out), the interaction goes back to `pending` with a new `occurrence` if the dialog is still on screen or the hook is still held; otherwise it is `cancelled` with `default: true`. The client that answered gets the error (`dialog_gone`, `timed_out`, …).

When declining or cancelling a question, the adapter must have a way to dismiss it. A terminal route presses Escape as the agent's terminal dismisses the set: once where Escape closes the whole set, once per remaining question where it skips one question at a time. Before each key it verifies the live question and its choices; it waits for the picker to close. A different picker gives `dialog_gone`. If the adapter detects an active local write-in on the matching picker, it returns `input_draft`. Neither sends keys. If dismissal would require interrupting the turn, return `capability_missing`.

**The agent's record wins.** The bridge first records the answer it sent. When the agent's authoritative record (the decision in its session record, the tool result) later shows a different result, for example because the person at the terminal pressed "deny" just before the hook reply, the bridge corrects `resolution` with `rev` + 1. The interaction stays over; it never goes back to `pending`.

**Every client sees the ending.** Every resolution goes to every subscriber as `interaction_updated`, so the card turns into a receipt on every client at once ("allowed at the terminal", "denied on another device").

Approving with edited parameters is not part of this method: it has its own method, [`interaction/approve_edited`](#approving-with-edited-input-interactionedit_input1). An answer that was given cannot be taken back.

```json
{
  "jsonrpc": "2.0",
  "id": 31,
  "method": "interaction/respond",
  "params": {
    "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d",
    "interaction": "perm-toolu-4411",
    "occurrence": "perm-toolu-4411#2",
    "option": "allow-once",
    "ext": { "_atrium": { "device": "phone" } }
  }
}
```

A second client answered a moment later:

```json
{
  "jsonrpc": "2.0",
  "id": 9,
  "error": {
    "code": -32010,
    "message": "already settled",
    "data": {
      "name": "already_resolved",
      "current": {
        "outcome": "allowed",
        "option": "allow-once",
        "by": { "route": "client" },
        "at": "2026-12-01T09:20:41.512Z",
        "ext": { "_atrium": { "device": "phone" } }
      }
    }
  }
}
```

## Timeouts and default decisions

- ABP **never decides for the user**. It never denies and never approves on its own.
- `expires_at` and `on_expire` only tell the user when the agent itself stops waiting, and what it does then.
- An ending caused by nobody answering is recorded with `outcome: "unknown"` or `"cancelled"` and `default: true`. It is never recorded as "the user denied".
- When the agent process exits, its open interactions become `cancelled` with `by.route: "agent"` and `default: true`.

## Stale answers

An answer meant for one showing must never settle another.

- Each showing of an interaction gets its own `occurrence`. A hook request is one showing. A dialog on screen gets a new occurrence when its options change; option ids come from the normalized option text, which ignores whitespace, colors, the cursor and spinner characters.
- The occurrence also changes when the way to answer changes. When the hold expires, the bridge gives the interaction a new `occurrence` and sends `interaction_updated`. A permission can take new options from the screen. A Claude Code question keeps the hook's full list of questions and options for matching against the active tab.
- After a bridge restart, held hooks are gone, and every open interaction gets a new occurrence.
- An answer with an occurrence that is not the current one is refused with `stale_request`. No key is pressed and no hook is answered.
- Before it presses keys, the step machine reads the screen again to make sure the same dialog is still there; otherwise it stops with `dialog_gone`.

## Several clients and the terminal

- The person at the terminal and any number of clients may answer the same interaction at once. The first answer wins.
- When the terminal answers first, the bridge sees it on the screen, in a hook or in the session record. It records `by.route: "terminal"` and answers a held hook with "no decision"; a client's late answer gets `already_resolved`.
- Some options write the user's or the project's configuration and are marked `persists`: Claude Code's "don't ask again", Codex's `p`, agy's option 3, and "trust" in a trust-folder dialog. A client MUST state this clearly and send `allow_persist: true` only after the user confirmed; without it the answer is `persist_not_confirmed`. Adapters MUST mark every such option.

## How each agent's terminal form shows and answers them

| Kind | Claude Code | Codex | agy |
| --- | --- | --- | --- |
| `permission` | Found by the `PermissionRequest` hook (tool name and input; it carries no tool use id, so the decoder takes the `PreToolUse` call just before it with the same tool and input), OSC 7501 `blocked kind=permission` and the screen (the options shown). Answered at the terminal: settled by the result line's `permissionDecision` (an instruction added to "Yes" with Tab is its `reason`), a rejected call, or `PostToolUse`. Answered by replying allow or deny to the held hook (the dialog is visible at the same time and goes away once the hook answers; a deny carries the reason and, unlike `No` on screen, does not interrupt the turn), or by number keys; options that change more than this call ("always allow", "switch to auto mode") are always pressed on the dialog. Recorded. | Found by the `PermissionRequest` hook (it runs **before** the dialog appears; it carries no tool use id, so the decoder takes the `PreToolUse` call just before it with the same command), OSC 7501 and the screen (the options shown, with their hot keys); not in the session record. Answered by keys on the dialog, after checking it asks about the same command: `y` once, `p` saves a rule (`persists`), Esc says no and interrupts the turn (kind `deny`; a reason cannot reach Codex, `accepts_reason: false`). Settled at the terminal by `PostToolUse` (allowed) or the `Interrupt` hook (denied; cancelled with the turn when a client interrupted). Not held (D61). Recorded. | Found by OSC 7501 `blocked kind=permission` (`Approve Bash: <command>`) and the screen (`Requesting permission for:`, the options); there is no permission hook, and it is not in the session record. The call is the one the `PreToolUse` hook announced last. Answered by the option's number on the dialog, after checking it asks about the same command: `1` once, `2` for this conversation, `3` saves a rule to the user's settings (`persists`), `4` says no and interrupts the turn; the dialog takes no reason (`accepts_reason: false`). Settled at the terminal by what agy does next: the call runs (OSC `working`, `PostToolUse`, its result) or the turn is interrupted (OSC `idle`). Recorded. |
| `question` | Found by the `PermissionRequest` hook for `AskUserQuestion` (questions, options, the multi-select flag) and OSC 7501 `kind=question`. For either `decline` or `cancel`, verify the active Ask picker and press Escape once, even with a held hook. When the picker closes, the bridge ends any held request with no decision or message. For an answer, the held hook gets an allow reply with the original questions and `answers` by question text. Labels are joined with `, `. Without an open hook the adapter matches the live picker before typing a single choice, toggling checkboxes or entering a single-choice write-in. With several questions it verifies each tab and the final review (`Color: Red`, one row per question). A skipped question is left out of the hook's answers; on screen it is passed with → and must read `Not answered` on the review before `Submit answers`. A terminal answer comes from the result line's `answers`. | Escape interrupts the turn, so dismissal gives `capability_missing`. The plan-mode picker is found by the `request_user_input` call in the session record (questions, options; every question is single choice and takes free text as the last option's notes), OSC 7501 `kind=question` and the screen. Answered by keys only: per question its option's row and Enter, or the last option, Tab and the text (recorded: one question; two questions, the second in free text). Settled by the call's output (`{"answers": {"<question id>": {"answers": ["<label>", "user_note: …"]}}}`). | Found by the `ask_question` call (questions, options, `is_multi_select`), OSC 7501 `kind=question` and the screen, which shows one question at a time (`Question 1/2`, numbered options, `Write-in...` last). Answered by keys: a choice's number (agy goes on to the next question, or submits after the last); several choices by their numbers (each toggles its box), then → or Enter after the last question; free text as `Write-in...`, the text, Enter. The result records the answers (`A1: Blue`, `A2: Apple, Plum`). Escape skips the question on screen (`esc Skip` above `esc to cancel`) and shows the next one; skipping the last submits the set. A question without an answer gets that Escape, and a dismissal gets one Escape per remaining question, each after checking the question shown. |
| `plan_approval` | Found by OSC 7501 `blocked kind=permission` (its message is plan approval), the screen and the plan file in the session record. Not held. Answered by keys: options 1 and 2 also choose the next mode (`next_mode`); option 3 takes feedback text, pasted after it and submitted with Enter (`requires_text`). Recorded. Answered at the terminal (recorded): the mode the agent runs in afterwards (`PostToolUse`'s `permission_mode`) tells option 1 from 2; option 3 rejects the call with the feedback in the result. The plan is also a `plan_document` item. | The plan is a `Plan` item (a `plan_document`); the menu "Implement this plan?" shows on screen after the turn ended (no OSC `blocked`), so the interaction comes from the screen, in a turn of its own. Answered by keys (the option's row, Enter): "Yes, implement this plan" (`next_mode: default`; Codex then sends "Implement the plan." itself), "Yes, clear context and implement", "No, stay in Plan mode"; next to it an option of ABP's own, "Tell Codex what to change" (`requires_text`: the same row, then the feedback as the next message, the client's). Recorded. | The plan is a file agy writes for review (a `write_file` call with `ArtifactMetadata.RequestFeedback`; a `plan_document` item). After the turn, OSC 7501 `blocked kind=permission` (`Approve plan`) and the screen (`N artifact · /artifact to review`) say it waits; it gets a turn of its own. Answered in the review panel `/artifact` opens (`Action required`): `y` approves, `n` rejects; agy then sends `[Approved] <file>` or `[Rejected] <file>` as a message, which settles it at the terminal too. The panel takes no text: next to Approve and Reject, an option of ABP's own, "Tell agy what to change" (`requires_text`), is `n`, then the feedback as the next message once agy is free, the client's; agy revises the plan in that turn. After carrying out a plan agy may ask to review a walkthrough the same way. Recorded. |
| `form` | The `Elicitation` hook: found through it (fields from its schema), settled by `ElicitationResult`. The hook runs before the form appears, so it is not held (holding it would hide the form at the terminal): the values are typed into the form on screen, one field after the other (↓), then Accept. String and number fields; others at the terminal. Recorded. | An MCP request shows as yes or no without its fields (an MCP tool call is first approved like a permission); shown as a `form` with those options and no fields, answered at the terminal (recorded). Not declared. | agy cancels an MCP server's form request itself (the tool gets `{"action":"cancel"}`) and shows nothing: not declared. Recorded. |
| `dialog` | The screen: trust a folder (a startup screen in the way; its "trust" option `persists`), update notices. Answered by keys (↑/↓ and Enter); settled with the option last selected when it leaves the screen, or by the client's answer (recorded). | The screen: trust a folder, review hooks (both startup screens in the way; their "trust" options `persist`). Answered by keys (the option's row, Enter); recorded for the trust dialog. | The screen: trust a folder (a startup screen in the way; "Yes, I trust this folder" `persists`), and in a new home the color scheme and the terms page, whose box to share interaction data is checked by default (its one option clears it, then accepts). Answered by keys (the arrows from the selected row, Enter). Signing in (OSC 7501 `kind=auth`) needs a browser and is left to the terminal. Recorded (the trust dialog). |

## View-only interactions

An interaction that cannot be answered from a client is still sent, with `answerable: ["terminal"]` or `[]`. That happens when:

- the session lacks the answer capability for the kind;
- the screen is not recognized;
- the session is an external, read-only one;
- a question goes beyond what `interaction.question@1` declares: its parameters `multi_select`, `multi_question` and `free_text` turn true only once the recorded scenario passes, and other questions can only be answered at the terminal. `skip_questions` does not limit which questions a client answers, only whether an answer may leave some out.

A client shows "answer at the terminal" and no buttons.

The bridge computes `answerable`. It contains `client` when the session offers the answer capability for the kind, the interaction was not released, and, when the only way that capability answers is a held hook, a hook is held for it right now. It contains `terminal` when the session runs in a terminal the bridge carries.

## Held permission hooks

A held hook is a hook request the bridge does not answer at once, so that a client can answer it. Only the main agent of Claude Code is held, with its global permission hook.

- Claude Code's `PermissionRequest` is an `http` hook that reaches the bridge directly, with no relay process in between. There are therefore two budgets, both adapter data: **the hold budget is shorter than the hook entry's timeout**. For Claude Code 2.1.322: hold 570 seconds, entry timeout 600 seconds.
- Claude Code runs the hook and its dialog side by side, so the local dialog stays usable while the hook is held. Its ordinary permission dialog has no countdown; only its built-in safety check blocks after 2 minutes, and then Claude Code decides on its own.
- "No decision" is a 2xx reply with an empty body. Verified: the request succeeds without a decision, and the dialog appears as usual.
- The recordings cover three uses of `PermissionRequest`. An ordinary permission request is held. A held `AskUserQuestion` can receive the submitted answers. `ExitPlanMode` gets "no decision" immediately and plan approval uses keys on screen (approving through the hook would need a mode switch in the reply, which is not verified).
- When the budget runs out, the hook connection breaks, or the product shuts down, the bridge replies "no decision". A pending permission or question gets a new `occurrence`. With a writable terminal and screen, `answerable` still includes `client` and `terminal`.
- Each held request has one record with the states `open → answering → answered | closed`. Only the step out of `open` may write a decision.
- After replying allow, the bridge keeps watching the screen: Claude Code's own safety check may ignore the hook's approval. A dialog still on screen is a new showing.
- A sub-agent's permission requests are not held: while one is held, its dialog would not appear locally.
- A reply never carries rule updates ("always allow …"). One answer covers this one request.
- Codex's permission hook runs before its dialog, so holding it would shut the local user out; it is not held by default. agy has no such hook.
- The bridge setting `permission_hold` (default `on`) turns holding off. Then the hook route does not exist, and capabilities that rest on it (`hook_hold:` requirements) are not offered.

## Approving with edited input (`interaction.edit_input@1`)

`interaction/approve_edited { session, interaction, occurrence, edited_input, ext?, idempotency_key? }` approves a permission with changed tool parameters. `edited_input` is the whole edited input. The answer is a `RespondResult` whose resolution has `outcome: "allowed"` and `edited: true`.

- It is a method of its own, not a field of `interaction/respond`: a bridge that ignored such a field would approve the original input ([overview.md](../overview.md#unknown-fields-and-values)).
- It works only on `permission` interactions; another kind gives `invalid_params`.
- The rules of `interaction/respond` apply: first answer wins, `occurrence`, correction by the agent's record.

| Agent | |
| --- | --- |
| Claude Code | Reply allow with the edited input to the held hook (`updatedInput` replaces the tool's input; recorded). Tab in the dialog only adds an instruction to "Yes"; it does not edit the input. |
| Codex | No way to edit parameters was found. Not declared. |
| agy | Only `PreToolUse` can change parameters, but it fails closed and cannot be held for a person. Not declared. |

## Handing back to the terminal (`interaction.release@1`)

`interaction/release { session, interaction, occurrence }` hands an interaction back to the terminal. The answer is `{}`.

- A held hook is answered "no decision" at once.
- `answerable` becomes `["terminal"]` for every client, for this occurrence.
- An interaction that is over gives `already_resolved`; another occurrence gives `stale_request`.
- The user calls it to handle the interaction at the computer, or to stop the phone from asking. A product can use it to stop notifying other devices.
- It is bridge logic for every agent: Claude Code's held hook is released; for Codex and agy, which answer by keys anyway, only `answerable` changes.
