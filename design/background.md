# Background in a session: Agent, Task, Monitor, Schedule

Inside a session, the sub-agents an agent starts itself and the things it puts in the background: background commands, a Monitor watching a stream, a Schedule that sends to itself on time. They all belong to this one session, not to a Cove session: the sidebar and home screen give them no row and don't nest by them (README skeleton 7). The layout is the one the maintainer chose on 12-13: "an Agent card in the conversation + open separately" and "a “Background N” row above the composer" ([decisions.md](../docs/decisions.md)). Data and capabilities come only from ABP: `SessionState.subagents` (`item.subagent@1`), `SessionState.background` (`status.background@1`, including `item.monitor@1`, `item.schedule@1`), `Turn.wake` (`session.background_wake@1`), `session/agent_message` (`session.agent_message@1`), `session/background_stop` (`session.background_stop@1`). Nothing is decided by agent name; all differences come from capability cards and fields. Colors, type, sizes only reference names in [foundations.md](foundations.md) and `design/tokens`.

The desktop switches capabilities and sessions in the browser by `?background=claude`, `?background=codex`, `?background=agy` in the [shared samples](fixtures/README.md); interaction receipts come from the samples. On mobile, use `BackgroundPreview` in the SwiftUI debug preview to view the same set of samples.

## 1. Four groups

| Group | Icon | What it is | ABP | Right cell of the list row |
|---|---|---|---|---|
| Agent | Robot | A sub-agent the agent started itself, foreground or background | `SessionState.subagents` (only `depth` 1); a background `subagent` task with the same id merges into this item | Running: time; needs you: summary of that card (§2) |
| Task | Box terminal | Background commands and other background work | `background.tasks` / `ended` where `kind` is `shell`, `task`, `unknown`, or an unrecognized kind | Running: time |
| Monitor | Eye | Watches a stream and wakes the agent when an event arrives | `kind: monitor` | “12 events” |
| Schedule | Alarm clock | Sends a sentence to the agent itself at a time, once or on a cron period | `kind: schedule` | Time of the next trigger |

- **Group names** are written Agent, Task, Monitor, Schedule in both Chinese and English interfaces (like agent names, untranslated; foundations §Languages). Order is fixed; a group with no items doesn't appear. A sub-agent running in the background appears only in the Agent group, not again in Task. Icons see foundations §Icons and marks; same set and size as tool rows.
- **Names come from the agent** (ABP `name`: Claude Code's description, Antigravity's Role, Codex's task_name); duplicate names are listed as they are, with no time or short code added and no renaming; when `name` is empty write `type` (e.g. `general-purpose`); when there's not even a type write “Agent”. Task and Monitor titles take `label`, then `description`, then the command; a Schedule with no title writes the first line of `prompt`. Commands are always monospaced.
- **Status dot** is drawn at the bottom-right of the group icon (`dot`, cut out of the icon by `dot-ring`) only when the item needs you (`wait`) or failed (`err`); running, completed, stopped, and unknown (`unknown`) draw no dot and no cutout. The row writes no status word; use little small text (foundations §Copy).
- **Order within a group**: needs you first, then running (later start on top).
- **Nesting counts only the outermost**: cards in the conversation, the list, and “Background N” include only Agents with `depth` 1 and background items with no `parent`. Inner Agents and background items they start appear only in their Agent's details (§3), where they are still Agent cards and tool rows; when a sub-agent starts another session with `cove create`, the “Created X · agent · device” row also appears only in its details. The dot on the outer card and list row takes the most urgent of itself and all inner items (needs you > failed; running draws no dot), and writes no “+1” count. Inner items that need permission or fail are still pushed (§8), not hidden by the outer one.
- **Only living items are listed**: the list and “Background N” include only what's still running and what needs you; when an item ends (completed, failed, stopped), a sub-Agent ending included, it is removed from the list and no longer counted. Ended Agents are seen on their Agent card in the conversation; ended Tasks, Monitors, Schedules open from the tool row that started them (§5), and failures are still pushed (§8). When ABP marks `incomplete`, items that disappear from the list are not treated as ended: keep listing them until ABP puts them in `ended` or changes their state.

## 2. Agent card in the conversation

- **Position**: at the position of the tool call that started it (`tool_call`, `kind: task`) on the timeline, replacing the original tool row; several started at once give several cards, stacked (`tight` gap). When a turn finishes it is not folded into “Worked for”; like failed and waiting steps, it remains in its original order below “Worked for” (components §6).
- **Look**: the whole card is one row, `card` corner radius, `hair` thin border, no fill; the one whose details are open gets `sel`. From left to right: robot icon (`icon`, with waiting/failed status dot per §1), name (600), `type` (`text3`, omitted when same as the name), the right cell, ›. Desktop type `base`, hover fills `fill`, padding one cell above and below and two at the sides; iPhone name `body` semibold, the rest `subheadline`, card at least 44 high, tap the whole card.
- **The right cell** (one line; when it doesn't fit, truncate this first, the name last, numbers and times never, foundations §Truncation):

| Status | What is written |
|---|---|
| Running | Current step (ABP `current_step`, verb same as the “Working” row, `text2`) + time (ticking, `text3`) |
| Needs you (it or an inner item has an unanswered request) | Summary of that card: the card's category icon + the command or question in one line (command monospaced, phrasing same as components §7 iPhone card summary), dot `wait` |
| Completed | time |
| Failed | time, dot `err`; the reason is in the result section of its details |
| Stopped | “Stopped” (`text3`) |
| Unknown | nothing |

- **Tap the card**: on desktop, open its details in the right panel (§3), tap the same card again or the panel's × to close; on iPhone, push its page. On desktop the card is a button, reachable by Tab, opened with Return / Space. The screen reader reads “Agent, name, state”.
- The card has no stop and no send message: those are in the details.

## 3. Agent details

**Content (same on both)**: its own conversation, laid out per components §6 (bubbles, tool rows, process messages, thinking, worked-for, reply body, history scrolling up), taking only this Agent's entries (ABP `Item.parent` pointing at the call that started it, or its own subsession).

- The first block is the task handed to it, in the style of “Mail”: “↳ main session title” + the task text (the input of the call that started it), the name clickable back to the main session. Its `result` is its answer. On desktop, when the right panel can't find the starting item and the session has earlier history, an earlier page can be loaded at the top. Both columns share this read.
- Inner Agents appear here as Agent cards; tapping one goes one level deeper (on desktop the same panel switches to the inner one, with a ‹ added at the top-left of the top bar back to the outer one; on iPhone another page is pushed).
- It stays viewable after it ends; content is not discarded.

**Bottom**:

- **Can send messages** (the session has `session.agent_message@1` and this Agent is in `SessionState.subagents`): a bottom area, same look as the main session (components §7), placeholder “Reply to “name”” ([states.md §4](states.md#4-placeholders)), no +, no permission and model pills. Sending is 1 `session/agent_message`. Display follows the main session's queue rules: press while it's idle and the message is a bubble (like “Send”); while it's running and ABP answers `queued`, it is a queue row above the composer (clock icon + text), with no × and no “Steer Now” (ABP can't withdraw a message sent to an Agent); once delivered (that `user_message` appears in its conversation) it becomes a bubble and the queue row disappears. When the capability's `while_running` is `reject`, the send button is grey while it runs and the draft is kept. Not sent and rejected are written below the bubble as in the main session (states §1).
- **Can't send messages**: no bottom area, a lock after the name (like a view-only file in the file panel), no reason written.
- **Stop**: when this Agent can be stopped on its own (§6), with a composer the button is to its right, square, in the place of the main session's “Interrupt”; without a composer, one stop icon button to the left of the time in the top bar.
- **This Agent's cards follow the details** (permission, question, form, plan approval all count; answering and failure handling as in the main session): when the request carries `Interaction.subagent`, belongs to this Agent or its inner items, and these details are open and visible, the card is in the details' bottom area (above the composer, as in components §7, §9), and the main session's bottom no longer shows this card; when the details close (×, back, switch to something else) the card returns to the main session's bottom. It is in only one place at a time, answering is still 1 `interaction/respond` with `interaction` and that `occurrence`. When the request doesn't carry `Interaction.subagent` (the agent is read-only by screen and attribution can't be determined), the card stays only at the main session's bottom, doesn't move, and isn't marked on any Agent card.
- A plan approval card prioritizes the plan carried by the request itself; when the body is missing, look only in the conversation that issued the request. While the Agent's start record isn't loaded, don't substitute the main session's or another Agent's plan.
- Drafts and reading position are stored per “session + Agent”, and are still there after switching away and back.

**Desktop**: right panel ([files.md §1](files.md#1-right-panel-desktop), one thing at a time, replacing the plan or the file panel).

- Top bar (height `bar`, `small`): robot icon (with waiting/failed dot, §1) + name (600, truncated at the end) + a lock when read-only; on the right the time and ×.
- On open the focus goes into its composer, or into its conversation when read-only; keys in the composer as in the main session (flows key handling). ⌘. still interrupts the main session (a session-level key targets the session on screen); stop this Agent with its own stop button.
- When the window is too narrow for the main area to keep `content-min`, the panel fills the details area, with ‹ back to the conversation at the top-left (files §1).

**iPhone**: pushes a page, like a normal session page.

- Navigation bar title: robot icon (with waiting/failed dot, §1) + name, with a lock after the name when read-only; the time on the right (stop is at the bottom, see above). Back returns to the main conversation's previous reading position.
- Bottom area, keyboard, and tapping elsewhere to dismiss the keyboard as on the session page (components §7).

## 4. “Background N” and the background list

**Entry (same on both)**: the top row of the bottom area above the composer, a layers icon + “Background N”. With a goal set (components §7), it shares the row with the goal, “Background N” at the right end, and the goal text truncates to give way.

- N is exactly the number of rows in the list: living outermost items, all four groups counted, needs-you included; a background sub-agent counts once. With `incomplete`, use the known count, no “+”.
- When N is 0 this row doesn't appear; ended items then open from the tool row that started them, the wake row, or a push (§5, §7, §8). It also doesn't appear when the bottom area is collapsed to a narrow bar (states §2) or in rewind or fork preview.
- When an item needs you, a `wait` dot at the bottom-right of the icon; other states draw no dot, and failures are told on that item and in the push.
- The screen reader reads “Background, N items”.

**Desktop**: this row is a button (hit height ≥ `hit`, ⌄ at the row end); tapping or Return / Space opens the popover.

- The **popover** grows upward from this row, left edge aligned, looking like the desktop menu ([states.md §7](states.md#7-menus): frosted glass, `pop`, `menu` corner radius), width `reader`, height following content up to half the window, scrolling inside when taller.
- Grouped per §1: the group header is the group icon + group name (`small` 600), with a `hair` line between groups. When the Task group can “Stop All” (§6), a secondary “Stop All” button sits at the right of the group header.
- Row height `row`: icon (with waiting/failed status dot, §1) + name + the right cell + a stop icon button when it can be stopped on its own (`icon-sm`, hit `hit`, always shown) + ›. Hover `fill`. Context menu: “Stop” (when stoppable), “Copy Command” (when there is a command).
- Tap an Agent row: the popover closes and the right panel opens it (§3). Tap the rest: the popover switches to that item's details (§5), with ‹ back to the list at the top-left.
- Keyboard: on open the focus is on the first row, ↑↓ move between rows, Return opens, Tab goes to the running item's stop button; Esc in details returns to the list and puts the focus back on the previous row, in the list closes the popover and returns the focus to “Background N”.
- While open, the list follows live changes (new items appear, ended ones disappear), while the item being viewed stays put: when the focused row ends, the focus drops to the row below (or above when there is none); when the item whose details are open ends, the details stay and show the ended state, and it's gone when going back to the list (flows “Updates that arrive asynchronously don't move focus”).

**iPhone**: tap the whole row (hit ≥ 44) to open the half-screen panel.

- System `.sheet`: `.medium` first, can be pulled to `.large`, with a drag indicator and pull-down to close, navigation bar title “Background”, a close button at the top-right (`xmark`, hit 44).
- An inset-grouped list, one section per group, the section header is the group icon + group name; when the Task group can “Stop All”, a “Stop All” at the right of the section header.
- Row ≥ 44: icon (with waiting/failed status dot, §1) + name + the right cell + ›. When stoppable, swipe left to reveal “Stop” (not red, no full swipe), long press for the system menu “Stop”, “Copy Command”. No permanent stop button on the row.
- Tap an Agent row: the panel closes and the session page pushes its page (§3), back returns to the conversation. Tap the rest: push the details inside the panel (§5), back returns to the list, panel height unchanged.

## 5. Task, Monitor, and Schedule details

On desktop, inside the popover, or a popover of the same kind grown from the wake row or the tool row that started it (no ‹ then); on iPhone, pushed inside the half-screen panel. Top bar: group icon + title (command monospaced, truncated at the end, full text in the content) + × on desktop. One secondary “Stop” button at the bottom (when it can be stopped on its own and hasn't ended; bottom-right on desktop, on iPhone a row button in the last section of the list, not red).

On desktop, opening a Task or Monitor first reads the latest page, displayed in reverse order. When loading more at the top, the earlier page is reversed and joined on top. After scrolling up, the read content is kept; near the bottom it follows new output or events again. When the page token expires, discard the old pages and re-read once from the latest page.

- **Task**: the full command (monospaced, starting with `$`, `fill` background, `card` corner radius, selectable); below it the last segment of output (monospaced, ANSI colors kept, terminal palette, only the bounded tail the hub gives, load more when there is a previous page, never beyond the tail range), growing downward while running, following at the bottom and stopping when scrolled up (like the conversation); when output is unavailable only the `last_line` row, and nothing when neither. The bottom row: running shows the time (ticking); ended shows “Exit code 1 · 0:43” (non-zero exit code in `err`, zero writes only the time without an exit code); stopped shows “Stopped · time”. Same layout as the “Run command” tool row detail (components §6).
- **Monitor**: what it watches (`command` monospaced, else `description`); “N events”; the latest events, one line each: time (`text3`) + text, only the bounded stretch the hub gives, load more when there is a previous page, newest at the bottom, and when earlier ones are unavailable only the last one (`last_event_at`, `last_event_text`); with `expires_at` a row “Expires” + time.
- **Schedule**: the sentence to send (`prompt`, a block on `fill`, like body text); two rows: “Repeat” writes “Once” or the period (product wording, written as in the scheduled task module modules §2; daily, weekday, weekly, and whole-hour intervals use the matching period, untranslatable ones write the raw cron, monospaced), “Next Run” writes the time. No event count or last event (those are the Monitor's). A one-time schedule ends when due and moves to ended.
- Times, dates, and durations use the system formats (foundations §Languages) and are never truncated.

**The tool row that started it**: the row of a background-start command, Monitor, or Schedule (ABP `tool_call.background`, or an item whose `tool_call` points at this row), when tapped, doesn't expand in place but opens that item's details; the right cell follows this item's current state (running time, exit code, “Stopped”). When the item is no longer in the list ABP gives, it expands in place like a normal tool row.

## 6. Stopping

- **Buttons follow the capability only**: solo stop exists only when the session's `session.background_stop@1` `per_task` lists this item's kind (`subagent`, `shell`, `monitor`, `schedule`) and this item can be stopped now (background item `stoppable: true`; Agent running). “Stop All” exists only when `stop_all: true` and the Task group has a running command; it stops only background commands, not Agents, Monitors, Schedules. Otherwise there is no “Stop All”. No judgments by agent name.
- Measured on the three when this was written (the capabilities declared by the adapters prevail): Claude Code's Agent, Task, Monitor each stop separately; Codex's Task has only “Stop All”, its Agent none; Antigravity's Task stops separately, its Agent none.
- What can't be stopped is not shown as a greyed button; to stop it, use the session's “Interrupt” (stopping the main agent as well, components §7).
- No confirmation (states §6: stopping is not confirmed). Pressing sends 1 `session/background_stop` (solo with this item's id, stop all with `all: true`), the row and the details write “Stopping” (`text2`), and the button is unavailable; only when this item turns `cancelled` in the ABP state is it removed from the list (with its details open, write “Stopped”), and if it ends by itself meanwhile, write its own result. After “Stop All” is pressed, the group header writes “Stopping”, and each row changes to its own result. Rejections are written on the row that initiated them (states §1), error names mapping to `errors` in `design/strings`: `unknown_task` → `unknownTask`, `task_not_stoppable` → `taskNotStoppable`, `invalid_target` (can't tell which item, e.g. several look alike in the native list) → `stopInvalidTarget`, `capability_missing` → `stopAllUnavailable`; for the rest write `cannotStop`, and put the error name in “Details”. No other error may be written as “ended or can't be stopped on its own”.

## 7. The wake turn

- When a turn has ABP `Turn.wake` (the session has `session.background_wake@1`; the turn began without a user message: a Task ended, a Monitor had an event, a Schedule came due, an Agent ended), draw a row at the top of this turn, in the place of where your message used to be: the group icon (`icon-sm`) + what happened, `text2`, `small` on desktop and `subheadline` on iPhone, no bubble, left-aligned to the reply, with `reply-gap` down to the reply. When “Worked for” is collapsed this row is not folded.
- Wording (`background.wake` table): the title or name in quotes, followed by the result: “`bun test`” finished, “`bun test`” failed, “CI #482” has a new event, “Daily check” is due, “Review changes” finished, “Review changes” failed. When the source (`wake.task`, `wake.agent`) can't be found, write the text of this turn's `background_event`.
- Tapping this row opens that item: an Agent opens its details (§3); the rest on desktop grow a popover from this row that is directly that item's details, on iPhone open the half-screen panel and push that item's details. When the source can't be found the row is not tappable (on desktop not a button, no pointing hand).
- Not drawn: turns without `Turn.wake` (the agent can't wake, e.g. Codex: only cards and the list update); notifications arriving while the agent is in a turn (other `background_event`s in the same turn) start no row and only update cards and the list; endings that never reached the agent also only update.

## 8. Push and dots in the list

- **Only failures and needs-you are pushed**: a background item failing (Task exiting non-zero or `failed`, Agent, Monitor, Schedule `failed`) pushes one error-type notification, title as for session notifications (“Session · device”), body ““title” failed”. An Agent (inner ones included) needing permission or asking a question is the session's request and is pushed as the existing needs-action notification. Completed, stopped, Monitor events, Schedule due times are not pushed. The switches reuse “Errors” and “Needs Action” in settings “Notifications” (modules §3), no new switches.
- **Tapping a hub notification** first opens the session in the corresponding domain. When it carries `background.root_agent` and the outermost Agent can be found by id, desktop opens it in the right panel and iPhone pushes its details. When there's no locator or the target doesn't exist, only the session is opened. The notification title is for reading only.
- **Session dots in the sidebar and home screen** (README skeleton 3): when the foreground is idle and background items haven't ended, draw as “running”; an Agent that needs you makes it “needs action”; a failed background item doesn't turn the session red (the failure is told only on that item and in the push).

## 9. SwiftUI

The main session, the pushed Agent page, and the background panel share one session subscription. The main session and the Agent page select cards by the currently visible Agent id, sharing the in-flight answering state and failure message. An answer the hub has already confirmed can't be submitted again before the card-removal event arrives.

- Agent card: a `Button` wrapping the hand-drawn row, one shared ButtonStyle (motion rule 9), `.accessibilityElement(children: .combine)`; Agent page: the same `NavigationStack` push, `ScrollView` + `LazyVStack`, and `.safeAreaInset(edge: .bottom)` bottom area as the session page.
- Background panel: `.sheet` + `.presentationDetents([.medium, .large])` + `.presentationDragIndicator(.visible)`, inside it `NavigationStack` + `List` (`.insetGrouped`), `Section` headers use `Label`; rows use `.swipeActions(edge: .trailing, allowsFullSwipe: false)` and `.contextMenu`.
- Ticking times use `TimelineView`; times and durations use `Date.FormatStyle`, `Duration.FormatStyle`.
- Icons: SF Symbols `apple.terminal`, `eye`, `alarm`, `square.3.layers.3d`; there is no robot in SF Symbols, so bring a vector into the Asset Catalog (foundations §Icons and marks).
