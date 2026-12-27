# Sync

A client keeps a local copy of each session it shows. It gets the copy with `session/subscribe`, either as a snapshot or as a replay of the events it missed, and then keeps it current by applying numbered events in order. Positions in a session's event stream are cursors `{epoch, seq}`: the epoch changes whenever the bridge rebuilds the timeline, and a client that sees another epoch always starts over from a snapshot. Older turns are read in pages from the store's projection. This document covers cursors and epochs, subscribing, history pages and folding, rebuilds and reset notifications, and the rule that nothing reaches a client before it is stored.

Related: [wire.md](wire.md) · [sessions.md](sessions.md) · [timeline.md](timeline.md) · [input.md](input.md) · [interactions.md](interactions.md) · [terminal.md](terminal.md) · [capability cards](../capabilities/) · [scope](../scope.md)

## Types

The types are zod schemas in `@agent-bridge/protocol`; their JSON Schema is in [`schema/`](../../schema/).

| Type | Schema file | What it is |
| --- | --- | --- |
| `Cursor` | `packages/protocol/src/common.ts` | A position in an event stream: `epoch` and `seq` |
| `EventEnvelope` | `packages/protocol/src/event.ts` | Parameters of `session/event`: `session`, `epoch`, `seq` and the `event` |
| `SubscribeFilter` | `packages/protocol/src/event.ts` | What a subscription leaves out (`sync.filter@1`) |
| `SubscribeResult` | `packages/protocol/src/event.ts` | Result of `session/subscribe`: `mode: "replay"` or `mode: "snapshot"` |
| `SessionSnapshot` | `packages/protocol/src/event.ts` | The session object and the tail of its timeline at a cursor |
| `ResetReason` | `packages/protocol/src/event.ts` | Why a client must start over |
| `HistoryResult` | `packages/protocol/src/event.ts` | Result of `session/history`: one page of older turns |
| `TurnFold` | `packages/protocol/src/event.ts` | Summary of a folded turn (`history.fold@1`) |
| `TurnResult` | `packages/protocol/src/event.ts` | Result of `session/turn`: one turn in full |
| `SessionReset`, `SessionSynced` | `packages/protocol/src/event.ts` | Parameters of `session/reset` and `session/synced` |

The parameters of `session/subscribe`, `session/history` and `session/turn` are in `packages/protocol/src/methods.ts`. The client-side rules below are implemented by `applyEnvelope`, `mergeHistory` and `expandTurn` in `packages/protocol/src/reducer.ts`, and by the client engine in `@agent-bridge/client`.

| Method or notification | Capability | Result or parameters |
| --- | --- | --- |
| `session/subscribe` | none; `filter` needs [`sync.filter@1`](../capabilities/sync.filter@1.yaml), `fold` needs [`history.fold@1`](../capabilities/history.fold@1.yaml), `terminal: true` needs [`terminal.view@1`](../capabilities/terminal.view@1.yaml) | `SubscribeResult` |
| `session/unsubscribe` | none | `{}` |
| `session/history` | none; `filter` needs [`sync.filter@1`](../capabilities/sync.filter@1.yaml), `fold` needs [`history.fold@1`](../capabilities/history.fold@1.yaml) | `HistoryResult` |
| `session/turn` | [`history.fold@1`](../capabilities/history.fold@1.yaml) | `TurnResult` |
| `session/event` (notification) | none | `EventEnvelope` |
| `session/reset` (notification) | none | `SessionReset` |
| `session/synced` (notification) | none | `SessionSynced` |

## Cursors and epochs

- `epoch` is the timeline generation. It starts at 1.
- `seq` numbers the events within one epoch, from 1, increasing by exactly 1 per event. `seq: 0` means "before the first event".
- Every `session/event` notification carries the session, its `epoch`, its `seq` and the event.
- Raw records have their own number, `raw_seq` (see [overview.md](../overview.md#the-three-planes)). It is never mixed with the event `seq`.

The epoch goes up by one when the new timeline is not a continuation of the old one:

- **rewind**: the decoder reports that the agent rewound (the user did it at the terminal, or a client asked with `session/rewind`, see [input.md](input.md#rewind-edit-and-resend-fork));
- **a new decoder version**: the stored timeline was made by another decoder version;
- **a repair**: the bridge decodes the raw records again;
- **unreadable events**: the stored events cannot be read, and the bridge decodes the raw records again.

In a new epoch `seq` starts again at 1. The bridge makes the first events of the new epoch itself:

- The first event is a `session_updated` with the whole session object, so the store alone can rebuild the session.
- After a rewind, the bridge reads the current projection, drops the turns from the rewind point on, and emits the turns, items and interactions it keeps, then the open pending inputs. It does not decode again.
- After a decoder change, it decodes the stored raw records again into the new epoch.
- Objects with a `rev` start again at `rev: 1` in a new epoch. A client never compares a `rev` from one epoch with a `rev` from another.

The product may delete older epochs' events and projection rows once a new epoch begins (the `begin_epoch` output).

### Applying an event

A client compares the **epoch first**, then the seq (`applyEnvelope`):

| The envelope's epoch and seq, against the local cursor | Meaning | What the client does |
| --- | --- | --- |
| another epoch, whatever the seq | the timeline was rebuilt | drop the session's local state and subscribe again **without** `after` |
| same epoch, `seq` ≤ local seq | a duplicate | ignore it |
| same epoch, `seq` = local seq + 1 | the next event | apply it and move the cursor |
| same epoch, `seq` > local seq + 1 | a gap | subscribe again with `after` set to the local cursor; during a replay, subscribe again without `after` |

An event of another epoch is never a duplicate, whatever its `seq`: a new epoch's `seq: 1` is not an old event. An event type the client does not know still moves the cursor and changes nothing.

## Subscribing: snapshot or replay

`session/subscribe` starts receiving a session. Its parameters:

- `after`: the cursor of the last event the client applied. Absent means "give me a snapshot".
- `tail_turns`: how many recent turns the snapshot holds at most. Default the bridge's `tail_turns` (20).
- `terminal`: also attach to the terminal plane ([terminal.md](terminal.md)). On a session without a terminal the result simply has no `terminal`.
- `filter`: what to leave out (`sync.filter@1`, [below](#filters)).
- `fold`: fold finished turns in the snapshot (`history.fold@1`, [below](#folding)).

Subscribing again on the same connection replaces the earlier subscription of that session, including its terminal channel. `session/unsubscribe` ends the subscription and detaches the terminal.

### The two results

`SubscribeResult` has two modes. Clients MUST handle both; the bridge decides which one it sends.

- **`replay`**: carries the bridge's current `cursor`. The missed events from `after` up to that cursor follow as `session/event` notifications, then exactly one `session/synced` with the cursor. `session/synced` comes even when zero events were missed. Live events follow after it.
- **`snapshot`**: carries a `SessionSnapshot`. Live events after the snapshot's cursor follow directly; there is no `session/synced`. When `after` was given and the bridge did not replay, `reset` says why.

The bridge replays when all of these hold, and sends a snapshot otherwise:

- `after.epoch` is the current epoch;
- `after.seq` is not past the latest event;
- the latest `seq` minus `after.seq` is at most `replay_max` (default 500);
- every missed event is still in memory or in the store.

Events older than what the bridge keeps in memory are read from the store. If the store lacks some of them, the client gets a snapshot with `reset: "cursor_expired"`; if the read fails, a snapshot with `reset: "unreadable"`.

### Reset reasons

`ResetReason` is a closed set. A client has only one way to recover, so the reason is for display and diagnostics.

| Reason | Meaning |
| --- | --- |
| `epoch_changed` | The epoch changed: the timeline was rebuilt (new decoder version, repair, unreadable store). |
| `rewound` | The epoch changed because the agent rewound. |
| `cursor_ahead` | The client's cursor is newer than the bridge's latest event (it came from another bridge, or data was lost). |
| `cursor_expired` | The cursor is too old: the missed events are not kept any more, or there are more than `replay_max` of them. |
| `gap` | The bridge is missing events (a store failed). |
| `unreadable` | Stored events could not be read. |

A subscription without `after` never carries a `reset`. When `after` names another epoch, the reason is `rewound` if the current epoch began with a rewind, else `epoch_changed`.

### The snapshot

`SessionSnapshot` holds:

- `session`: the whole session object (state, capabilities, configuration, context, …), see [sessions.md](sessions.md#the-session-object).
- `cursor`: the position the snapshot stands at. Events after it follow.
- `turns`: the last `tail_turns` turns, oldest first. The newest turn is always last. Together with their items and interactions they are never larger than half of `max_frame_payload`: when they would be, the snapshot holds fewer turns, or only the newest items of a newest turn that is too large by itself, and `before` leads to the rest, as on a [history page](#history-pages).
- `items`: the items of those turns, sorted by `pos`.
- `interactions`: the interactions of those turns, **plus every interaction still waiting for an answer, wherever it is**. An open interaction is never outside the snapshot.
- `inputs`: every pending input that is not over (`queued`, `sending`, `unknown` and retryable `failed`), whatever the paging ([input.md](input.md#pending-inputs)).
- `has_more_before` and `before`: whether older turns exist, and the opaque token for `session/history`.
- `status`: the latest transient status, only for clients that declared `session.status@1`.
- `folds`: with `fold: true`, one `TurnFold` per folded turn.

The snapshot's turns, items and interactions are read from the store's projection, the same source as history pages.

### Client rules

- There is one way to recover: drop all local state of the session and take a new snapshot. A client never stitches a partial replay onto its state.
- The first snapshot after a (re)connection is taken as it is. A client MUST NOT reject it by comparing it with what it had.
- If a gap or another epoch shows up during a replay, the client subscribes again without `after`.
- If `session/synced` names a cursor that is not the client's local cursor after applying the replay, the client subscribes again without `after`.
- An event type the client does not know moves the cursor.
- An update (`turn_updated`, `item_added`, `item_updated`, `interaction_updated`) for a turn the client has not loaded, for example a sub-agent call started long ago that just finished, is ignored. The exception is an interaction that still waits for an answer: it is always kept. A history page brings the latest version of everything else.
- Updates carry whole objects with a `rev`; a client keeps the copy with the higher `rev` ([overview.md](../overview.md#update-semantics)).

### Filters

With `sync.filter@1` a subscription can leave things out (`SubscribeFilter`): item types (`exclude_item_types`, for example `reasoning`), tool call kinds (`exclude_tool_kinds`), hidden items (`exclude_hidden`), and items of sub-agents (`exclude_subagent_items`; the calls that started them stay).

- Snapshots and history pages do not contain the items left out.
- In live events and replays, an `item_added` or `item_updated` about an item left out is replaced by a `filtered` event that names the event type and the item. It only moves the cursor, so `seq` stays continuous.
- The filter is fixed when subscribing. To change it, subscribe again.
- Small clients (a watch, for example) use it to save traffic. Filtering is bridge logic and works the same for every agent.

## History pages

`session/history` reads older turns:

- `before`: the token from the snapshot or from the previous page. Tokens are opaque.
- `turns`: at most this many turns. Default `history_page_turns` (20).
- `epoch`: the client's current epoch. If it is not the session's, the answer is `epoch_changed` and the client subscribes again. A token from another epoch is `invalid_params`.
- `filter` and `fold`: clients SHOULD pass the same values as in their subscription. A `filter` without `sync.filter@1` gives `capability_missing`.

`HistoryResult` holds `turns`, their `items` sorted by `pos`, their `interactions`, `has_more_before`, the next `before` token and, with `fold`, the `folds`.

- Pages are read from the store's **projection**: the bridge writes the latest version of every turn, item and interaction into it by id. Paging back never scans the events from the first one, and late updates (a tool call of turn 10 that finished much later) are already in it.
- Pages go by turns: a page holds at least one whole turn. When one turn is too large, the bridge splits it into several pages by bytes, and the token points inside the turn. A page is never larger than half of `max_frame_payload`.
- A page may arrive interleaved with live events. Items and interactions in it are merged by `rev`: the higher one wins (`mergeHistory`).

### Folding

With `history.fold@1` and `fold: true`, a finished turn keeps only its user messages, top-level async deliveries, its last top-level agent answer and its interaction items. The other items are summed up in a `TurnFold`:

- `hidden_items`: how many items were left out;
- `tool_counts`: tool calls by kind;
- `tool_names`: the tool names used, at most 10;
- `changed_files`: files changed by edits;
- `errors`: failed tool calls and error items;
- `reasoning`: whether the turn had reasoning.

A running turn is never folded. A turn with nothing to hide gets no `TurnFold`.

`session/turn { session, turn, epoch }` expands one turn: it returns the turn with all its items and interactions (`TurnResult`), and the client replaces the folded turn with it (`expandTurn`). An epoch that is not the session's gives `epoch_changed`; an unknown turn gives `unknown_turn`.

Folding is computed by the bridge from the projection. It does not depend on the agent, so every session can offer it.

## Rebuilds and reset notifications

`session/reset { session, epoch, reason }` is a notification. The bridge sends it to every subscriber of a session when a new epoch starts, and when it knows it lost events of the session.

- The bridge sends it before any event of the new epoch.
- After it, the bridge sends that subscriber nothing more about the session's events until the client subscribes again.
- A client that gets it drops the session's local state and subscribes again without `after`.
- After a rewind every client gets `session/reset { reason: "rewound" }` and takes the recent turns again. Rewinds are rare, so this cost is accepted.

`session/synced { session, cursor }` ends a replay; live events follow.

## Store before send

A frame that carries stored state is sent only after its session's earlier stores are done. This covers events, snapshots, history pages and answers to requests about a session.

- If one of those stores fails, the frame is not sent; so is any such frame of the session that was queued before the failure and not sent yet. An answer caught in that window is dropped too: the client's request times out and it asks again.
- The bridge learns of the failure at once and sends the session's subscribers `session/reset { reason: "gap" }`. It remembers the lost `seq`: a later resume from a cursor before it gets a snapshot with `reset: "gap"`, never a replay with the hole in it.
- Transient notifications (`session/status`, `session/item_stream`, `terminal/state`, `terminal/input_dropped`) and terminal output frames do not wait for stores. Terminal output frames still keep their place among the frames about the same session.

## Examples

A small client that leaves out reasoning reconnects and asks for what it missed:

```json
{
  "jsonrpc": "2.0",
  "id": 12,
  "method": "session/subscribe",
  "params": {
    "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d",
    "after": { "epoch": 2, "seq": 118 },
    "filter": { "exclude_item_types": ["reasoning"] }
  }
}
```

The bridge replays two events (the first, about a reasoning item, as a placeholder), then marks the end of the replay. The second replayed event is not shown:

```json
{ "jsonrpc": "2.0", "id": 12, "result": { "mode": "replay", "cursor": { "epoch": 2, "seq": 120 } } }
```

```json
{
  "jsonrpc": "2.0",
  "method": "session/event",
  "params": {
    "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d",
    "epoch": 2,
    "seq": 119,
    "event": { "type": "filtered", "event_type": "item_added", "item": "it-41" }
  }
}
```

```json
{
  "jsonrpc": "2.0",
  "method": "session/synced",
  "params": { "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d", "cursor": { "epoch": 2, "seq": 120 } }
}
```

The user rewinds at the terminal. Every subscriber is told to start over:

```json
{
  "jsonrpc": "2.0",
  "method": "session/reset",
  "params": { "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d", "epoch": 3, "reason": "rewound" }
}
```

The client pages back through older turns:

```json
{
  "jsonrpc": "2.0",
  "id": 13,
  "method": "session/history",
  "params": { "session": "01938f6e-7a1c-7b2e-9c4d-5e6f7a8b9c0d", "before": "3.212", "turns": 10, "epoch": 3 }
}
```
