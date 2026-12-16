# States and overlays: errors, connection, loading, placeholders, dialogs, confirmation, menus

Rules shared by both ends: where and how a problem is told, when a dialog is used, how to confirm, what menus look like. Each component only writes “which slot”; the rules are here. Colors, type, sizes only reference names in [foundations.md](foundations.md) and `design/tokens`.

## 1. Errors

**Say it where it went wrong**: in the bubble, the card's last row, the failed turn (or the end of the conversation as a fallback), the bottom area, the row that started the action. No top banner, no toast, one thing told once. The background doesn't change (no red fill, no red border); only the icon is red (`err`).

**Look**: red icon + one plain sentence + one action, followed by “Details ›”. Tapping “Details” expands in place a block of small monospaced `code`: error code, request id, raw text; a copy button at the top-right (§8). The error code is only in Details, never in the plain sentence. Error text can be selected and copied (desktop doesn't set `user-select: none`). It fades in when it appears and fades out and collapses when fixed (resent, corrected, retried successfully) (motion "Error appears").

**Phrasing**: “Couldn't + action: reason” (e.g. “Couldn't create the worktree: a branch with that name already exists”), no “Please”, no exclamation mark, a single sentence with no period; the action names the concrete thing, not “Couldn't complete the operation”; agent is not translated. Each error code has a sentence in the two ends' string tables (`errors.<code>`); an unmatched code writes “Couldn't + action”, with the raw text only in Details. Both ends tell a hub problem, a device problem and an agent problem apart only by known structured error names, never by the error text. Errors of your own messages are the exception and are put more plainly, like the ChatGPT app: “Couldn't send: reason”, “Couldn't confirm that Codex received this message” (components §6 “Send”). `rawValue`, `localizedDescription`, `error.message` in code don't go straight on screen (the regression check sees no raw error codes on screen).

| What went wrong | Where | Action |
|---|---|---|
| A message wasn't sent, or it's unknown whether the agent received it (sent to an offline device, rejected, still not delivered after the grace period, delivery unknown) | One row under that bubble: red icon + “Couldn't send: reason” or “Couldn't confirm that Codex received this message” + “Resend” (components §6 “Send”); the bubble stays as usual, not faded. It stays at its send time in timeline order, including after history pagination, while in-flight sends stay at the end and only a failed or unconfirmed send at the end suppresses the “Working” row. The screen reader reads this row after the bubble. With the device offline or the hub unreachable there is only the reason, “Resend” appears once connected; delete is in the bubble's hover icons and long-press menu. Only retryable or unknown-delivery messages hold up later queueing. A non-retryable rejection uses the matching error copy and gets no “Resend”, and the bottom area writes nothing more | Resend when retryable |
| The agent or the session errored (reported error, process exited, interruption reason) | One error card where it happened, inside its turn in timeline order (kept in that turn's history after a retry or new prompt): a `raised` block, `card` corner radius, red icon + one sentence (`chat` type) + Details; only when it is the last item and retryable does it get “Retry”. A tail card at the end of the conversation appears only as a fallback when `state.error` is set and no loaded, visible main-timeline turn already shows that same error (for example before the turn is loaded or when only the summary is known) | Retry / resume the session |
| A tool call failed | That tool row: the result cell says failed, the detail has the raw error (components §6 “Tool row detail”) | — |
| A background item failed (command exited non-zero, Agent, Monitor, Schedule failed) | Only on that item: `err` dot and exit code on its list row and Agent card, the reason in its details; no error card at the end of the conversation, the session doesn't turn red; one push ([background.md](background.md) §1, §2, §8) | — |
| A background item can't stop, or a message to an Agent was rejected | Stop: one sentence in place on the row that started it (the list row, the stop button's row in the details, the group header) + Details; message: under that bubble, as for your own message (background §3, §6) | “Resend” when the message is retryable |
| A card's answer didn't arrive | The card's last row: red icon + one sentence + “Retry”, the card doesn't go away | Retry |
| Can't reach the hub, device offline, domain unavailable | Bottom area (§2) | Retry |
| Desktop failed to save a file | Only one row with a red icon and the reason under the file top bar, no dialog. On conflict reuse [the conflict prompt on the same row](files.md#2-file-panel-desktop) | On conflict, reload, overwrite anyway, or save as copy |
| An action in a menu, settings, or devices failed (rename, delete, update, change avatar) | The row that started it, one sentence in place + Details | Retry |

## 2. Connection

**Say it once, where sending is nearest**: can't reach the hub, device offline, domain unavailable (app update needed, hub update needed) are all told only in the session's bottom area. The composer collapses to one narrow bar (`composer-line`: 40 on desktop, 52 on iPhone), greyed and not editable, its placeholder replaced by that sentence (“Can't reach the hub. You can send once it's back.”, “Mac mini is offline. Messages can be sent once it reconnects.”, “Update the app to send”, “You can send once the hub is updated”), with that sentence and the action in the send button's place (“Retry” when unreachable or hub-outdated; “Update App” opening Settings → About when an app update is needed and this build can update; absent when the device is offline or no update applies) centered vertically in the bar; at large type the sentence wraps and the bar grows taller without cutting text. The half-written draft and attachments are held back, not shown and not lost, and the composer expands back to normal once reconnected with the draft and attachments still there; the goal and queued messages stay above the bar as before. No + and no model or permission pills, no cards and no Working row, and a hollow ring at the end of its sidebar row. The title bar, above the conversation, and the sidebar don't repeat this sentence.

- **Terminal surface** (no bottom area): one separate row below the terminal, the same sentence plus “Retry” or “Update App” when applicable, pushing the terminal up without covering the first line.
- **New session page**: the same narrow bar, writing “Mac mini is offline. Reconnecting” when the device is offline, with a small spinner in front (the exception in §3); besides the device in the target bar, everything is locked, and all is restored when the device comes back with the draft kept (components §11). Only “no projects” or “agent not installed” writes one sentence under the composer.
- **Devices module**: one place at the frame header (modules §4 “States”), never into a session.
- **Can't take messages** (components §7 “Conversation read-only”): the session stays readable. On iPhone the conversation gives way to “Terminal sessions are only available on Desktop” only when the agent explicitly has no conversation (`session.prompt@1` withheld as `not_supported_by_agent`), never for other reasons it can't send.
- **Agent stopped on an unrecognized screen** (not a connection problem, but the same narrow bar): “Codex is waiting on a screen” + “Open terminal” on desktop, on iPhone “Codex is waiting at a screen. Continue in the terminal on your computer” without a button; the draft is held back and expands once the screen passes (components §7 bottom area table).
- **Delay**: a problem lasts `delay.show` (1.5 seconds) before it shows, and a brief drop isn't drawn. Only a disconnect from the hub has a grace period: `delay.grace` (8 seconds) first, `delay.grace-restart` (30 seconds) when the hub says it's restarting; during the grace period the interface is normal and messages sent still appear and are delivered once connected (counted as sent only on delivery); if still not connected after the grace period, those messages get “Couldn't send: the hub didn't respond” below them (§1) and the bottom switches to the sentence above. With the device offline the hub doesn't queue for it: messages sent to it within that 1.5 seconds get “Couldn't send: Mac mini is offline” below them at once. Nothing is staged locally for later sending.
- Once connected the narrow bar expands back to the composer (motion "Bottom area grows and shrinks"), the sentence disappears with it, and the draft doesn't move.

## 3. Loading

- Anything under 300 milliseconds (`delay.load`) draws nothing and switches directly.
- Longer than that draws a static shape placeholder in place: for the conversation three `fill` rounded bars (60%, 85%, 40% wide, line height as `chat`), the same bars at the top when scrolling up through history (components §6 “Scrolling up through history”), for lists two or three row shapes. No spinner, no pulsing; buttons write words while waiting (“Connecting”) and don't show a spinner. Loading has one exception, the new session page's reconnect bar (§2): a small spinner in front (one turn of `duration.spin`, looping at constant speed; still when Reduce Motion is on), because that page can do nothing but pick a device and people need to see it isn't broken but reconnecting (motion "Reconnect spinner"). The running spinner is a status, not loading (foundations §Colors “Running must move”).
- Agent details' conversation, the tail of Task output, and a Monitor's latest events follow the same rule: static shapes drawn in place in the panel or popover, no spinner (background §3, §5).
- Load failure: one sentence in place + “Retry” (§1).

## 4. Placeholders

The composer in principle has no placeholder (foundations §Copy). Only in the following places, writing an object or control name, not an explanation (the line the lint lets through is marked `design-lint: allow H13`, the regression check sees on-screen placeholders only in this table):

| Composer | Placeholder |
|---|---|
| The session's main composer | “Reply to Claude Code” (this session's agent name); replaced by the §2 sentence when unreachable |
| The new session page's composer | “Describe the task”; same replacement when unreachable |
| The Agent details composer | “Reply to “name”” (this Agent's name, [background.md](background.md) §3) |
| The card's last row | “Or write your own reply”, “Or tell it what to do instead”, “Request changes” (components §8–§9) |
| Search fields (sidebar, home screen search, the `.searchable` on iPhone's “Choose Environment” projects page) | “Search” |
| The field for pasting a pairing link on first launch and in “Join Domain” | `cove://connect?…` (what a link looks like, not an explanation; the question is on the row above the field, modules §5) |
| Model service forms (modules §4) | DeepSeek's real examples, the same copy as the command-line help and the cove skill (`PROVIDER_EXAMPLES` in `ops/`): the name “DeepSeek”, the environment variable and config.toml lines, the key `<your-deepseek-key>`, the model name `deepseek-flash`, the context window `1048576`, the Other row; when editing a provider the key's placeholder is the original last 4 characters |

## 5. Dialogs

**Chosen by interaction**: a self-contained task that needs full attention uses a dialog; tips and notifications don't pop up (no toast), menus and small popovers expand from the trigger point (§7), drawers stay as they are (devices module).

- **Desktop**: a block in the middle of the window, `surface` background, `modal` elevation, `dialog` corner radius; the whole window dimmed behind (`scrim`); Esc or clicking outside closes it; the focus goes in, and on close returns to where it was triggered. It fades in and scales up from 96% on entry, fades out on exit (motion "Dialog appears and closes"). Used for: choosing a folder (`dialog-browse` × `dialog-browse-h`, “Import Project…” on the new session page, following the macOS open panel: no buttons in rows, single-click selects, double-click or → enters, one primary button in the bottom bar that changes with the selection, components §11), new worktree (`dialog-browse` wide, height following content, components §11), the model service provider and model (same, modules §4), viewing a large image (filling the window, two cells' margin on all sides), confirmation (§6).
- **iPhone**: a native iOS sheet, pull down to close (with a drag indicator); the new session page's “Choose Environment” sets its height once from the first page's content (at least half the screen), pushed pages don't change the height and scroll inside themselves, dragging past the threshold closes it (components §11); settings and account use `.large`; confirmation uses the centered system dialog `.alert` (§6).
- New session, settings, and scheduled task edit pages are still whole pages or pushed, not made into dialogs.

## 6. Confirmation

**Irreversible actions are confirmed once in a dialog; recoverable ones are done directly.**

- Confirmed: leaving a domain (deleting this device's data for the domain), removing a node, revoking a client pairing, deleting a scheduled task, removing a project (it can be re-imported, but the folder has to be found again and it goes to the end; the maintainer decided on 12-12 to confirm), deleting a provider, deleting a model, discarding unsaved changes.
- Not confirmed: closing (archiving) a session, interrupting, stopping, pausing, renaming, copying; a mistake is fixed by restoring from “Archive” or changing it back.
- **Desktop**: a small centered confirmation box (`dialog` wide): the first row names what will happen (e.g. “Delete scheduled task “Nightly benchmark”?”), `small` 600, the second row one consequence (“12 runs will be deleted too”, `small` `text2`), with “Cancel” and a red “Delete” at the bottom-right (the action name follows the operation: “Remove”, “Revoke Pairing”, “Leave”). The focus is on “Cancel”, Return doesn't trigger the delete, Esc equals Cancel.
- **iPhone**: the centered system dialog `.alert`, not `.confirmationDialog` (on iOS 26 it becomes a bubble pointing at the trigger, and popped from a list row or menu it lands on the capsule at the bottom of the screen without showing whose it is). The title asks what will happen as in the desktop's first row, the body is the consequence sentence, with a red destructive button and “Cancel”.
- **Update All**: on both ends the confirmation title asks “Update all to 0.1.1?”, the body states the scope “The hub and 2 nodes will update to 0.1.1”. When only the hub needs updating write “The hub will update to 0.1.1”. The action is “Update”, a normal button.
- **Remove Project**: “Remove project “harbor”?” “The folder stays on disk. You can import it again.”, a red “Remove”, same on both ends.
- **Leaving without saving** (file panel): the dialog has “Save”, “Don't Save” (red), “Cancel”. When offline, already conflicted, content over the limit, or the path read-only, only “Don't Save” and “Cancel” remain.
- The permission card's “write to config” scopes are still confirmed in place inside the card (components §9), not in this dialog.

## 7. Menus

- **Desktop draws them all itself** (Base UI): frosted glass by default (`menuGlass` with background blur, falling back to solid `surface` when Reduce Transparency is on), `pop` elevation, `menu` corner radius; row height `menu-item`, padding on all sides `menu-pad`; at most `min(menu-max, 50vh)`, scrolling inside when taller; at least `menu-gap` from the window edge, flipping to the other side when it doesn't fit.
- Rows: an optional icon, text (`small`), a shortcut right-aligned (`text3`, like system menus, not counted as button keycaps); dangerous items in red; `hair` separators; a check mark on the current value.
- Keyboard: on open the first item is highlighted, ↑↓ select, Return executes, Esc closes, → opens a submenu (← collapses it), typing jumps to the item starting with that letter (the exception is “Projects ⌄” on the new session page: typing filters, components §11 “Searching projects and worktrees”); roles are complete (`menu`, `menuitem`, `menuitemcheckbox`, `menuitemradio`).
- Grows from the trigger point (motion "Desktop menu appears and closes"). The slash command table sits above the top edge of the bottom area, not covering the row being written.
- **iPhone** uses system menus (`Menu`, `contextMenu`, `toolbarTitleMenu`); in a sheet, a row that opens a menu (the new worktree's “Based on”, “Branch”) has ⌃⌄ at the row end, the menu below the row when it fits and above it when not, right-aligned to the row, without pushing another page.

## 8. Copy

Pressing the copy button turns its icon into a check mark and back after 1.5 seconds (`delay.copied`), writing no “Copied”; the icon of the menu item “Copy Session ID” also turns into a check mark and the menu closes after the same `delay.copied`. Copying on iPhone gives no haptic (motion rule 8 has only three places).
