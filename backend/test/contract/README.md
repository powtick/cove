# Contract tests

Run `bun --conditions=source test backend/test/contract` at the repository root. With no target adapter, only the cases, schemas and the tester itself are checked; that does not count as the mock hub or a real hub passing.

## Attaching a target

- Register a target with `registerContract` from `suite.ts`, or pass the path of a local TS file that default-exports a `ContractRegistration` to `COVE_CONTRACT_TARGET`. For permanent integration prefer a registered `.test.ts`, so the everyday `bun run check` runs the target.
- `scope` explicitly lists the implemented `blocks` and milestones (for example B5's M1), or registers `operations` explicitly. In-scope cases cannot be skipped in an adapter. Fault scenarios that have no trigger entry point are listed explicitly in `unavailableVariants` and must not be recorded as passing.
- `start(seed)` opens independent state for each case; both the mock hub and the hub call their own dispatch entry point. Use in-memory transports and controllable dependencies, opening no sockets and starting no real agents. Send actual RPC requests; an adapter must not rename errors, add fields or make up responses. Ordinary `open(actor)` does a real handshake, while handshake cases passing `"raw"` send their own frames; the CLI and scheduled tasks enter from their own operation entry points with real caller context.
- After every `exchange`, `drain` takes the notifications the target has already sent. An adapter confirms completion with an asynchronous operation signal or by draining a controllable event queue, never by waiting for a fixed duration.

B6 is registered in the real hub target's M6 scope. `b6-live.test.ts` separately drives a real hub and a real node: no network, no real agents, with only the PTY and process probe replaced.

## Fixed data

`fixtures.ts` gives ids, times, constants and file paths. The paths, keys and APNs tokens are only test literals. Adapters use a fake clock and a fixed id source; don't reach the real machines those literal paths point at.

- In the ordinary data the owner is the one user: a personal hub/node, two desktop web credentials and one phone credential. The personal node uses an independent fake driver, and there is also a linux node with no sessions and a node on another device. One domain has one user, and every session is visible to every paired client.
- The owner has an ordinary directory and a repository (main plus a removable empty worktree), one running session and one resumable archived session, and sessions opened by other clients. The owner has an unrevoked file watch, a running and a paused task, and one completed `worktree/create` request. The fake repository used for the file cases contains ordinary text, an over-limit file and a link pointing at a fake secret location.
- Domain name, device names, initial version, backup configuration, available updates and simulated agents follow constants. Backups are idle. Services exist for the ordinary cases, and test keys never go through real services. When `variant` is specified, only data related to that precondition changes.
- A paging seed produces at least two distinct, visible records under that operation's filters and fits in one page of `PAGE_MAX_LIMIT`. Cases compare the largest page with paging through one by one; the adapter provides neither the order nor the expected responses.

The success cases of `session/events`, `session/get` and `session/keys` use the CLI identity. The mock hub's network adapter offers only the client identity; the CLI's valid parameters, positional-argument rejection and key request replay are covered by in-process operation tests.

`agent-comms-live.test.ts` creates a peer from a managed session through the local CLI against a real hub/node, delivers mail and waits to read the reply back, checking the source, the creation audit and push along the way. It also verifies attachment upload and staging between two different nodes, terminal key retry and the event cursor.

## Subscriptions and the gateway

- `topics` can be registered on their own or with the block they belong to. For each topic, first take the list cursor or the initial value pushed automatically with the same seed, observe the deltas, then drop a connection and compare the changes it gets on resubscribe with what another connection actually received over the same period. Device resources that aren't replayed must be resent as the latest full snapshot.
- `kind: "topic"` prepares the initial entries for the corresponding topic, see `topic-fixtures.ts`. For example, the resource samples are prepared by device id. Node frames are handed to the target through the real control entry point with `sendNode`.
- A target with no node entry point registers, with `topicClientUpdates`, the topics whose deltas and resubscription can be triggered through client operations, such as creating a worktree. `topicSnapshots` tests only the initial value.
- `gateway: "handshake"` registers negotiation only. B1/M1 or `gateway: "full"` also checks the ABP policy and stamping, the visibility and resubscription of the three connections, and the old epoch reset after a real restart. The gateway seed replaces only its aggregator outlet with an observable in-process peer, and `takeForwarded` records the requests that really pass through the gateway; an adapter must not simulate the policy table. Restarts reuse the same storage.

## Request id recovery

B1/M1 (or a separate `requestRecovery: true` registration) uses the `request_recovery` seed. It starts with a connected fake node, and the control entry point records the `op_call` actually dispatched, but this seed never returns the first result. The adapter exposes `nodeControl` and completes the corresponding action after the node connection close and reopen is observed by the hub, without generating the reconciliation request on the hub's behalf. `waitFor` waits for the actual outbound frame without removing it from `trace`; `sendNode` hands the correlated reply provided by the case to the real hub for handling. The case checks that the state is still `unknown` before the status reply arrives, that it becomes `done` afterwards with the original result readable under the same id, and that the dispatch trace has exactly one write throughout.

## Block acceptance and the mock hub run

- `acceptance.ts` registers the HTTP, node, session, file, scheduled-task and push scenarios of the blocks. HTTP hands `Request` objects straight to the target's handlers, and `advance` only moves the fake clock. Notification cases that need an upstream event inject an ABP interaction; the adapter doesn't make up notifications. Fault seeds inject only the fault (such as a failed start or a failed restart) and don't write business results for the target.
- The mock hub adapter registers every `_cove` operation, subscriptions, the handshake and some HTTP scenarios. Explicitly registered `actors` only limit the callers each entry point can use. CLI-only operations are still tested for the client being rejected, and a valid CLI success, CLI paging and task calls are not run as the desktop identity. Cases without a node control entry point are also not recorded as passing. Block registration doesn't narrow the callers.
- Running it for real at the repository root: `COVE_CONTRACT_TARGET=tools/mock-hub/test/contract-target.ts bun --conditions=source test backend/test/contract`. The adapter only sets up fake data, hands raw ABP frames to the actual mock hub and connects the raw responses back. This command is for cross-checking and may report differences between the mock hub and the contract.

## The real hub run

- `hub-target.ts` is the target of the real hub: `HubApp` (gateway, aggregator, node control entry point, HTTP entry points) runs on PGlite (cleared before each case, schema already built), with a fake clock, fake scheduler, fixed id source and an in-memory backup destination; `hub.test.ts` has it registered, so the everyday `bun run check` runs it. It covers the M1 of B1, B3, B4 and B5, the M6 of B6, and the M2 of B9. B9 uses the real Bridge's pending permission card to verify answering across clients, withdrawal and desktop reconnection sync.
- Running it on its own: at the repository root, `COVE_CONTRACT_TARGET=backend/test/contract/hub-target.ts bun --conditions=source test backend/test/contract`.
- Fixed data is written straight into the database per `fixtures.ts` (`hub-fixture.ts`); credentials come from fixed bytes and only their hashes are stored. Operations, decisions and push afterwards all go through the hub itself. Clients connect to `/abp` through the HTTP entry point's authentication first and then hand raw frames to the gateway; the fake node hands control messages to the real control entry point; the CLI enters through the personal node's `cli_call`; scheduled tasks go through the gateway's operation entry point.
- Standard samples are copied from a migrated template database, with each case written independently and the `schema_migrations` records kept. For the database fixture see [database.ts](../db/database.ts).
- B4's fake node is wired to the real Bridge and ShippedStore, with Git, file search and processes provided by fixtures; the hub's gateway, aggregator and handlers are not replaced. The CLI's session is bound on the linux node, and that node makes the real `cli_call`.

## B2 cross-end regression

The everyday gate also runs [B2's real node + real hub integration](../node/real-hub-acceptance.test.ts). It connects the actual NodeRuntime and HubApp to an in-memory link, using a local PGlite, a fake clock and a fake hc server (through the real herdr-core adapter). It covers the resource sampling rate, agent and working directory reporting, catch-up uploads after a hub restart, terminal re-attachment and CLI authentication after a node restart. To run it on its own, execute `bun --conditions=source test backend/test/node/real-hub-acceptance.test.ts` from the repository root.

## B4 cross-end regression

[Live start and archive](b4-live.test.ts) uses the same in-memory transport and the real terminal host adapter (herdr-core against the fake hc server), and verifies with a temporary local Git repository that a failed start returns the full worktree and that retrying with the same id creates the tree only once. [Attachments](b4-attachments.test.ts) checks breakpoints, ranges, caller permission and `file_uses`, and drives a real node through the hub's HTTP entry point to stage the first input's attachment both before and after the creation result returns.

[Two-end conversation integration](conversation-live.test.ts) connects a paired desktop and iOS client through the real gateway, node, terminal adapter and local hook socket. The regression covers queueing three inputs, the terminal draft, permission/question/plan answers, terminal answers, 402 messages after a ten-minute disconnect, expanding tool output by byte, settings, commands, rewind and continuing input after a restart. Each case creates its own hub, node, database and terminal, and cleans them up itself even after a timeout. When two permission cards are requested in a row, it waits for the answerable notification by hook request id and checks the answering side after the handover and the corresponding hook's reply.

When checking the changes in [hosted storage](../../../docs/architecture/storage.md), wait for the subscriber to receive the corresponding `session/event` before reading the snapshot. The node's `bridge.idle()` waits only for local processing to finish. When delivery is unknown, the hub may commit the input state and the queue-paused event in two batches. The phone waits until `session_updated.patch.queue_paused` points at the original input, the desktop waits after recovery until that field is `null`, and the two ends check their snapshots separately.

[New session device options](new-session-agents.test.ts) checks the association between devices and hosts, the probing order and the raw models and effort levels.

## B7 cross-end regression

[B7 file panel integration](b7-live.test.ts) also runs with the real hub contract command and the everyday gate. It uses a real NodeRuntime, a real HubApp, PGlite, a fake clock and an in-memory link, going through the gateway and the two HTTP routes. The temporary Git repository is registered by the client; reads and writes, trash, Git status and diffs come from the node's actual handling, watch events are triggered by a controllable observation source, and downloads are streamed back in chunks from file descriptors opened by the node. The adapter doesn't return results on the hub's behalf.
