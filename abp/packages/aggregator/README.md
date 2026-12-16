# @agent-bridge/aggregator

Several bridges shown to clients as one bridge (`bridge.hosts@1`). A product runs one aggregator per trust domain (a hub): clients connect to it and see every session of every machine, act on any of them and attach to their terminals. It can keep a copy of a bridge's sessions (a mirror), or keep the bridge's whole store, so that its machine keeps none (hosted, `bridge.hosted_store@1`). The rules are in [Aggregators](../../spec/protocol/sessions.md#aggregators); this package implements them.

Like the bridge it is plain computation. `AggregatorEngine` is a pure state machine: client bytes, upstream bytes, store answers and the time go in, the frames to send and the I/O to do come out. `Aggregator` is its driver: it carries the outputs out through interfaces the product implements. Which bridges sit behind it, how the product reaches and authenticates them, and who may use the aggregator are the product's; the aggregator checks no permissions.

```ts
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";

const aggregator = new Aggregator(new AggregatorEngine({ server: { name: "atrium-hub" } }), {
  clients,   // the hub's client connections, as for a bridge
  upstreams, // open(link, host) / send(link, bytes) / close(link): the product's connections to the bridges
  store,     // a Store (the bridge's interface) for mirrors: the product's own
  clock: { now: Date.now },
});
await aggregator.addUpstream({ host: { id: "laptop-7f3a", name: "Laptop" } });
await aggregator.addUpstream({ host: { id: "server-1c9e", name: "Build server" }, mirror: true });
await aggregator.addUpstream({ host: { id: "desktop-42d0", name: "Desktop" }, hosted: true }); // keeps no store: the aggregator keeps it
// Bytes from an upstream connection: aggregator.onLinkBytes(link, bytes); it closed: aggregator.onLinkClosed(link).
// Clients: onClientConnected / onClientBytes / onClientClosed, as with the bridge. Call tick() every few hundred ms.
```

## How it talks to the bridges

- **One connection of its own per bridge** (the control link). The aggregator initializes it, watches the bridge's session list and keeps every summary, and holds the mirror's subscriptions. When it closes, the bridge is unreachable; the aggregator asks to connect again, waiting 1 s, then twice as long each time, up to 30 s.
- **One more per client connection and bridge, opened when needed** (a leg). A client's session methods, subscriptions and terminals for that bridge go over its leg, so the bridge itself does everything that is per connection: filters, folding, `tail_turns`, replays, client capabilities, terminal channels. The aggregator renumbers terminal channels per client connection, and names connections in `controller` and `typing` the way the client knows them (its leg's connection becomes the client's own). A client that falls behind on terminal output skips it and gets a new picture on the same channel once it drained; if it controlled the terminal, the aggregator takes control again for it, at its size.
- **Heartbeats are per link.** The aggregator sends [`ping`](../../spec/protocol/wire.md#ping) after one interval without sending bytes on an initialized control link, leg or open store link. Control links and legs use the shorter of `pingIntervalMs` and the interval the bridge advertised on that connection. The store link uses `pingIntervalMs` until the host's control link initializes, then follows its interval even across store reconnects. Each link allows one unanswered ping and closes after `pingTimeoutMs` without receiving bytes.
- Session ids, cursors and events are never rewritten; nothing is parsed into types on the way through.

The product connects: the engine outputs `link_open { link, host }`, and `Upstreams.open(link, host)` resolves once bytes can be sent, or rejects. A bridge must report the host id the product gave (or none); another id makes it `incompatible`.

## What clients get

| | |
| --- | --- |
| `initialize` | The aggregator's own `server` and `connection`; for the limits the bridges enforce (`max_input_bytes`, `max_ext_bytes`, `max_frame_payload`) the smallest of the reachable bridges', the pings the aggregator's own. The bridge capabilities are the union of the bridges' (parameters of a key several bridges declare are merged: arrays joined, entries with an `id` once), plus `bridge.sessions@1` and `bridge.hosts@1`. |
| `sessions/list` | Answered from the summaries the aggregator keeps of every bridge, newest activity first; the page token is the aggregator's own. `host` limits it to one bridge. They are kept in memory and ordered for each call: fine for a hub of a few machines with thousands of sessions each, not for many more. |
| `sessions/watch`, `sessions/changed` | The aggregator's own list stream: its own `{epoch, seq}`, every bridge's changes in one sequence. A bridge whose list stream skips or starts over is listed again; only the differences are pushed. |
| `hosts/list`, `hosts/changed` | One `HostInfo` per bridge: status, last frame, protocol version, its own capabilities, whether it is mirrored. `hosts/changed` goes to every client when a bridge's status or capabilities change. |
| Session methods | To the session's bridge, over the client's leg. `session/create` and `sessions/import` go to the bridge their `host` names; without one, `create` needs exactly one bridge that can create, and `import` runs on every bridge that can import and adds up the counts. |
| Extension methods | By `host`, then by `session`, then to the product's handler on the aggregator (`extensions`), else `-32601`. Parameters and results unchanged. |
| Extension notifications | From a bridge's control link: one that names a `session` goes to that session's subscribers; one without goes only to the product (`notice.kind === "extension"`). One a bridge sends on a client's own leg goes to that client; a bridge that sends a notification on all its connections reaches a subscriber twice. |

## When a bridge goes away

- Its sessions are pushed with `presence: "unknown"`, `activity: "unknown"`, `fresh: false`. Methods that change something, the terminal and `item/content` answer `host_unreachable` (`retryable: true`).
- **Without a mirror**: subscribers get `session/reset { reason: "gap" }`; subscribing answers `host_unreachable` until the bridge is back. Once it is, the aggregator lists it again (the real states are pushed) and clients subscribe again.
- **With a mirror**: subscribers are not reset; the mirror holds them. `session/subscribe`, `session/history` and `session/turn` are answered from the copy, its session object showing `presence: "unknown"`, `fresh: false`. Once the bridge is back, the mirror catches up with an `after` cursor and the missed events follow, cursors continuous; terminals the client had come back on the same channel with a new picture. A client that took the copy's snapshot while the bridge was away gets one `session/reset` then, so that it sees the real state. If the bridge began a new epoch or lost events meanwhile, the mirror's clients start over.

## Mirrors

`addUpstream({ host, mirror })`: `true` mirrors the sessions that are not archived, except those the bridge never opened (imported, history never read: no `last_turn`, not running), which are mirrored once the bridge's list shows them active or a client subscribes to them through the aggregator. A `MirrorScope` says otherwise: `archived: true` adds archived ones, `unopened: true` the never-opened ones, `activeWithinMs` keeps only recently active ones. The scope is product configuration; `HostInfo.mirror` stays a boolean.

- The mirror keeps its copy in the product's `Store`, with the bridge's semantics: events unchanged (same epoch and seq), the projection, the summary table. Raw records and terminal logs are not mirrored.
- A bridge replays only the last events of a session; the mirror usually starts from a snapshot. The snapshot is its **base**: stored as one record at the snapshot's seq (`_mirror_base`, an event type of its own that never reaches a client), the bridge's events follow it. A replay is served only after the base; an older cursor gets a snapshot.
- Sessions are subscribed for the first time a few at a time (`mirrorConcurrency`, default 4), the most recently active first; older history is then copied page by page in the background, under the same limit. Nothing waits for it: until a session's history is copied, the copy's history pages end early.
- After the aggregator restarts, a mirrored bridge's sessions are listed from the store before the bridge answers, and reads are answered from it. Once the bridge answers, the mirror finds in its projection how far back it copied history (a halving search of one-turn pages) and copies only what is older; a base taken again within an epoch (after a gap) has its history copied again whole, since a hole between two bases cannot be seen.
- When a bridge's list removes a session, the aggregator outputs `mirror_forget` and calls `AggregatorIo.forget(session)`: the product deletes the copy from its store.
- A failed write: the session's mirror clients start over, and the mirror starts over from a new snapshot after 1 s, then twice as long each time up to 1 min, having read where the store really ends (a base that cannot go at the snapshot's seq goes at the next event). Writes failing together count once. After `mirrorRetries` failures in a row (default 5; ten quiet minutes reset the count) it stops mirroring that session until the aggregator restarts, with an `error` notice `mirror_stopped` naming the session and the last failure.

## Hosted stores

`addUpstream({ host, hosted: true })`: the bridge keeps no store of its own but runs on a `ShippedStore` (`@agent-bridge/bridge`), and the aggregator keeps its store in its own `Store`, raw records and terminal logs included (`bridge.hosted_store@1`, `HostInfo.hosted`). The rules are in [Hosted stores](../../spec/protocol/sessions.md#hosted-stores).

- **The store link.** Besides its own link and the clients' legs, the aggregator asks for a store link (`link_open` with `kind: "store"`, `Upstreams.open(link, host, "store")`): the product carries it to the machine's `ShippedStore` (`connected`, `received`, `disconnected`), not to the bridge's clients. The machine asks (`store/open`, `store/ship`, `store/read`) and the aggregator answers. A machine that dials the hub itself (behind NAT) carries the aggregator's links over that connection; `retryUpstream(host)` tells the aggregator it can reach the machine now ([`examples/hosted.ts`](../../examples/hosted.ts)).
- **Stored in order, exactly once.** Each session's records are stored one batch at a time, in order, the parts of a split batch together, as one `writeBatch` (summaries first) with the cursor `abp:shipped`; a record the store has already is acknowledged again, never stored twice. A write that fails is tried again after 1 s, then twice as long up to 1 min, before anything later of that session (`hosted_store_failed` notices); other sessions go on. The driver carries this out as `hosted_write`, `hosted_head` and `hosted_read` outputs on the session's store lane.
- **Reads from the store, whether the bridge is there or not.** The list is the store's summary table (read when the upstream is added, then kept by the summaries the bridge ships); `session/subscribe`, `session/history`, `session/turn` and `item/content` are answered from the store (for bridge-truncated fields, pass `contentDecoder: rawContentDecoder(adapters)` from `@agent-bridge/bridge` so raw records are decoded locally without reaching the bridge), a session's events read back into a timeline when a client first needs it, and events are pushed as the records carrying them are stored. While the bridge is away, its session objects show `presence: "unknown"`, `fresh: false`, and a client that took one is reset once it is back.
- **The rest from the bridge (and offline `session/set_meta`).** Changes (other than `session/set_meta` while away), terminal methods and terminal input go over the client's leg (and bridge-truncated `item/content` falls back to it when no `contentDecoder` is configured); status and streamed text come from a subscription on the aggregator's own link while a client follows the session. `session/subscribe` with `terminal: true` attaches over the leg first, and the answer from the store names the channel. When the bridge is away, `session/set_meta` persists the updated summary and an `abp:pending_meta` cursor in the hosted store, broadcasts `sessions/changed`, overlays the change onto offline snapshots and shipped summaries, and reconciles it to the bridge via `session/set_meta` once the bridge reconnects.
- **No mirror besides**: `mirror` is ignored for a hosted upstream.

## A product feature on the hub

Features that need every session's events (a task ledger, push notifications, an inbox) run in the hub's process as an internal client of the aggregator: a `ClientEngine` whose bytes the product passes to `onClientBytes` and gets back through `Clients.send`. It subscribes like any other client. [`examples/hub.ts`](../../examples/hub.ts) shows one.

## Testing

`@agent-bridge/conformance` has a `Hub`: several echo bridges (`World`s) behind one aggregator, in memory, with bridges that can be cut off and brought back and a clock for all of them. `hubCases()` are the `bridge.hosts@1` cases; `hubCases({ store })` runs them with the mirror on a product's store. A hub's host can be hosted (`{ id, hosted: true }`): `hostedStoreCases({ store })` are the `bridge.hosted_store@1` cases, and `hostedStores({ hubStore })` runs the store suite and the capability cases with a bridge whose store an aggregator keeps in a product's store. The packages run them on `MemoryStore`; the dev tool runs them on its SQLite store, on `bun:sqlite` and on `node:sqlite`.
