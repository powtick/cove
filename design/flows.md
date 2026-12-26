# Flows

Each writes: entry → on-screen target → action → what is finally seen (including how many requests are sent and to whom) → where it returns. Touch, pointer, and hardware keyboard differences are written separately.

## Key handling

Look first at where the focus is, then whether there is a hardware keyboard. This table takes precedence over any shortcut.

| Focus in | Digits 1–9 | Return | esc |
|---|---|---|---|
| A question card (opening a session with a question card puts the focus on the first item) | Select item N (only 1–9, no more than the number of options) | Select the focused item (Space same as Return: the row is itself a button) | Back to the body |
| A permission card (opening a session with a permission card puts the focus on “Allow once”) | Select item N | Press the focused button (Space same as Return) | Cancel the in-place write-to-config confirmation if it's open, otherwise deny |
| A form card's field (the focus is on the first field) | Type characters | Submit when “Submit” is available, nothing when not | Back to the body |
| The search field | Type characters | Enter the list, the search term kept | Clear the term first if there is one, press again to enter the list (leaving while empty collapses it) |
| The session body (not typing, a card on screen) | Question card: select item N | — | — |
| A row inside a card (↑↓ cycle between options, wrapping at the ends) | Select item N | Select this row | Same as the card it's in |
| The session list (the list has keyboard focus) | — | Open the session at the cursor; Pinned, a domain, a device, a repository, a worktree, and “Archive N” fold / unfold (↑↓ move only the cursor, → ← unfold / fold and step in or climb, ⌥↑ ⌥↓ reorder, components §1) | Cancels a drag in progress; otherwise no response, goes to the window (collapse the covering sidebar, single-column back) |
| The in-place rename field (a session row or the title) | Type characters | Save and return to the list | Restore the old name |
| Other buttons (toolbar, menu items, settings rows) | — | Press this button | Close the current overlay |
| The command table open above the composer (↑↓ select) | Type characters | Select the current command (Tab same), interactive commands go through the config menu or a hint to use the terminal | Collapse only the table, the draft unchanged |
| The `@` candidate table open above the composer (↑↓ select) | Type characters | Fill in the current item (Tab same) | Collapse only the table, the draft unchanged |
| The composer, hardware keyboard | Type characters | Primary action (send / queue / answer) | Blur only |
| The composer, on-screen keyboard | Type characters | New line | — |
| The input method is composing | Input method | Input method | Input method |
| The terminal surface (desktop) | Send to the PTY | Send to the PTY | Send to the PTY |
| The new session page's prompt | Type characters | Hardware keyboard: start; on-screen keyboard: new line (⌘↩ starts in both) | Blur only, text kept |
| A sheet, popover, or menu is open (the focus goes inside on open; Tab moves only inside, nothing behind responds) | Theirs | Theirs | Close it |
| Settings (opened as a whole page on desktop) | Its controls | Its controls | Close the confirmation dialog if open (equals cancel, states §6); otherwise no response (no back, switch away with the icon rail) |
| The devices module (desktop) | Its controls | On a card: open its drawer; on a control: press it | Close the confirmation dialog if open (equals cancel); when renaming restore the old name; the drawer's second level back to the first; the first level closes the drawer with the focus returning to that card; no response when the drawer is closed |
| The “Background N” popover (desktop, ↑↓ select rows, Tab to the running item's stop button) | — | Open the selected row: an Agent opens in the right panel and the popover closes, the rest switch to details inside the popover (background §4) | In details back to the list, the focus returning to the previous row; in the list close the popover, the focus returning to “Background N” |
| The Agent details composer (desktop right panel, iPhone Agent page) | Type characters | As the session's composer (to this Agent: send or queue) | Blur only |
| The file panel's tree (desktop, ↑↓ move the cursor, → ← expand / collapse) | — | Open a file or expand a folder | An enlarged panel goes back beside the conversation (files §1); otherwise no response (close the panel with × or ⌥⌘B) |
| The file panel's editor (desktop) | Type characters | New line | Collapse the inline comparison first, then an enlarged panel goes back beside the conversation (files §1), the rest goes to the editor. The confirmation dialog popped when leaving is cancelled by esc |
| The field for pasting a pairing link (desktop) | Type characters | Connect | Blur only |

Two general rules:
- **A key acts only on what has the focus.** When the card isn't on screen (single-column list page, terminal surface, covered by a sheet), no key answers anything.
- **Updates that arrive asynchronously don't move the focus.** When another session's results, output, timer, receipt, or a new question arrives, the session being viewed isn't switched, and the focus, selection, and text being filled in all stay put.
  - The only exception is **opening** a session with a card waiting: the focus lands on the card's first row (on a permission card, on “Allow once”). When the keyboard is busy right then in the sidebar list, search field, or an open menu it isn't taken, the card appears as usual, and the focus doesn't move.
- **esc retreats one layer from inside out, the front one eating it first**: input method composing → an open menu / popover / sheet / dialog (close it; a confirmation dialog equals cancel) → the composer (blur only, no deny, no card dismissal), the in-place confirmation in a card (cancel it) → the permission card (deny) → a transfer under way (stop it, files §8) → an enlarged file panel or attachment (back beside the conversation, files §1) → the sidebar covering the main area, the icon rail expanded in a single column (collapse it) → the in-place confirmations, the devices module's drawer, the single-column session page (retreat one layer). Further out gives no response.

Combined keys with ⌘ always go to the app (except a few line-editing keys on the terminal surface, see below the table), never taken as answering. One command per line, the native menu (§18) and the keyboard using the same table (`desktop/src/shared/shortcuts.ts`):

| Command | Desktop | Browser dev mode | Level |
|---|---|---|---|
| New Session | ⌘N | ⌥N | App-level |
| Search | ⌘F | ⌘K | App-level |
| Sessions / Scheduled Tasks / Devices | ⌘1 / ⌘2 / ⌘3 | ⌥⇧1 / ⌥⇧2 / ⌥⇧3 | App-level |
| Settings | ⌘, | ⌥, | App-level |
| Collapse / expand the sidebar | ⌘\ | ⌘\ | App-level |
| Back | ⌘[ | ⌥← | App-level |
| Zoom in / out / actual size | ⌘+ / ⌘− / ⌘0 | Goes to the browser | App-level |
| Conversation / terminal | ⌥⌘1 / ⌥⌘2 | ⌥1 / ⌥2 | Session-level |
| File panel | ⌥⌘B | ⌥B | Session-level (only when the current session page is visible) |
| Save File | ⌘S | ⌥S | Session-level (only when the file panel is visible and the open file has unsaved changes) |
| Close Session | ⌘W | ⌥W | Session-level |
| Interrupt | ⌘. | ⌘. | Session-level |

- The browser column is only for dev mode: ⌘N, ⌘W, ⌘F, ⌘1, ⌘, go to the browser and can't reach the page, replaced with ⌥ combinations. The installed client uses only the desktop column. List keys (↑↓ ← → Return esc Space) are the same in both columns on both ends and don't enter this table.
- **App-level** works at any time (on desktop it switches modules and the sidebar follows; iPad full screen as desktop; a single column pushes that page). Zoom scales the whole interface together, remembered across launches (foundations §Type).
- **Session-level** targets the session being viewed on screen (on Mac and iPad full screen the one in the details area; in a single column only on a session page). List pages, the new session page, settings, and whole-page scheduled tasks and devices have no target, and these keys don't respond (nothing interrupts, closes, or switches the surface of a session behind them); when the corresponding button or menu item is unavailable the shortcut is unavailable too (a closed or device-offline session's ⌘. sends no interrupt).
- **One keystroke does one thing**: the same command may come both from a key and from the native menu (whichever arrives first is up to the system), a second within 100 ms counts as the same press and is ignored.
- While a menu, popover, or sheet is open none of these keys respond; close it first; esc in the composer belongs to the composer.
- **⌘.** always targets the main session, even with the focus in Agent details; stopping an Agent or a background item uses its own stop button (background §6), with no shortcut.
- **⌘F** (⌘K in the browser) first switches to the sessions module, expands the sidebar if needed or goes back from a single-column session page to the list, then puts the focus in the search field.
- **With the focus on the terminal surface** (desktop): ⌘F finds in the terminal, not opening sidebar search; ⌘← / ⌘→ to the start / end of the line, ⌘⌫ delete to the start, ⌘A select all, ⌘K clear the screen and scrollback, ⌘C copy with a selection, these belong to the terminal; ⌘V pastes through the “Edit” menu (with bracketed paste when the program enables it), pasting only once; other ⌘ combinations still go to the app. ⌥← / ⌥→ / ⌥⌫ move and delete by word, ⇧↩ sends ESC CR (new line, not sending), Ctrl, Tab, ⇧Tab, esc are sent to the PTY as they are.

Buttons show no keycaps (↩, esc, digits). Shortcuts still work and are written in the system menu on Mac (foundations §Copy).

## Actions and protocol

Every action in the interface is sent once, only to the session on screen (the button captures the device, session, and request at that moment).

| Action | ABP | On-screen success |
|---|---|---|
| Send (idle) | `session/prompt` | On press it joins below the preceding text and scrolls to the bottom, without waiting for confirmation. The reply follows at the bottom as it grows, keeping the reading position when actively scrolling up; after the hub confirms, a “Working” row appears below writing the real progress; on receiving the `delivered` receipt or the running turn's `user_message` it can show “Thinking” even before the session state updates. Not shown while queueing and waiting for confirmation. When rejected or `unknown`, a reason is written below the bubble, and “Resend” only when retryable or delivery unknown (components §6 “Send”) |
| Resend | A retryable unaccepted request reuses the original method and input id; an accepted one calls `input/resume` by the pause reason, id, and version | The row under the bubble disappears, and later queued messages continue sending |
| Queue (running / needs you) | `session/prompt`, `when_busy: "queue"` | One more row above the composer (clock icon + text, tracked by `input_id`) |
| Attach an image or file | Not through ABP: upload to the domain's hub (`POST /files`), get back a `ref` | The attachment block's progress ring completes |
| Send / queue with attachments | `session/prompt`, one `image` or `attachment` per attachment in `parts` (with `ref`, `mime`, `name`) | Same as send / queue; the message fails when the attachment can't be placed on the device (`attachment_unavailable`, “Couldn't send: attachment expired” below the bubble), and later queued ones stall only when it's retryable |
| Steer Now | `input/send_now` (steering while the agent is working, requires `session.steering@1`) | That row disappears and the message enters the conversation; the actual way see `user_message.delivery` |
| Withdraw a queued message | `input/cancel` | That row disappears and the text returns to the composer |
| Interrupt | `session/interrupt`, with the current `turn`; not sent again when the same turn is already interrupting | Write “Interrupting” first; write “This turn was interrupted” only when `turn_updated` is `interrupted`, and “Couldn't confirm the interrupt” when `unknown` |
| Answer / allow / deny | `interaction/respond`, with `interaction` and that `occurrence` at press time. The hub writes `ext._cove.by` by call identity, and the receipt reads the source from it (components §6) | Turns into the receipt only on receiving `resolution` (or `interaction_updated`); on `already_resolved` show the existing conclusion |
| Broaden permission | Same, adding `allow_persist: true` | Sent only after “Confirm” is tapped in place in the card |
| Answer a confirmation card (trust this folder, review hooks, and other agent screens) | As answering, `interaction/respond`; options that write to config are sent only after in-place confirmation, with `allow_persist: true` | The card leaves and the original turn keeps the receipt; on `dialog_gone` the card's last row says so |
| Open terminal (cards answerable only in the terminal, stopped on an unrecognized screen) | No request; the first time this session switches to the terminal surface, send `terminal/attach` per §5 | Switches to the terminal surface with the focus in the terminal |
| Create | `session/create` (with `new_worktree` for a new worktree: name, new branch and based on, or checking out an existing branch; the hub creates the worktree first then starts the session, reclaiming the untouched worktree when the session fails to start) | The new session appears and is selected; the new worktree's row appears with it |
| Rewind to a turn | `session/rewind` preview targeting the next confirmed turn that starts with a prompt (no Rewind without one), then one confirmation with its token and file choice | Only the previewed turns disappear on success. The selected turn, earlier loaded pages and bottom area stay visible through `session/reset` |
| Fork from a turn | On unarchived sessions with `session.fork@1`, preview `session/fork` at that turn, then confirm once with its token. Earlier turns require `at_turn: true` | The new session opens with the copied turns through that point visible at once (up to 1000), and a link back to the original |
| Remove project | Sent `_cove/repo/remove { workspace }` only after “Remove” in the confirmation dialog ([states.md §6](states.md#6-confirmation)); greyed and not sent while the project has unclosed sessions | The title row disappears from the list (subscribing to `worktrees`' `removes`), the new session page's project menu changes with it; the folder on disk is untouched, archived sessions remain, and restoring one registers the project back, at the end; when rejected (`repo_has_sessions`, `host_unreachable`) one sentence in place on the title row “Couldn't remove project” |
| The new session page's project menu, the new worktree form | The project list comes with the session list; opening the second level and the form sends 1 `_cove/repo/branches`; selecting and filling send nothing | The target bar switches to the choice |
| Import project | Each directory page sends 1 `_cove/fs/browse`. “This PC” uses the home page’s drive list locally. Choosing sends 1 `_cove/repo/add` | The project is appended to the end of this device's project list and selected; the session list gains one more repository row at the end of this device's repositories |
| Reorder or pin in the session list (domains, devices, repositories, worktrees, sessions) | None: the order and pins are this client's own, kept locally (components §1 “Order and pins”) | Drops into place at once; other clients and the new session page's project menu keep their own order |
| Close / resume | `session/close` (terminate: ends the agent process, not touching the agent's own records) / `session/resume` | The row moves to “Archive” / back to its group |
| Fold / unfold Pinned, a domain, a device, a repository or a worktree | None (local state only, no request) | The rows below appear / disappear, the current session unchanged |
| Rename a session | `session/set_meta { title }` (`session.meta@1`; not sent when the name is unchanged or cleared, and no action record is kept) | That row or the title writes the new name at once, aligning when `session_updated` arrives; only Cove's title changes, the agent's own session isn't renamed |
| Rename a device | `_cove/device/rename` (not sent when the name is unchanged or empty) | The new name appears in the devices module, the session list's device row, and the title's secondary row |
| Remove node | `_cove/node/remove` (sent only after “Remove” in the confirmation dialog) | The node card disappears, unfinished sessions on it end and are archived |
| Revoke pairing | `_cove/client/revoke` (sent only after “Revoke Pairing” in the confirmation dialog) | The client card disappears |
| Update All / Retry | `_cove/update/start` / `_cove/update/retry` (sent only after “Update” in the confirmation dialog; retry starts the whole round again, without another confirmation) | The version row writes progress, the card “Updating”, “Updated”, “Update failed” |
| Change model (within the subscription group) | `session/set_config` | The pill writes the new one |
| Change model (to another group, or within a third-party group) | `_cove/session/switch_service` (1, with provider, model, effort; the subscription is `null`); the next message sends `session/prompt` as usual, and the hub resumes with the new model before sending | The pill writes the new one at once; once switched one row above that message “Switched to …”, and on failure an error at the end, the pill reverts, the message returns to the composer |
| Open the model menu | When the subscription is signed in or the sign-in state can't be checked, read `_cove/model/menu` once (without `provider`), and once for each of this agent's providers (with `provider`). The provider list comes with the `services` subscription | The menu lists by group, and the subscription group isn't listed when the subscription is signed out or expired |
| Install / update / sign in to an agent | `_cove/agent/install` / `_cove/agent/update` / `_cove/agent/login` (1 per agent, also with “Install & Update All”), getting back a temporary terminal then `terminal/attach`; “Submit” types the code and Return into it, and while it can't yet, the code stays in its field; “Stop” closes it (`session/close`) | On desktop the terminal expands below that row, on iPhone a page with its text is pushed (the node draws the text for each `terminal/attach`; new output attaches again, at most once a second); it collapses when done (returns on iPhone), the row end switches to the new state |
| Register / edit / delete a provider | `_cove/provider/create` / `_cove/provider/update` / `_cove/provider/remove` (1 when “Add” / “Save” in the form is tapped; deletion sent only after “Delete” in the confirmation dialog) | The card appears / switches to the new one / disappears with its models |
| Register / edit / delete a model | `_cove/model/create` / `_cove/model/update` / `_cove/model/remove` (as above) | The row in the card appears / switches to the new one / disappears |
| `@` picking a file in the composer | The word before the cursor, 1 `_cove/fs/search` per change | Picking a file fills the relative path, picking a folder adds `/` (`\` on Windows) and keeps searching, nothing is uploaded |
| Open the file panel / expand a folder | `_cove/fs/list` (one level per page), `_cove/fs/git_status`, `_cove/fs/watch`; `_cove/fs/unwatch` when closing the panel or collapsing | The tree appears, git marks follow |
| Open a file | `_cove/fs/read` (in chunks), `_cove/fs/git_diff`, `_cove/fs/watch`; binaries `_cove/fs/download` | The content and the marks beside line numbers appear |
| Save File | Large edits first stage `_cove/fs/write_chunk` calls, then all edits send `_cove/fs/write` with the version read (1 by ⌘S or “Done”; on `file_changed` three paths offered in place) | The unsaved dot disappears, git marks refresh |
| Move to Trash | `_cove/fs/trash` (sent directly, no confirmation) | That row is gone, or becomes D per git |
| Send a message to an Agent | `session/agent_message { session, agent, text }`, with an `idempotency_key` (the session must have `session.agent_message@1`, found by id, not name) | When it's idle, pressing gives a bubble in its conversation; when it's running and returns `queued`, a queue row above the composer, becoming a bubble only when that `user_message` appears in its conversation; `unknown_subagent` (not in the index), `invalid_target` (in the index but can't tell which one, e.g. duplicates, nesting), `not_idle` are written below the bubble (background §3) |
| Stop a background item (Agent, Task, Monitor, Schedule) | `session/background_stop { session, task }` (a button only when `session.background_stop@1`'s `per_task` has this kind and this item can be stopped now; no confirmation) | Write “Stopping” first; only when this item turns `cancelled` in the ABP state is it removed from the list; `unknown_task`, `task_not_stoppable`, `invalid_target`, and other errors are written on that row as in background §6 |
| Stop All (Task group) | `session/background_stop { session, all: true }` (only with `stop_all: true`; stops only background commands) | The group header writes “Stopping”, each row changes to its own result; `capability_missing` is written at the group header |
| Open Agent details, the background list, Task / Monitor / Schedule details | The list, count, and state follow the session state (`SessionState.subagents`, `background`), nothing extra sent; Agents share the session history. Opening Task or Monitor details reads bounded output and events with `_cove/session/task_output`, `_cove/session/monitor_events` respectively, updating with the item while open. Paged by `next`, a stale page token re-reads from the first page, the newest shown at the bottom | Appears on open, loading as in states §3; a permission card in Agent details moves over from the main session's bottom (background §3) |
| Language, appearance, the new session's agent | None (local preferences, no request) | Takes effect immediately |
| Join a domain (paste or scan a pairing link) | Not through ABP: connect by the fingerprint in the link, check the hub id with `GET /auth/info`, then exchange the pairing code in the link for this client's credential (1, see [api.md](../docs/architecture/api.md#2-version-negotiation-and-connection-setup)); then connect to `/abp`: `initialize`, `_cove/hello` | First launch enters the main interface; entering from “Join Domain” adds the new domain to the list and works in it |
| Pair a client | 1 generation of a pairing code | The QR code, link, and a 10-minute countdown appear in place |
| Leave a domain | `POST /auth/logout` (sent only after “Leave” in the confirmation dialog) | The domain is removed from this device |

Late replies are written back to their original session and request, not into the session being viewed. The same request follows the first conclusion that takes effect; later `rev` corrections change only that receipt's content.

**Following a run.** Read progress and tools in the order they arrive. A tool opens in place. A final answer can arrive before the turn ends. Once the turn ends, open its elapsed time to read the work again in the same order.

**Following a checklist.** Scroll up during a run and the current step stays above the composer. Collapse the list to keep just the current step visible. Finishing the list removes it and leaves the turn running until the agent finishes.

**While a question is open.** A blocking request takes priority over an optional question. Resolve the request to return to the optional question with its draft intact. The ordinary message field remains available while the optional question is open.

**When a send fails.** The failed bubble keeps the reason and any available retry action. Returning to the session clears the local alert. An uncertain result can be reconciled without sending the message again.

## 1. Handling a session that needs you (Mac)

The sidebar shows a needs-you dot at the end of the row → tap that row → the bottom is a permission card, the full command readable, the focus on “Allow once” → press ↩, or tap “Allow once” → 1 `interaction/respond` → the card leaves, the original turn keeps “Allowed once · Mac · 08:55” → the focus stays in this session.

Desktop question, permission, plan, and form cards disable their buttons immediately after the response is sent. Pressing Return or double-clicking again while waiting for the native result won't send a second time; a failure whose result is unconfirmed doesn't forge a receipt.

## 2. Handling from a notification (iPhone)

On both clients, only a failed turn or a confirmed message delivery failure can produce a failure alert. If the agent exits before receiving a message, the alert describes the unsent message. Failed commands and background work stay in the conversation. Open their tool row to inspect the output. A pending question or permission request still opens at the corresponding interaction.

Lock screen notification “flaky smoke timed out · build machine” → tap it, going straight into this session with the permission card at the bottom → “Allow once” → as above → back, the list stopped where it was left. Notifications have no actions, questions likewise: tap it, answer in the question card at the bottom (components §13).

- The request was already denied on the Mac: opening shows “Denied · Mac · time”, no card, 0 requests.
- That one was already answered and the same session asked another question: opening scrolls by request id and `occurrence` to that old notification's occurrence's receipt; the bottom is the current new question (it is the session's current state), 0 requests.
- The session is closed: opening shows “Resume session” at the bottom, the original turn writing “Request cancelled”.

## 3. Appending while running, queueing, steering

The session is working → type, a “Queue” appears at the end (the interrupt button still there) → Return or tap Queue → 1 queue → one row above the composer “clock icon · text · Steer Now · ×”, the composer clears → to say it right away: tap “Steer Now” → 1 `input/send_now` → the row disappears and the message enters the conversation. One sent automatically after this turn ends also enters the conversation and the row disappears.

- Tapping ×: withdraw, the text returns to the front of the composer and is selected, what's being written is joined after it.
- While a card is waiting, what's written in the bottom composer is still queued; to answer in writing, write in the card's last row (components §8). “Steer Now” doesn't appear while a card is waiting.
- When the previous one is retryable or delivery unknown, the queued rows stay as they are, restored by “Resend” in the table above. A non-retryable rejection stays only under its bubble, and later messages keep sending. “The message queue is paused” appears neither inside nor outside the composer.

**Replying to a non-blocking message.** Type a reply or answer the questions above the composer. The composer keeps its own draft. Later keeps the answer available in a compact row. Closing the question sends nothing and leaves a way back on the original message. Neither action stops the turn. When sending during a run, use steering if available. If the turn has just ended or steering is unavailable, send a prompt with the same input ID. Never resend automatically when delivery is uncertain. Both devices identify the answer by its original message and show a single receipt. Keep selections and text until delivery. A queued answer can still fail. Show an unconfirmed delivery on the original message and keep a retryable failure in the queue. A final failure or cancellation makes the question available again. If steering left the queue paused, the next answer joins that queue. Resume it explicitly without repeating any unconfirmed input. A second device reads the existing answer status on a conflict.

## 4. Interrupt

Running → tap the square button or ⌘. → 1 `session/interrupt` → “Interrupting” in place, the square button greyed, tapping again or pressing ⌘. again sends nothing → on receiving the result, write “This turn was interrupted”, the status dot on the mark disappears and the mark fades (idle).

## 5. Conversation ↔ terminal (desktop)

Half a sentence written in the conversation, a few characters selected, scrolled up a stretch → ⌥⌘2 → the middle switches to the terminal, the title bar unchanged, the bottom area gone, the focus in the terminal → keys all go to the PTY (pressing 2 sends 1 character, 0 answers) → ⌥⌘1 back to the conversation → the half-sentence draft, selection, and reading position are all in place, the focus back in the composer.

Requests: the first time this session switches to the terminal sends only 1 `terminal/attach` (not re-reading the conversation), and one more `terminal/take_control` with the window's rows and columns when the terminal size differs from the window's; going back to the conversation doesn't disconnect the terminal, and switching back later shows the same screen and scrollback position, 0 requests. Dragging the window sends only one `take_control` at a time, sending the final size after release; another client changing the size isn't taken back.

Switching to the terminal while a question card waits: the terminal shows the agent's native question and it can be answered there too; back in the conversation the card has turned into the receipt “… · terminal · time”.

## 6. Creating

Mac / iPad full screen: ⌘N or the sidebar's “New Session” → the details area switches to the new session page, “New Session” is the current row, device and folder default to the session just viewed (components.md §11 defaults, nothing pops up) → write the prompt → change with “Device ⌄”, “Projects ⌄”, or the agent button as needed (switching devices starts from that device's first project and first installed agent) → Return or ⌘↩ → 1 `session/create`, the target exactly as shown on the page → the new session appears in the tree at its place and is selected. Default device offline: the composer is the “Reconnecting” narrow bar, only “Device ⌄” is tappable, restored when it's back.

Creating in a worktree: on desktop the ✎ appearing on hover at the end of the worktree row; on iPhone swipe the worktree's row left, tap “More”, and choose “New Session Here” in its sheet; a repository row likewise, landing in its primary checkout → as above, device and folder already this checkout, the window working in its domain. These entries are greyed or absent while the device is out of reach. “Open Terminal Here” in the desktop row menu starts a terminal session there at once.

Creating in a new worktree: desktop “Projects ⌄” → hover the project → “New Worktree…” → a small window (the name and new branch name already the same random name, the name fully selected) → change the name or press Return → “Done”; iPhone tap the target bar → in “Choose Environment” tap the project → “New Worktree…” → push a form page → “Done”, the sheet collapses → the target bar writes “orchard · new worktree quiet-otter”, the middle sentence writes quiet-otter → send → 1 `session/create` (with `new_worktree`) → one more worktree row appears under the repository, the new session below it and selected; on failure nothing is left. This worktree can only be removed by hand afterwards; closing the session doesn't remove it.

Importing a project: the last item “Import Project…” in the project menu or “Choose Environment” → a small folder picker window on desktop, staying on the “Choose Environment” page on iPhone, going down from the home directory (1 `_cove/fs/browse` per level entered; on desktop a single click only selects, 0 requests, double-click or → enters. An imported plain folder can still be entered, an imported repository can't, and neither end can import twice) → on desktop select a git repository and press “Add repo”, select a plain folder and press “Select”, select nothing and press “Use this folder”; on iPhone tap the git repository or “Use this folder” → 1 `_cove/repo/add` → appended to the end of the project list and selected.

On Windows, “‹” (also ← on desktop) from home or a drive root opens “This PC” using the drives supplied at home, with no request. On iPhone this also works while the home page reloads or if the reload fails. A double-click or → on desktop, or a tap on iPhone, opens a drive with 1 `_cove/fs/browse` for its absolute root. Continue into folders as usual. Desktop can also select and import the root directly. “This PC” cannot be imported. With no drive list the home directory remains the top level.

Removing a project: the repository row's menu last item “Remove Project” on desktop, its sheet's red “Remove Project” on iPhone (greyed while the project has unclosed sessions or the device is out of reach) → the dialog “Remove project “harbor”?” “The folder stays on disk. You can import it again.” (a centered `.alert` on iPhone) → “Remove” → 1 `_cove/repo/remove` → the repository row disappears. Cancel and esc send nothing. To use it again, import it back with “Import Project…”, or restore one of its archived sessions (registering it back automatically), both landing at the end of this device's list.

iPhone / iPad split screen: the “New Session” button (iPhone: the pencil at the top right; iPad: the bottom one), or “New Session Here” in a repository's or worktree's sheet → push the new session page → tap the target bar to open “Choose Environment”: tap a device capsule to switch to that device's defaults (the sheet doesn't collapse), tap a project to push a level, and selecting the main checkout or a worktree collapses it with the focus back in the prompt, × only closes → as above → straight into the new session. Back doesn't lose text.

Written text, left and returned: the text and target are both there; with no text the defaults are taken again. With no sessions ⌘N puts the focus in the new session page in the details area; with no device that has a node, ⌘N switches to the devices module and opens the first domain's “Add Node”.

## 7. Closing and resuming

Close: the session menu's “Close Session” / ⌘W / on iPhone swiping left to reveal “Close Session” and tapping it → 1 `session/close` → the agent process ends (interrupting this turn first when running), the agent's own records kept → the row enters “Archive”, unanswered requests are cancelled with it → on desktop the current detail and selection stay in place while closing (ignoring repeat close triggers and never hiding the row early), navigating away in the same update once the session list confirms the session is archived or removed, and staying on the session with its error or reconciliation notice if refused or the result is unknown; on iPhone back to the list. No confirmation dialog (it can be restored).

The process died by itself (exiting on the terminal surface, crashing, the device restarting): likewise counted as closed, 0 requests → unanswered requests cancelled → the row enters “Archive”. While watching it the details don't switch, the bottom switches to “Closed just now · Resume session”, the row stays in place first and enters the archive only after switching to another session (inferred, to be confirmed).

Resume: expand “Archive” or search → tap it open → the bottom “Closed just now · Resume session” → tap Resume → 1 `session/resume` → the row returns to its original group, the bottom turns back into the composer, old requests won't pop up again. When the session's worktree was deleted by hand, the bottom writes one more sentence “The worktree was deleted; restoring checks out branch again”, and on resume checks that branch out again at the original path first (`_cove/worktree/create`), then `session/resume`; when the branch is gone too, the bottom is “Restore to [main ▾]”, choose the repository folder or “New branch same-name” and restore. Choosing “Restore” from an archive row's context menu when the branch is gone first opens it for the person to choose.

Hover or focus your message on desktop, or use the icons below a finished turn on iPhone or iPad. After Copy come “Fork from Here” and “Rewind to Here”. Selecting one draws a line below that turn in the conversation. The affected turns fade and the bottom area switches to one confirmation row with focus on the confirmation button. Return or “Fork” sends one `session/fork` confirmation and opens a new session under the same branch with the copied conversation. Return or “Rewind” sends one `session/rewind` confirmation and removes the previewed turns on success, keeping the earlier conversation in place. Esc or Cancel dismisses the preview without confirming. Only one preview can be open at a time. Confirmation closes it even on failure. Retrying starts with a fresh preview.

## 8. Agents started by hand in a terminal (adoption)

In the terminal manager: in a herdr-app terminal, enter `~/code/harbor` and type `claude` and Return → claude starts in this terminal, the first hook goes through the global hook to the node (the terminal address from `HC_TERMINAL_ID`) → the node checks the foreground process, connects this terminal, opens a session, completing the conversation from the record file → on both ends' sidebars one more Claude Code session row appears last under harbor · main, like other sessions, writing no “adopted” and adding no mark; it doesn't open automatically, the current session and the focus don't move, 0 requests → tapping it: the conversation surface can send and answer cards; on desktop ⌥⌘2 is that terminal → `/exit` in the terminal → the session enters the archive, the shell in the terminal remains, Cove doesn't manage it.

Closing it in Cove: ⌘W or swipe left “Close Session” → 1 `session/close` → the node ends only that claude, the terminal and shell remain → the row enters the archive.

Node stopped: type `claude` in the terminal → the hook lets it through at once, claude runs as usual, permissions asked in its own terminal, the row doesn't exist in Cove yet → once the node is up it connects and the row appears.

In Cove's own shell session: on desktop with harbor · main's zsh terminal surface open → type `claude` and Return → the first hook arrives at the node with the zsh session's id, the node connects the same terminal, opens another Claude Code session, completing the conversation from the record file → on both ends' lists a Claude Code session row appears at the end of harbor · main and the zsh row disappears, 0 requests; the selection doesn't jump, the details stay on the terminal surface, the title bar switches to Claude Code's and gains “Chat / Terminal” → ⌥⌘1 switches to the conversation, which can send and answer cards → `/exit` in the terminal → the Claude Code session enters the archive and zsh’s row returns, the details are zsh's terminal surface (switching over if in the conversation), the segmented control collapses. Closing it in Cove: ⌘W, no confirmation → 1 `session/close` (closing the Claude Code session) → the node closes this terminal, claude and zsh end together → both sessions enter the archive and only the agent can be restored. The active row disappears and the details switch to the neighboring session in the list (as §7). iPhone: that row likewise appears and leaves; with the terminal's page open from its row, “Terminal sessions are only available on Desktop” turns into the conversation in place, turning back after the agent exits; swiping left “Close” or the title menu's “Close Session” likewise ends them together, and with this page open goes back to the list (components.md §14).

`cd` to another project first: in harbor · main's zsh, `cd ~/code/lantern` and then type `claude` → the node files it under lantern · main by claude's actual folder and opens another session → on both ends' lists the harbor · main zsh row disappears and a Claude Code session row appears last under lantern · main, 0 requests; while watching, the details still switch in place → `/exit` → that row leaves, and zsh returns to harbor · main. `cd ~/scratch` (never imported) and then typing: the node registers this folder first, one more scratch title appears last among this device's projects, the Claude Code session below it; after the agent exits scratch stays in the list (everything imported is listed, components.md §1).

Outside the terminal manager: running `claude` in iTerm → the global hook doesn't recognize the terminal and exits immediately → nothing appears in Cove, 0 requests, no push → its behavior is exactly as without Cove installed (components.md §14).

## 9. Settings

No “connect in my own terminal” entry; to continue in a terminal on desktop, switch directly to the session's terminal surface (§5).

Entry: the gear at the bottom of the desktop icon rail, ⌘, or the app menu's “Settings…” → switches to the settings module, opening the item last viewed (the first time “General”), the sidebar switching to three items: General, Notifications, About; no back, tapping “Sessions” in the icon rail or ⌘1 returns to the session from before entering settings. iPhone, iPad split screen: the Manage tab → “Settings” pushes the settings page (§17), the first level one card of General, Notifications and About, tapping a row pushes its page. Content see [modules.md §3](modules.md#3-settings); domain and device matters are all in the devices module (§13).

- **Change the language**: select Follow System / English / 简体中文 → switches immediately, no restart → the selected session, drafts, reading position, expansion states all unchanged, 0 requests. On iPhone, choices of 5 or fewer use an in-place menu, not a pushed page.
- **Change the appearance**: Follow System / Light / Dark, taking effect immediately, 0 requests.
- **Default agent for new sessions**: changed in the “New Session” group in “General”, and later new session pages use that default (§6). The permission mode isn't in settings: new sessions always start from each agent's “Allow all” level (components §7).
- **Notification switches**: Needs Action / Completed / Errors / Sound, tapped or Space toggled, taking effect immediately, stored only on this device, 0 requests. Turning off “Needs Action”, this device no longer pushes needs-action notifications (components §13).
- **App version.** Open Settings → About to read the installed version. On iOS an affected hub can also show its minimum required app version. Opening About sends zero hub requests. People install new builds outside the app.
- **Close**: on desktop tap “Sessions” in the icon rail or ⌘1, returning to the session from before entering settings; on iPhone tap the round × at the top-left to close the sheet.

Settings write no explanatory small text and no card footnotes, the row end only carrying the value and state.

## 10. Between agents: creating, mail, operating sessions

Sessions are all peers, with no superior-subordinate relations. All commands are in [docs/architecture/agent-comms.md](../docs/architecture/agent-comms.md).

A sub-Agent's creation row appears only in its own [details](background.md), like a creation row in the main session, tapped to enter the new session in the same domain, returning to the source position.

Jumping: “↳ Created Swift type generation · Codex · Mac mini” in “Contract v0”, or a mail → tap the name to enter that session (Mac: the sidebar selection follows; single column: pushed) → the back key returns to the original session's previous reading position. The created session's first item is the creator's mail, whose name is also tappable back.

Completion: “Contract v0” created “Swift type generation” → it finishes this turn → its own row turns idle and pushes “Completed” as usual; nothing is added in “Contract v0” (no built-in orchestration). To get results, let the agent run `cove wait` / `cove read` itself, which are tool rows in the conversation.

Mail: an agent in any session runs `cove send <session> "…"` → the other side gets one more mail “↳ Swift type generation 09:21 …”, just one; if the other side is busy it waits for this turn to end (`--now` steers).

Operating sessions: an agent in any session runs `cove interrupt / close / resume <session>` → the same request as pressing ⌘., ⌘W, or tapping “Resume session” in the app, with the same result (“This turn was interrupted”, entering the archive, continuing) → in the initiating session it's an ordinary tool row “Run cove close s3”; the operated session writes who did it on its original row (“Closed just now by Contract v0”, “Contract v0 interrupted this turn”). `cove answer` answers that session's question and permission cards, the same request as tapping on the card, first answer wins, the receipt writing “Allowed once · Contract v0”; the product layer sets no limits, whether to authorize is orchestrated by the user's prompts.

⌘W on “Contract v0”: the sessions it created don't move.

## 11. Plain shell (desktop)

On desktop, select “Terminal” as the agent, optionally write a first command and start it. “Open Terminal Here” in a repository or worktree menu starts one immediately. The window works in that domain and opens the terminal face with no segmented control. Click its session row to return to the same terminal. Typing `claude`, `codex` or `agy` replaces the shell row with the agent’s until it exits (§8).

On iPhone and iPad, tap the row → “Terminal sessions are only available on Desktop”. The title menu still renames and closes the session. Swipe left to close it from the list. Both clients find terminals in search, including closed ones in the archive.

## 12. iPad width and keyboard

Tapping a session row on iPhone goes through native navigation immediately, showing the in-memory conversation first, then connecting the live subscription asynchronously. Tapping back or edge-swiping right dismisses the body and the native title together; the subscription is cancelled after the details disappear, and only changed drafts are written to disk.

Full screen two columns → split screen narrower → collapsing to a single column, still the same session, the same surface, the same draft and selection → pulling back to full screen, the sidebar returns, the selection unchanged.
Connecting or disconnecting a hardware keyboard doesn't change the session or draft. Full screen and split screen alike, keys still follow the focus.

## 13. Devices

Entry: the desktop icon rail's “Devices” or ⌘3 → to the right of the icon rail every domain's topology one under another, no sidebar; on iPhone More → “Devices” pushes the devices page, title “Devices” (§17), every domain's devices likewise. A card's drawer works in that card's domain (§15). When the devices module is visible, resources are switched to a live subscription and switched back on leaving ([docs/architecture/api.md](../docs/architecture/api.md)). Interface see [modules.md §4](modules.md#4-devices).

- **Viewing a card**: on desktop tap the card (or walk to it with the arrow keys and press Return) → the first level of this card's drawer opens on the right (using the device from the subscription first, and when online topping up with 1 `_cove/device/get`, not overwriting device changes and resource samples received meanwhile), the canvas narrows → tap a category row → the drawer switches to the second level, “‹ device name” at the top-left → esc or “‹” back to the first level → pressing esc again, tapping × or the empty canvas closes it, the focus returning to that card. With the drawer open, tapping another card switches the content directly. On iPhone tapping the hub card, a node row, or a client row pushes that page, tapping a category row pushes one more level, the round ‹ going back level by level.
- **Rename**: the pencil after the name → turns in place into a field with the focus in it → Return sends 1 `_cove/domain/rename` (the hub) or `_cove/device/rename` (a device; not sent when the name is unchanged, empty or, for a domain, too long, marked red in place on a duplicate name, not saved) → the diagram, the session list's domain caption or device row, and the title's secondary row all change together; esc restores the old name, 0.
- **Add Node**: the node column header's “+ Add” (the node group's + on iPhone) → on desktop the drawer switches to “Add Node”, on iPhone an “Add Node” page is pushed → 1 `_cove/node/create_join` → the hub’s shell command `command` (default) or PowerShell command `windows_command`, the join code `token`, and a 10-minute countdown computed from `expires_at` shown on separate rows (on iPhone the long command and the join code wrap within their rows, with actions in a separate group) → when `windows_command` is present, selecting “macOS · Linux” or “Windows” changes the command locally and keeps the code and countdown unchanged. On iPhone, the picker uses “Install command” as its accessibility label without repeating the group title on screen. The selection survives a window resize and code regeneration → “Copy Command” copies the displayed command (iPhone can also share that command and the code, each on its own row), paste and run on the new device → when the script asks for the join code, “Copy Join Code” and paste it in → the node installs and joins the domain → one more node card appears in the diagram. At 0 the countdown changes in place to “Expired · Regenerate”, tapped to send 1 again.
- **Pair Client**: the client column header's “+ Pair” → the drawer switches to “Pair Client” → 1 generation of a pairing code → the QR code, “Copy Link” (“Share Link” on iPhone), and a 10-minute countdown → the new device scans or opens the link, checking and connecting automatically (§19) → one more client card appears in the diagram. The code expires once used, changing in place to “Expired · Regenerate”, and likewise reaching 0 unused; tapping sends 1 again.
- **Join Domain**: “+ Join Domain” at the top-right of the devices module canvas, however many domains there are (the last row of the iPhone devices page) → on desktop the drawer “Join Domain”; on iPhone pushes the join domain page → below as §19 connecting to a domain and pairing → after connecting the drawer closes (back on iPhone), and the new domain's caption and rows join the session list. With no hub, follow the row below the field “No hub yet? Run `cove hub setup`” to create one, “Copy” copying only the command, 0 requests.
- **Remove Node**: the red “Remove Node” at the bottom of the node drawer's first level → the dialog “Remove node “Mac mini”?” “A fresh install will be required to rejoin”, the focus on “Cancel”, esc or “Cancel” doing nothing → tapping “Remove” sends 1 `_cove/node/remove` → the node card disappears and the drawer closes, unfinished sessions on it end and are archived; if this device is still a client, the client card remains.
- **Revoke Pairing**: the red “Revoke Pairing” at the bottom of the client drawer → the dialog “Revoke pairing for device name?” “After revoking, device name must pair again” → “Revoke Pairing” sends 1 `_cove/client/revoke` → this client card disappears and the drawer closes; that client deletes this domain's local data (§19 “Pairing revoked”). This device doesn't have this row.
- **Leave Domain**: “Leave Laboratory” at the bottom of the hub drawer's first level → the dialog “Leave “Laboratory”?” “Pairing again will be required” → “Leave” sends 1 `POST /auth/logout` → deleting this device's credential and cache for this domain, the domain removed from this device (its caption and rows leave the session list, its topology the devices module), the hub and nodes unaffected; with no domain left, back to first launch. To use it again, pair again.
- **Install, update, sign in to an agent**: the node's “Agents” page → “Install”, “Update” or “Sign In” → 1 `_cove/agent/install`, `_cove/agent/update` or `_cove/agent/login` → on desktop a temporary terminal expands in place below this row, on iPhone a page with its output as text is pushed → it collapses automatically when done (returns on iPhone), and this row switches to the new state.
- **Backup and domain settings**: “Backups & Recovery Key” → “Back Up” → 1 `_cove/backup/run` → “Last backup” writes “Backing up”, the result updating with the subscription. Changing automatic backup, connection & messages options: 1 `_cove/domain/update_settings` per control changed.
- Entering the devices page uses the `device_resources` subscription with `live: true` to trigger the hub's check, with no extra requests. When the check fails the version row writes “Unable to check for updates”, cleared as `domain` recovers. At accessibility type sizes iPhone moves the update action to the next row, still confirmed within the same group.
- **Update All**: the hub first level's version row's “Update All” → the dialog “Update all to 0.1.1?” “The hub and 2 nodes will update to 0.1.1”, “Update” not red → “Update” sends 1 `_cove/update/start` → the version row “Updating 0/3” on desktop (the hub and the nodes), “Updating 0/2” on iPhone (nodes only), the hub card “Updating” → once the hub is fine, online node cards are “Updating” at the same time → one by one they become “Updated”, disappearing two or three seconds after the round ends, the version row back to the version number. With failures: a red dot on the card “Update failed”, the version row “1 updates failed · Retry” → “Retry” sends 1 `_cove/update/retry`, the whole round again. Hub failure: the hub card with a red dot “Update failed”, node cards unchanged, the version row “Update failed · Retry”. Sessions aren't interrupted during the update, and the devices module writes nothing about sessions.
- **Unreachable**: the frame header “Unreachable · Retry” → “Retry” → writes “Connecting” → once connected the lines become solid and the cards recover; controls that need the hub are unavailable until connected.

Sessions on an offline device: rows still show, with a hollow ring at the row end; opening shows the content, the composer collapsing to a narrow greyed bar containing “Device name is offline. Messages can be sent once it reconnects.”, the half-written draft held back and returning when reconnected (components §7). When the hub is unreachable the whole domain is like this, that sentence replaced by “Can't reach the hub. You can send once it's back.”, the send button's place holding “Retry”; said only once in the bottom area, not written again in the title bar or above the conversation ([states.md §2](states.md#2-connection): a problem lasting 1.5 seconds before it shows, 8 seconds of grace first after the hub disconnects). The hub doesn't queue for an offline device: messages sent to it get “Couldn't send: Mac mini is offline” below them immediately, with “Resend” only after the device is back; messages sent during the hub's grace period wait first, delivered once connected, and only after that fail to connect get “Couldn't send: the hub didn't respond” below them.

## 14. Session list folds

Pinned, each domain, each device, each repository and each worktree fold on their own. Everything starts unfolded, and each fold is remembered for the window (desktop) or the scene (iPhone). Tapping one only folds / unfolds, without opening a session or sending a request; what was folded under it stays folded. When a session is opened (tapping a row, a notification, a creation row or mail, creating, a search result), the rows above it unfold, worktrees included; nothing else (another session asking, results arriving, timers, a dropped connection) changes the folds or moves rows: a session under a folded row turning needs-you only puts the needs-you dot at that row's end. While searching everything is unfolded, and clearing the search returns to the previous folds.

## 15. Domains in one list

Every joined domain is in the one list (components §1, modules §1 “Domains”); the domain filter narrows every page to one of them.

Filter on desktop: the round button above the gear → the menu, “All Domains” checked → “Laboratory” → the button turns into Laboratory's logo, the list holds only its devices and sessions without a caption, and the session on screen stays; 0 requests → New Session starts in Laboratory → a Workshop notification clicked opens its session, the list stays Laboratory's → “All Domains” → the full list with the folds it had.

Desktop: watching a session in Workshop, a Laboratory session starts needing you → its row gets the amber dot, and so does the icon rail's “Sessions” (it counts every domain) → click the row → the session opens in place; the window now works in Laboratory: the sidebar's “New Session” starts there and the devices drawer, if open on a Workshop card, closes; the list doesn't move or refold → open a Workshop session again → the window works in Workshop. No request is sent for any of this beyond the `mark_seen` an opened session requires.

Scheduled tasks list the shown domains' tasks, grouped under domain captions when there are several; opening one makes the window work in its domain, so “+” creates there unless a domain is filtered. The devices module draws every shown domain's topology one under another; tapping a card or a column's “Add” / “Pair” opens the drawer in that card's domain.

iPhone: the home list holds every domain under its caption; tapping a row pushes it; More → Devices lists every domain's devices; More → Scheduled Tasks every domain's tasks. Tapping a notification: back to the home root, then push that session.

Ids from different hubs never mix: two hubs may both have a session `s01`; they are two rows, each opening, closing and sending on its own hub. Leaving a domain (§13) removes its rows, caption and cache; after the last domain is left, back to the pairing page.

## 16. Sending attachments

iPhone: in a session tap + → the system menu: Photo Library, Take Photo, Choose File → choose two screenshots → two thumbnails appear in the composer, each turning a progress ring (0 ABP requests, only uploading to the hub) → write a sentence → send → 1 `session/prompt` with two `image`s → two thumbnails above the bubble, the text below.

Mac: drag a log file into the conversation → a file block “build.log · 2.3 MB” appears in the composer → Return → 1 `session/prompt` with one `attachment` → the node fetches it from the hub to the device, and the agent receives this file's path.

Tapping a thumbnail in a message views it large; tapping a file block uses the system preview. Failed uploads are marked red, tapped to retry; × removes. With the device offline there is no + (components §7 “Attachments”).

## 17. On iPhone: scheduled tasks, devices, settings, search

The home screen is the session list (modules §1).

- **Tabs**: “Sessions” and “Manage”, each keeping its own pages; “Manage” has a red “!” when a domain has a device error or an unseen failed run, or an update is required. Opening a session or the new session page takes the tab bar and the domain filter away, going back brings them again. A notification, wherever it finds the app, opens its session in the Sessions tab; a pairing link opens Join Domain and “Update App” opens About, both in Manage.
- **The domain filter**: tap the logo at the end of the tab bar → a system menu: “All Domains”, then each domain with its logo, a check on the current one → every page of both tabs lists that choice (modules §1), 0 requests.
- **Scheduled Tasks**: Manage → “Scheduled Tasks” → push the scheduled tasks page (round ‹ at the top-left, the title centered, round + at the top-right), every shown domain's tasks under domain captions when there are several → tap a row to push the task page → the round ‹ goes back one level at a time to Manage. Opening a task whose latest run failed counts as seen, 0 requests.
- **Devices**: Manage → “Devices” → push the devices page: every shown domain's topology one under another, with “Join Domain” as the last row → tap the hub card, a node row, or a client row to push that page → tap a category row to push one more level → the round ‹ goes back level by level to Manage.
- **Settings**: Manage → “Settings” → push the settings page → tapping a row pushes one more level → the round ‹ goes back level by level to Manage.
- **Search**: the magnifier at the top right → the system's search field, the focus goes in and the keyboard comes up, the list filters in place across the shown domains (results keeping the list's shape, §14; under the filter a last row per other domain with hits, “3 more in Laboratory”) → scrolling the list or tapping the list's blank area only dismisses the keyboard, the search term and results kept → tapping a result: search ends (the term cleared, the keyboard dismissed, the field closed), then the session is pushed; back is the normal home screen, only the rows above that session unfolded → × closes search and brings the whole list back.
- **New Session**: the pencil at the top right → push the new session page (§6) in the filtered domain, else in the domain the window works in.
- **A repository or worktree**: tap anywhere on the row to fold or unfold (a repository with nothing under it does nothing); swipe left and tap “More” → one bottom sheet (what it is, “repository · branch”, “domain · device”, the path, “New Session Here”, Pin / Unpin, “Remove Project”). Hold a row about 500ms and move to reorder it among its siblings (components §1 “Order and pins”).

## 18. Native menu on desktop

The menu bar is a macOS habit, its content generated from the shortcut table above (`desktop/src/shared/shortcuts.ts`), so menu items and keys always agree; the window still shows no keycaps. Five menus:

| Menu | Contents |
|---|---|
| Cove | About Cove, Settings… (⌘,), Services, Hide, Show All, Quit (all system items). Outside macOS there is no such menu, and “Settings” moves to the end of the “Session” menu |
| Session | New Session (⌘N), Search (⌘F), a separator, Chat (⌥⌘1), Terminal (⌥⌘2), File Panel (⌥⌘B), Save File (⌘S), a separator, Close Session (⌘W) |
| Edit | The system Edit menu (Undo, Cut, Copy, Paste, Select All, Dictation, emoji), with no items added |
| View | Sessions (⌘1), Scheduled Tasks (⌘2), Devices (⌘3), a separator, Show or Hide Sidebar (⌘\; greyed in the devices module), Back (⌘[), a separator, Actual Size (⌘0), Zoom In (⌘+), Zoom Out (⌘−), a separator, Enter Full Screen |
| Window | Minimize, Zoom, a separator, Close Window (⇧⌘W) |

- **⌘W belongs to sessions, and the window's “Close Window” gives way to ⇧⌘W**: in this product closing a session is more common than closing a window (components §5).
- **Same name, different things**: “Close Session” is in the “Session” menu and “Close Window” in the “Window” menu, both writing the full name, never “Close”.
- **Zoom In** lists ⌘+; ⌘= (the same key without ⇧) still works but isn't listed separately.
- The “View” menu still has Electron's “Reload” and “Developer Tools” now, for development; removed in the release build (to be decided).
- **Back** (⌘[) in the devices module retreats the drawer one level and closes the block expanded in place; a session reached by tapping a name in a mail or a creation row returns to the original session's previous reading position (§10; once the session was switched from the sidebar, it no longer returns), and in a single column goes back from the session page to the list; there is no back between modules (modules §1). When there's nowhere to retreat to (between modules, after switching sessions from the sidebar, with no drawer open) “Back” is greyed and pressing ⌘[ (⌥← in the browser) does nothing: no sound, no module switch, nothing else (per macOS; same as “when the corresponding button or menu item is unavailable the shortcut is unavailable too” above).
- Menu items and keys may reach the same command at the same time, counting once within 100 ms (see “Key handling” above).

## 19. Connecting to a domain and pairing

The interface and the wording of each failure see [modules.md §5](modules.md#5-first-launch-and-pairing). There's no account or login; the pairing code only comes from the command line on the hub device or an already connected client (§13 “Pair Client”).

- **Desktop, first launch**: paste a pairing link → “Not a pairing link” in place if it can't be parsed, 0 requests → if parseable, connect in turn to the addresses in the link, trusting only the fingerprint in the link, 1 `GET /auth/info`, “Connecting” below the field → hub id matches: 1 exchange of the pairing code for the credential → the main process stores the credential, connects to `/abp`, `initialize`, `_cove/hello` → enters the sessions module.
- **iPhone, first launch and Join Domain**: connecting on pasting a link, an invalid link reported below the field and disappearing after clearing it. “Copy” copies only `cove hub setup`, sending no request. Tapping “Scan to Connect” → pushes the camera page → once scanned “Connecting” below the viewfinder, 1 `GET /auth/info`, 1 credential exchange → the credential into the keychain → back to the root, entering the home screen.
- **Opening a link**: tapping `cove://connect?…` elsewhere → the app opens, going straight to “Connecting”; with a domain already, it goes through the devices module's “Join Domain” (on desktop switching to the devices module and opening this drawer, on iPhone pushing the join domain page).
- **Failure**: one row of red text in the same place, nothing pops up, the field still editable, the camera still scanning. Pairing code expired or used: “Pairing code is no longer valid”, generate another; on `rate_limited` a countdown in place. The app doesn't resend for people.
- **Version**: If the device version is below `min_client` in `/auth/info`, stop before exchanging credentials and show “App update required” with the installed version. On iOS include the minimum when available. Esc on desktop or Back on iOS returns to the pairing form. When `api` has no intersection → switching to the “Hub update required” page, “Retry” sends 1 more `GET /auth/info`. An already joined domain returning `client_outdated` or `unsupported_version` in `_cove/hello`: the connection is closed, this domain enters the corresponding state (modules §5 “When a domain is unavailable”); when the hub needs updating, retry with “Retry” or by the usual reconnect backoff.
- **Pairing revoked**: this device was revoked on another client (§13) → this device receives `_cove/connection/closing { reason: "credential_revoked" }` (when offline, `/abp` returns 401 with the same name on reconnect) → this domain's credential and local data are deleted, the domain removed from this device, 0 requests; with no domain left, back to first launch.

## 20. File panel

The interface see [files.md](files.md), scope and read/write rules see [docs/architecture/files.md](../docs/architecture/files.md) (M2b).

- **Desktop**: the title bar's “Files” or ⌥⌘B → the right panel switches to the file panel (replacing the plan if open) → `fs/list` lists this level of the session folder, `fs/git_status` takes changes (read page by page), `fs/watch` watches. When connected to the hub, identify the device home directory with `fs/browse`'s starting path → tap a file → `fs/read`, `fs/git_diff` → change a few lines → ⌘S 1 `fs/write` → the dot in × is gone, marks refresh. Pressing “Files” or ⌥⌘B again closes the panel, `fs/unwatch`. Reopening lists the top level and each still-expanded folder one level each and restores watching. The open file also restores watching, unchanged ones are re-read, and with a git comparison `fs/git_diff` is re-fetched too.
- **iPhone**: the “Files” button at the top-right of the navigation bar → pushes the files page, likewise `fs/list`, `fs/git_status` → tapping a file pushes the file page → “Edit” → change → “Done” 1 `fs/write` → back to the preview.
- **A folder link** ([files §6](files.md#6-file-links)): desktop 1 `fs/list` of that folder before anything changes → its tree, or the session folder's opened down to it, the folders in view not listed yet listed, all watched, and those left unwatched. iPhone pushes its “Files” page, `fs/list` and `fs/watch` as for any level. A Markdown link without the separator: `fs/read` answers `not_found` → 1 `fs/list` → the folder, or the lookup and message a missing file gets. A refusal changes nothing on screen but the reason.
- **Conflict**: the save returns `file_changed` → “The file was changed elsewhere” in place + three paths, nothing popping up; the next request is sent only after one is chosen (reload `fs/read`; overwrite with the new version `fs/write`; save as copy `fs/write` a new path with an empty version).
- **Viewing a comparison**: tap the mark beside a line number → expands in place below that hunk (the data is already in `fs/git_diff`, 0 requests).
- **Changes only**: turning on “Show Only Changed Files” → the tree keeps only changed files and parent folders per `fs/git_status`, turning it off returning to the previous expansion. iPhone shows relative paths flat.
- Leaving an unsaved file pops one dialog. On desktop “Save” writes, “Don't Save” discards, cancel stays in the file. Switching sessions pops nothing; on desktop switching away cancels watching and returning subscribes again. On iPhone after tapping “Cancel” while editing, tapping “Discard” discards the changes.
- **Asynchronous changes**: `_cove/fs/changed` carries only paths → open folders re-list that level, unchanged files are re-read; the scroll position and focus don't move.
- **Edits in the conversation**: tap the edit tool row → expands in place the diff's first 20 lines → “Show all N lines” expands in place, paging by ABP `item/content` when it can't be fetched whole (components §6).

## 21. Model access

The interface see [modules.md §4](modules.md#4-devices) (the node's agent page, the hub's model services) and components §7 (model menu, attachments), rules see [docs/architecture/models.md](../docs/architecture/models.md) (M6).

- **Installing and updating agents**: in the devices module tap the node → “Agents” → “Install” 1 `agent/install`, or “Update” 1 `agent/update` → on desktop a terminal expands below this row running the official command (pushed as a page on iPhone) → it collapses automatically when done, the node probes again, and the row end becomes “Signed out” + “Sign In”, or the new version.
- **All of a device's agents**: “Install & Update All” → 1 `agent/install` or `agent/update` per agent that needs one, at the same time → every row writes “Installing” or “Updating” with its own “Stop”, no terminal opens → each row switches to its new state as it is done → one that fails opens its output: “Retry” sends 1 again, “Close” puts the row back.
- **Sign in**: “Sign In” 1 `agent/login` → the agent's own sign-in runs in the terminal → when a link is recognized, “Open Sign-in Page” and “Copy Link” appear below the terminal (a one-time code large above them with “Copy”) → sign in in the browser of the device in your hand, entering the one-time code there, or pasting the code it hands back into “Paste authorization code” → “Submit” → the terminal exits and collapses automatically, the row end “Signed in”. Not signed in after it exits: “Sign-in failed”, “Close” and “Retry”. The credential stays on that device, Cove only records the state.
- **Registering a provider**: tap the hub card → “Model Services” → “+ Add Provider” (a dialog on desktop, a pushed page on iPhone) → pick the agent → name, paste the environment variables from the vendor's docs (Claude Code) or that section of config.toml plus the key (Codex) → “Add” 1 `provider/create` → one more card “DeepSeek …a1b2”, with only “+ Add Model” below it.
- **Registering a model**: “+ Add Model” in the card → model name, context window, the thinking efforts wanted and the default one, multimodal, Other → “Add” 1 `model/create` → one more row `deepseek-flash` in the card; on this domain's every device, the next time this agent's model menu opens there is the “DeepSeek” group.
- **Editing, deleting**: tap the provider or model's row → the same form, the fields holding what was stored (the key doesn't come back, leaving it empty keeps the old) → “Save” 1 `provider/update`, `model/update`. The red delete in the form → the dialog “Delete” → 1 `provider/remove`, `model/remove`, the card or that row gone; deleting a provider takes its models and key with it. The same changes are available through `cove provider …` and `cove model …` to both agents in sessions and the device owner.
- **Starting a session with a third-party model**: in the new session page's model menu choose `deepseek-flash` and an effort in the “DeepSeek” group → the pill writes “deepseek-flash high” → on send `session/create` carries `service` and `config.model`, `config.effort`.
- **Changing models midway**: in a session choose another group's model in the model menu (or another within the third-party group) → 1 `switch_service`, the pill writing the new one at once → write the next message, send → “Switching to deepseek-flash high” → the hub lets the agent exit, resumes the original conversation with the new one, then sends this message → one row “Switched to deepseek-flash high · 10:30”, the message appears. On failure: an error card at the end “Couldn't switch to deepseek-flash. reason. Reverted to Opus 5.5 high.”, the pill reverts, that message returns to the composer, with no new session opened.
- **The model doesn't support multimodal**: choosing a model that didn't enable “Multimodal” when registered, images already attached in the composer turn into file blocks, and so do ones attached later, sent as ordinary files handed to the agent (`attachment`, not `image`); not blocked, no extra reason given. Switching back to a multimodal one makes them thumbnails again.
- **The provider or model was deleted**: sessions run to the end as usual; resuming an archived session, the “Resume session” row becomes “deepseek-flash was removed · Restore to [Opus 5.5 high ▾]”, the menu as the model menu, choose then resume (`session/resume` with `service`, the subscription `null`).
