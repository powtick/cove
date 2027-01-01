# Inbox

The **inbox** (「收件箱」) holds what waits for the person, one entry for each matter: requests, errors, and work that ended. It is the built-in hub module `inbox`: switched off in the hub configuration, `inbox/*` returns `module_disabled` and clients show no inbox.

It lives on the hub (`hub/modules/inbox/`). Nodes and ABP know nothing of it, and nothing is added to what an agent reads or writes. There is no command for agents to put something in: an agent that needs the person asks its own question, and stops.

## 1. What is in it

| Kind | Comes from | Leaves when |
|---|---|---|
| `pending` | A permission, plan approval, question, form or screen confirmation that waits; and a question of Codex that it asked while it went on working | It is answered anywhere, or cancelled. The second sort can also be ticked off and leaves on the next ordinary message the person sends in that session |
| `error` | A turn that failed, a message that did not arrive, a run of an automation that failed | The session works again, the message is sent again, or the person ticks it off |
| `done` | A turn's regular end that is the person's to know, and an automation's run that went well unless its task has `report` off | The person looks at that session, ticks it off, or writes in the session. Put off, looking leaves it |

- **Async questions** have `kind: pending`, `interaction_kind: question`, `waits: false` and the message item id as `request`. An answer carrying `_cove_async.reply_to` settles only the question it names. It still clears a prior end or error. A later ordinary message from the person (`moved` with `person: true`) takes earlier open and deferred questions to `gone`. Both live delivery and startup compare the question time with the original input’s `created_at` from `input_updated` by session and `input_id`. A message queued before a question cannot settle it when the agent takes it later. Without a matching input, use the message time. A letter, a new turn or an agent continuing leaves them alone. A question that blocks the agent still needs an explicit answer.
- **Plugin events** use `kind: pending`, `interaction_kind: plugin_event` and `waits: false`. They count as pending and can be put off or ticked off. `request` identifies the latest event, `event` contains its type, actor and source names, test flag and group count. The latest receipt id is the card's `through` boundary. Read the card by `event` for its `entry_count`. Page older items with `plugin/events` filtered by `entry` and `through`. Manual delivery sends `entry` and `through` even if no older page has been read. The hub checks the whole prefix before dispatch and consumes only those members on success. Arrivals before or during dispatch remain on the same row.
- **Plugin decisions** come from the [hub's tool gate](plugins.md#one-decision-per-call). An entry keyed by `plugin/<id>` has `interaction_kind: plugin` and `request` equal to its id. It counts as pending and cannot be ticked off while awaiting a decision. Outside a session, the row identifies the device when available and the plugin and action by their display names. The entry includes the installation id, name and current icon from the hub. Removal leaves the name and no image. The app fetches the full structured card separately. Choice validation precedes the conditional claim. A revision request sends the person's note to the agent. Pending plugin entries survive switching the inbox off and back on. Both reading a card and claiming it check the expiry time. Completion clears the row on delivery or leaves a receipt for the person. Errors remain until explicitly dismissed. Later session turns do not clear these receipts.
- **Whose end it is** is the rule of notifications, in one place for both ([push.md](push.md#triggers-and-filtering), `sessions/starter.ts`). One line differs: a topic's main session that a background task woke and that has something to say is in the inbox, and does not ring.
- **What the person watched happen is not in it**: an end while the session is on screen, or seen by the time the hub reads it. Requests and errors always are.
- **What the person looks at afterwards leaves as well**: an open `done` entry is `gone` when a client reports its session on screen (`presence/report` with `active`), and when `session/mark_seen` reaches its `event_at`. Both count whichever page or device the session was opened from; the report covers closed sessions, which clients do not mark. At its start the hub does the same for ends seen before. Every other entry only shows that it was looked at (`seen`, from how far the session or the task has been seen) and stays.

## 2. One entry for each matter

An entry is found again by its `key`; `fold.ts` works out what a page of events changes, without the database.

- A card: the request. Its title may arrive late, which changes the entry in place. Shown again (another `occurrence`), it comes back by itself, put off or not.
- How turns end: one entry for each session. A newer end takes the place of the one before; a reply that comes late fills it in, and does not bring back what is ticked off.
- An automation's run: one entry, by the run's id. A failed turn of a run is its session's `error`, once. A failed event run includes its saved event title. The loop limit leaves a failure that opens the paused automation.
- Plugin events group on installation, source id and key. An absent key always starts a new row. The greatest event time wins, with hub id as the tie-breaker. An arrival wakes a deferred group. After completion the next arrival starts a new group and closes the undo window for the previous row. Narrowing or disabling a rule, removal and 30-day expiry remove affected members and rebuild surviving rows. Widening a rule never imports history.
- States: `open` and `later` are listed. `done` is ticked off and can be taken back. `gone` was dealt with or overtaken: over for good. Entries that are over are remembered for 90 days, so that reading a session again brings nothing back.

## 3. Reading the sessions

The inbox reads the same committed events as notifications (`sessions/follower.ts`), behind a cursor of its own, `inbox_epoch` and `inbox_seq` of `sessions`. Entries and the cursor are written in one transaction: a hub that stops in between goes on where it was. One that fails is tried again every minute and holds up neither notifications nor other sessions.

- **At the first start** (`begin.ts`), before the hub takes anything new, the inbox is filled with what waits right now, unanswered questions of Codex included. The cursor goes to the end, and `inbox_since` keeps ends and errors from before out for good. At startup the hub checks sessions with outstanding async questions for later personal messages as well, including replies already read by an earlier hub. Nothing rings.
- **With the module off** entries and cursors are removed; turned on again, it begins anew.
- Notifications do not depend on it, nor it on them. Where the person is (`hub/presence.ts`) is known to both.

## 4. Operations and topic

The columns are those of [api.md §3](api.md#3-operations) and [§4.2](api.md#42-_covewatch-the-remaining-topics).

### 4.1 Operations (`_cove/inbox/*`, M9)

| Operation | Parameters → return | Errors | Who | Page | Screen |
|---|---|---|---|---|---|
| `inbox/list` | `{ after?, limit? }` → `{ items: InboxEntry[], next?, cursor }`, the newest first, `open` and `later` | — | C | Paginated | Inbox |
| `inbox/done` | `{ entry, version }` or `{ entry, through }` → `{ entry, remaining? }` | — | C | — | Inbox (✓) |
| `inbox/later` | `{ entry, version }` or `{ entry, through }` → `{ entry, remaining? }` | — | C | — | Inbox (Later) |
| `inbox/restore` | `{ entry, version }` → `{ entry }`: back to `open`, put off or ticked off | — | C | — | Inbox (Undo, Move Back) |

- A plugin card sends `through` instead of `version` for Done and Later. It must identify a member of this live group. Only receipts up to and including that id change state. If newer events arrived, `entry` is the handled part with its own undo version and `remaining` is the original row with the newer events and their count. Both changes publish together. A fresh arrival wakes parts put off for the same thread together.
- For list actions, an entry that changed since the person saw it stays as it is: `conflict { current }`, or without `current` when it is over. So nobody ticks off what they have not seen. Ticking off one that `waits` is `forbidden`.
- With the module enabled the clients use only open entries in the synchronized list for automatic question cards. A missing entry can be over or still on its way. Either way the message can open the question manually. × calls `inbox/done` and Later calls `inbox/later`, each with the entry id and version.
- Answering and replying are no operations of the inbox: `interaction/respond` and `session/prompt` do it, and the entry goes by itself.

```ts
InboxEntry = { id, kind: "pending" | "error" | "done", state: "open" | "later" | "done", version: int, session?, task?, topic?, request, occurrence,
               interaction_kind?, waits: boolean, background?, reason?, preview?, title, device?, agent?, at, seen: boolean }
             // request and occurrence as in a notification (§1 there), so a client finds the card or the turn. Texts are as written, never summed up; a permission's is its command or file.
             // title: the session's title, or the task's name. device: its name. seen: looked at since. done only in the answer that says so
```

### 4.2 Topic

| topic | key | Where the initial value comes from | What is pushed | When pushed | M |
|---|---|---|---|---|---|
| `inbox` | — | `inbox/list` | The whole `InboxEntry` / removed ids | An entry comes, changes, is put off or looked at; one that is no longer listed is a remove | M9 |

## 5. Table

`inbox_entries` (`0008_inbox.sql`)

| Column | Type | Constraint |
|---|---|---|
| `id` | `text` | PK |
| `key` | `text` | not null; unique. The matter (§2) |
| `kind` | `text` | not null; check `in ('pending', 'error', 'done')` |
| `session_id`, `task_id` | `text` | FK → `sessions(id)`, `tasks(id)` on delete cascade; at least one unless `interaction_kind` is `plugin` or `plugin_event` |
| `event_group`, `event_notice`, `event_details` | `text`, `text`, `jsonb` | Nullable grouping and push ids and a compact display summary |
| `request_id`, `occurrence`, `revision` | `text`, `text`, `bigint` | not null. As in `notifications` |
| `interaction_kind`, `background`, `reason`, `preview` | `text`, `jsonb`, `text`, `text` | nullable |
| `waits` | `boolean` | not null. The agent stands still until it is answered |
| `state` | `text` | not null; check `in ('open', 'later', 'done', 'gone')` |
| `version` | `int` | not null default 1; moves with every change |
| `event_at`, `created_at`, `updated_at` | `timestamptz` | not null. `event_at` orders the list |

- Indexes: `(event_at desc, id desc)` of the listed, `session_id`, `task_id`, and `updated_at` of those that are over for `cleanup_inbox`.
- `sessions` got `inbox_epoch`, `inbox_seq` (default 0; null until the inbox has begun with a session that was there before it) and `inbox_since`.
