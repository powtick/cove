# Examples

The code behind the examples in the top-level README, type-checked and run by `bun test`. Never published.

| File | Shows |
| --- | --- |
| [`client.ts`](client.ts) | A client following a session and sending queued or immediate prompts with `ClientEngine` |
| [`product.ts`](product.ts) | A product hosting the bridge: I/O interfaces, entry points, hook delivery |
| [`examples.test.ts`](examples.test.ts) | Both wired together in memory |
| [`hub.ts`](hub.ts) | A hub: an aggregator in front of several machines' bridges, and a product feature (a task ledger) running as an internal client of the aggregator |
| [`hub.test.ts`](hub.test.ts) | The hub with two bridges in memory; one goes away and comes back |
| [`hosted.ts`](hosted.ts) | A hub that keeps every machine's data: a machine runs its bridge on a shipped store (an outbox on a file of lines) and dials the hub, whose aggregator opens its links over that connection |
| [`hosted.test.ts`](hosted.test.ts) | A machine and the hub in memory: the hub goes away, the machine goes on and restarts without it, and everything reaches the hub once it is back |
