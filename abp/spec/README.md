# Specification

Status: **draft**. Everything here may change until the first dated protocol version.

| Document | Contents |
| --- | --- |
| [overview.md](overview.md) | Terms, what ABP does and what the product does, the three planes, capability gating, unknown values, extension points, update semantics, invariants |
| [scope.md](scope.md) | Every known feature placed: phase 1, the product, or out of scope |
| [protocol/wire.md](protocol/wire.md) | Frames, `initialize` and two-way capability negotiation, the method table, ping, errors, ids, timestamps, extension methods |
| [protocol/sessions.md](protocol/sessions.md) | The session object, session lists and changes, session methods, the state model, background tasks, the sub-agent index, patches, restart recovery, aggregators |
| [protocol/timeline.md](protocol/timeline.md) | Turns, items and their types, tool calls, todos, streamed text, truncation, usage and limits, events |
| [protocol/sync.md](protocol/sync.md) | Cursors and epochs, subscribing (replay or snapshot), history pages, resets, store before send |
| [protocol/input.md](protocol/input.md) | Prompts, pending inputs, delivery and idempotency, the queue, steering, interrupt, sub-agent messages, background stops, rewind and fork, configuration, commands, actions |
| [protocol/interactions.md](protocol/interactions.md) | Permission requests, questions, plans, forms and dialogs; answering, first answer wins, held hooks, release |
| [protocol/terminal.md](protocol/terminal.md) | Channels, the picture on attach, who decides the size, remote input and dropped frames, terminal queries |
| [capabilities/](capabilities/) | One card per capability: its metadata; its behavior is a conformance suite |
| [adapter.md](adapter.md) | The adapter contract: manifests, versions, requirements, decoders, sources, hooks, screens, step machines |
| [bridge.md](bridge.md) | The product and bridge contract for the Store, inputs and outputs, complete terminal frames, method categories, configuration, ids and lanes |
| [conformance.md](conformance.md) | How behavior is tested, and the standard scenarios every agent is recorded in |
| [client-cases/](client-cases/) | Language-neutral cases every client engine must pass |
| [versioning.md](versioning.md) | SDK, protocol, capability and agent versions; compatibility rules |
| [rfds/](rfds/) | Requests for discussion, after the first dated protocol version |

Decisions and what was set aside are in [DECISIONS.md](../DECISIONS.md).

The words MUST, MUST NOT, SHOULD and MAY are normative. Types are defined once, by the zod schemas in `@agent-bridge/protocol` (and the JSON Schema generated from them in `schema/`); this text gives their meaning and rules. Where prose and the schemas disagree, the disagreement is a bug; file it against both.
