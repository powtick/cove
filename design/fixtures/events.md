# Protocol event sequences

For test doubles: each is a series of time-ordered events and actions, the last column what should be on screen. Method names and fields follow sections 6 and 7 of the ABP contract v0 draft. `→` is a request sent by the client, `←` an event or reply received.

A request's identity: `interaction` (interaction id) + `occurrence` (this appearance). A receipt must store: the conclusion, occurrence, source, time, `rev`.

ABP's `resolution.by.route` records the handling route (client / terminal / agent / timeout / unknown). The hub writes the device or initiating session and `via` (`app` / `cli`) into `ext._cove.by` of `interaction/respond` by call identity. The client reads it back from `resolution.ext._cove.by`. `by=iPhone` below means the handling route is `client` and the source is the App on the iPhone. Without a `device` the receipt writes “Another device”, not filling it in with the device being viewed (components.md §6 “Receipt source”).

## E1 Late answer

| # | Event | On screen |
|---|---|---|
| 1 | ← `interaction_updated` s4 / i7 / occ-a, pending, permission | Both ends show the permission card |
| 2 | iPhone → `interaction/respond` i7 occ-a option=deny | iPhone: no conclusion written before the card is removed |
| 3 | ← resolution deny, by.route=client, ext={device:iPhone, via:app}, rev 1 | Both ends: “Denied · iPhone · time” |
| 4 | Mac's network recovers, the staged → `interaction/respond` i7 occ-a option=allow | — |
| 5 | ← `already_resolved`, data carrying the rev 1 conclusion | Mac still “Denied · iPhone”; doesn't turn into allowed |

## E2 Race between two ends + agent record correction

| # | Event | On screen |
|---|---|---|
| 1 | Mac and the terminal answer i9 almost at the same time | — |
| 2 | ← resolution allow, by.route=client, ext={device:Mac}, rev 1 | “Allowed once · Mac” |
| 3 | ← `interaction_updated` rev 2: the agent's records show the terminal pressed deny first, by.route=terminal | The same receipt changes to “Denied · Terminal”, only one, none added |

## E3 Stale notification

| # | Event | On screen |
|---|---|---|
| 1 | Push: i7 occ-a (notification id = `i7:occ-a`) | One on the lock screen |
| 2 | Mac denies → ← resolution deny, by.route=client, ext={device:Mac} | The `i7:occ-a` notification is withdrawn |
| 3 | The notification wasn't withdrawn (offline), the user taps it | Enters s4, seeing “Denied · Mac”, no card, 0 requests |

## E4 Closing with an unanswered request

| # | Event | On screen |
|---|---|---|
| 1 | s4 has a pending i7 | Permission card |
| 2 | → `session/close` s4 | The row enters “Closed” |
| 3 | ← i7 state=cancelled | The original turn “Request cancelled” |
| 4 | → `session/resume` s4 | The row back to its group; no permission card |

## E5 Interrupt

| # | Event | On screen |
|---|---|---|
| 1 | → `session/interrupt` s3 turn=t12 | “Interrupting” |
| 2a | ← `turn_updated` t12 interrupted | “This turn was interrupted”, the dot turns hollow |
| 2b | ← `turn_updated` t12 unknown | “Couldn't confirm the interrupt”, the status dot shown per activity |
| 3 | If t12 had already ended before 2: ← `not_working` | No interrupt written; the next turn won't be interrupted |

## E6 Queueing and steering

| # | Event | On screen |
|---|---|---|
| 1 | s3 running, → two `session/prompt` requests with when_busy=queue, q1 and q2 | Two agent-owned rows, only q2 has “Steer Now” and × |
| 2a | Tap “Steer Now” → `input/send_now` q2 | Last-only edit sends q2 and leaves q1. Group edit sends both. Each input matches its own user message. |
| 2b | Tap × → `input/cancel` q2, with `all: true` for group recall | Confirmed row or rows return before the draft, attachments included. If already delivered, nothing is restored. |
| 2c | Wait | A tool boundary or later turn consumes the queued inputs according to the queue card. |
| 2d | Interrupt via E5 | An agent that sends on stop continues. A return restores the confirmed messages on the requesting client only. |
| 2e | A card holds the next two inputs at the bridge | Each has its own ×, neither has “Steer Now”. Resolving the card lets the agent take both. |

## E7 Create, complete, mail, close

| # | Event | On screen |
|---|---|---|
| 1 | An agent in s1 runs `cove create --agent codex --on mini "…"` → the hub does `session/create` on Mac mini, `ext` carrying `cove.created_by=s1` → ← s1's tool entry, s2 appears | In s1 “↳ Created Swift type generation”; s2's first item is s1's mail |
| 2 | An agent in s1 runs `cove create "…"` → s3, as above | In s1 “↳ Created Step 2 implementation” |
| 3 | ← s2 activity idle | The s2 row turns idle, pushing “Completed” as usual; nothing added in s1 |
| 4 | An agent in s2 runs `cove send s1 "…"` → ← s1 receives a message entry from s2 (origin=agent, from=s2) | s1 one mail; replaying the same entry doesn't repeat it |
| 5 | An agent in s1 runs `cove close s3` → the hub passes it to s3's node, 1 `session/close s3` | In s1 one ordinary tool row “Run cove close s3”; s3 enters the archive, the bottom “Closed just now by Contract v0 · Resume session” |
| 6 | Close s1 in the app → 1 `session/close s1` | Only s1 enters the archive, s2 unchanged |

## E8 Starting an agent by hand in the terminal manager (adoption)

| # | Event | On screen |
|---|---|---|
| 1 | The user types `claude` in the hc terminal t5 (folder `~/code/harbor`, no `ABP_SESSION_ID`): the first hook arrives at the node with `HC_TERMINAL_ID=t5`; the node checks the foreground process, connects t5, opens session s10, completing the conversation from the record file | — |
| 2 | ← session list subscription: one more s10 (Claude Code, harbor · main, summary `ext._cove.origin=adopted`) | On both ends' sidebars one more s10 row appears last under harbor · main, like an ordinary session, not marked “adopted”; not opened, the focus not moved |
| 3 | Open s10 → subscribing as an ordinary session | The conversation is the completed history; can send and answer cards; the desktop terminal surface is t5 |
| 4 | ← s10's process exits (`/exit` in the terminal) | s10 enters the archive; the shell in t5 remains, not in Cove |
| 5 | Another run: typing `claude` while the node is stopped | The hook lets it through at once, no such row in Cove; connects once the node is up, as in 2 |
| 6 | Another run: typing `claude` in Cove's own shell session s02 (harbor · main's zsh, terminal t2): the first hook arrives at the node with s02's `ABP_SESSION_ID`; the node recognizes the foreground switching to claude, connects t2, opens another session s12, completing the conversation from the record file | — |
| 7 | ← session list subscription: one more s12 (Claude Code, harbor · main), its summary carrying `ext._cove.shell_session = "s02"`, s02 still open | The s02 row disappears and s12 appears last under harbor · main. On desktop while viewing it stays on the terminal surface, the title bar switching to s12 and gaining “Chat / Terminal”; on iPhone with that s02 page open it switches in place to s12's conversation |
| 8 | ← s12's process exits (`/exit` in the terminal) | s12 enters the archive and the s02 row returns. The open page shows s02’s terminal surface |
| 9 | Another run: closing s12 in the app → 1 `session/close` s12; the node closes t2, claude and zsh ending together, s12 and s02 both wound up as closed | No confirmation; that row collapses, s12 and s02 both enter the archive; while viewing, on desktop the details switch to the neighboring session, on iPhone back to the list |
| 10 | Another run: in s02 first `cd ~/code/lantern` (another project imported on this device) and then typing `claude`: the node files it under lantern · main by claude's actual folder, connects t2, opens another session s13 | — |
| 11 | ← session list subscription: one more s13 (Claude Code, lantern · main), its summary carrying that it holds s02's terminal | Under harbor · main the s02 row collapses, and one more s13 row appears last under lantern · main; while viewing the selection follows over, the details as in 7; after s13 exits s02 returns to its original place under harbor · main |
| 12 | Another run: in s02 `cd ~/scratch` (a plain folder never imported) and then typing `claude`: the node registers `~/scratch` (a git repository registers the main checkout) and reports it, connects t2, opens another s13; ← the session list subscription has one more project scratch and one more session s13 | One more scratch title row appears last among this device's projects, s13 below it; the s02 row likewise collapses as in 11 |

An agent started in a terminal not in the terminal manager, like iTerm: the global hook doesn't recognize the terminal, exiting before reading stdin, producing no event.

## E9 Joining a domain: node enrollment and client pairing

A domain is an always-on hub plus the devices connected to it, a role (hub / node / client) being a device's one connection in this domain ([modules.md §4](../modules.md#4-devices)). The client connects only to the hub, not directly to each device; the device directory, enrollment, and heartbeat belong to the product (the ABP contract's `session.machine`), `hosts/list` / `hosts/changed` being the aggregator's methods, not used here. A node's join code and a client's pairing code are both issued by the hub, valid for 10 minutes, usable once; the pairing link carries the pairing code and the hub's certificate fingerprint, with no account or login.

| # | Event | On screen |
|---|---|---|
| 1 | The devices module node column header's “+ Add” → 1 `_cove/node/create_join` | In the drawer “Add Node” the install command (monospaced, copyable, carrying the hub fingerprint, not the join code), the join code (copyable), and a 10-minute countdown |
| 2 | Running this command on the new device, pasting the join code in when the script asks (not echoed): `cove` installs, `cove node join` exchanges for the node credential, connecting to the hub | — |
| 3 | ← the hub pushes a device change in the domain: one more device with a node | The node column gains one card, online; the new session page's device menu gains one |
| 4 | The countdown reaches 0 before connecting | Changes in place to “Expired · Regenerate”; after regenerating the previous join code no longer works |
| 5 | The client column header's “+ Pair” → 1 generation of a pairing code | The QR code, the link (copied on desktop, system share on iPhone), and a 10-minute countdown |
| 6 | Another device scans or opens the link → connects by fingerprint, checks the hub id → exchanges the pairing code for this client's credential (the hub stores only a hash) | The client column gains one card; this domain's sessions on that device start syncing; this pairing code changes in place to “Expired · Regenerate” |
| 7 | “Revoke Pairing” in the client drawer, confirmed once in a dialog → 1 `_cove/client/revoke` | This client card is gone, the same device's node card in this domain unchanged; that device receives `credential_revoked`, deletes this domain's local data, needing to pair again to use it |
| 8 | A device's connection drops, the heartbeat times out | Its card a hollow dot “Offline 1 day”, faded, only its line dashed; its sessions drawn with a hollow dot and a secondary row “build machine offline” |
| 9 | Hub unreachable | The frame header a hollow dot “Unreachable” and “Retry”; all lines dashed, cards shown from cache and faded, “+ Add” and “+ Pair” not pressable; no red for the whole domain |

## E10 Two questions in a row in one session

| # | Event | On screen |
|---|---|---|
| 1 | ← s1 / i3 / occ-a, pending, question; push notification id `i3:occ-a` | The bottom shows the question card, the lock screen notification locating occ-a |
| 2 | Mac → `interaction/respond` i3 occ-a option=1 | — |
| 3 | ← resolution answered, rev 1 | The receipt “Selected “on the Session” · Mac”; the `i3:occ-a` notification withdrawn |
| 4 | ← s1 / i4 / occ-b, pending, question | The new question card; the previous receipt still there |
| 5 | Tapping the old notification not yet withdrawn | Enters s1, scrolled to occ-a's receipt, the bottom still occ-b's question card, sending no answering request |
| 6 | Mac → `interaction/respond` i4 occ-b option=2 | A second receipt; the two independent |
| 7 | ← `interaction_updated` i3 rev 2 (the agent's records correcting the first question's conclusion) | Only the first receipt's content changes |

## E11 Send errors and resend

| # | Event | On screen |
|---|---|---|
| 1 | s3 idle, press send → `session/prompt` input_id=m1 “run smoke” | The bubble appears on the press, joined below the preceding text and scrolled to the bottom; after the hub confirms receipt a “Thinking” row appears below the bubble; no “Sending” written |
| 2 | s3 running, two more written and queued → `session/prompt` when_busy=queue, q1 “look at the logs too”, q2 “then commit” | Two rows above the composer |
| 3 | ← `user_message` m1 delivery=unknown; ← `queue_paused` reason=delivery_unknown | One row below the m1 bubble “Couldn't confirm that Codex received this message · Resend”; the two queued rows as they are, no text written; neither inside nor outside the composer “The message queue is paused” |
| 4 | Tap “Resend” → check m1's pause reason, id, and version → `input/resume` | m1 isn't input again, q1 and q2 sent in order |
| 5a | Sent to the offline Mac mini → ← error `host_unreachable` | Below the bubble “Couldn't send: Mac mini is offline”, no “Resend”; “Resend” appears once the device is back |
| 5b | The hub disconnected, 8 seconds of grace passed without connecting | Each of the several sent during this time gets one row below “Couldn't send: the hub didn't respond”, the bottom collapsing to a narrow bar; each gets “Resend” once connected |
| 5c | The command table hasn't arrived, `/model` is rejected by `command_interactive`, choose another service and send m3 | Below the original bubble a hint to operate in the terminal, no “Resend”. m3 sent normally, the model-switch receipt appearing only once above m3 |

## E12 Agent stopped on its own screen

| # | Event | On screen |
|---|---|---|
| 1 | A new Codex session s12, Codex stopped at “Hooks need review”: ← `interaction_updated` s12 / i20 / occ-a, pending, kind=dialog, title “Hooks need review”, options: “Trust all and continue” (`persists`), “Review hooks”, “Exit” | Confirmation card: the first row “Confirmation”, the title and description following the text, three numbered rows; the focus on the item selected on the screen; an amber dot at the end of its row, pushing “Confirmation requested: Hooks need review” |
| 2 | The earlier “Hello” | In the conversation as usual, no text written; the card waits, delivered only after the screen passes |
| 3 | Tap “Trust all and continue” | Those three rows turn into “Write to config: Trust all and continue” + “Confirm”, “Cancel”, the focus on “Cancel”, 0 requests |
| 4 | Tap “Confirm” → `interaction/respond` i20 occ-a, with `allow_persist: true` | — |
| 5 | ← resolution, by.route=client, ext={device:Mac, via:app} | The card is removed, the receipt “Selected “Trust all and continue” · Mac · time”; “Hello” delivered |
| 6a | Another run: the screen is already gone before the keypress, ← error `dialog_gone` | The card's last row a red icon + one sentence + “Retry”, the card not removed |
| 6b | Another run: answerable only in the terminal (`client` not among `answerable`) | No option rows on the card, the last row “Answer in the terminal” + “Open terminal” on desktop; on iPhone “Answer in the terminal on your computer” |
| 7 | Another run: Codex stopped on an unrecognized screen, motionless past the backend's set duration, the hub reporting “stopped on a screen” | The bottom collapsing to a narrow bar “Codex is waiting on a screen” + “Open terminal” on desktop (on iPhone “…, continue in the terminal on your computer”); the draft held back |
| 8 | Handling that screen in the terminal | The narrow bar disappears, the composer expands back to normal, the draft still there |
| 9 | Another run: a `form` whose title is “form asks for input” and description “Please enter your details” | Both ends push “Confirmation requested: form asks for input” |
| 10 | A screen confirmation or form with only the description “Please enter your details” | Both ends push “Confirmation requested: Please enter your details”. When the title arrives late it updates silently to “Confirmation requested: title” |
| 11 | A screen confirmation or form with neither title nor description | Both ends push “Waiting at a screen” |
