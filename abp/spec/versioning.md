# Versioning

ABP has three kinds of version. Integrators only need to look at the first.

## SDK version

The version of the npm packages in this repository (`@agent-bridge/*`), following semantic versioning. All packages are released together with the same version. An SDK release states which protocol versions it speaks. Integrators pin the SDK version; everything else follows from it.

Clients in other languages (the Swift package, for example) have versions of their own. A client and a bridge never need matching SDK versions: they agree on a protocol version in `initialize` and read capabilities.

## Protocol version

- Named by its release date, `YYYY-MM-DD`. Until the first release the only version is `draft`.
- Each protocol version pins a fixed set of capability versions (for example `session.steering@1` at card version `1.2.0`).
- Client and bridge agree on one with `initialize`: the client lists the versions it speaks, preferred first; the bridge picks the first one it also speaks and answers with it.
- While the version is `draft`, the protocol and the cards change directly. After the first dated release, changes to the wire or to what a capability means go through an RFD.

## Capability version

- Each capability has a major version in its key (`session.steering@1`) and a card version (`1.2.0`).
- Compatible changes (new optional params, new optional events, clarified text) bump the card version within the same major.
- Only a semantically incompatible change creates `@2`, as a new card. The old major keeps its card.
- The SDK supports the current and the previous major of every capability. A bridge MAY announce both (`x@1` and `x@2`) during a transition.

## Compatibility rules

Within a major version:

- fields, variants, methods and events are only added, never removed, renamed or repurposed;
- new fields are optional; receivers ignore fields they do not know;
- enums are open: unknown values are accepted and preserved; values beginning with `_` are reserved for extensions;
- tagged unions keep unknown variants verbatim;
- every item carries fallback text, so a client always has something to show.

## Agent versions

Only adapters know agent versions. Clients never decide anything by an agent version; they read the resulting capabilities, and `Session.agent.support` for display.

Each adapter's `defineAgent` call has a `manifest` (a facet may override it for its form):

- `supported`: the half-open range `[min, below)` the adapter is meant to handle; a missing bound is unbounded, and without `supported` no version is supported;
- `tested`: the versions verified with the recorded scenarios. A version is added after `bun run upgrade-check` answers `clean` (or after every difference it listed was judged; see [adapters/UPGRADING.md](../adapters/UPGRADING.md)); the evidence is one line in `adapters/<agent>/verified.jsonl`. The adapter keeps one recording set, the newest one that needed recordings: a clean upgrade commits no fixtures.

Each terminal facet says where the version comes from (`version`): `launch` (the product finds it out before launching and passes `agent_version`), `transcript` (a field of the session record, reported by the decoder), `screen` (read by the screen parser), or `none` (a program whose version does not matter, such as a plain shell; always treated as tested). When the version becomes known during a session, its capabilities are resolved again.

Resolving a version (`resolveProfile`) gives a status and the following default policy.

| Version | Status | Session |
| --- | --- | --- |
| in `supported` and in `tested` | `supported` | every declared capability the session meets |
| in `supported` but not tested | `untested` | bridged; every capability that writes to the agent is withheld, listed in `Session.withheld` with reason `untested_version` |
| unknown | `untested` | the bridge withholds write capabilities with reason and diagnostic `version_unknown` |
| outside `supported`, or no `supported` range | `unsupported` | bridged; every capability that writes to the agent is withheld with reason `unsupported_version` |

A capability counts as writing to the agent when its requirements include `terminal.write`, `agent.link`, an `input:*` step machine or `agent.launch`, which starts the agent again as a fork does (for a choice of requirement groups, the group the session comes closest to meeting). Read-only capabilities (the timeline, viewing the terminal, the session list) stay. A declaration may also name its own `versions` range; outside it, or while the version is unknown, the capability is withheld with the same reasons.

With `allow_untested_writes`, a known version in the supported range can write even when untested. Its support level and `untested_version` diagnostic stay the same. An unknown version stays read-only. With `strict_tested_only`, the bridge refuses to open a session whose status is not `supported` (diagnostic `session_refused`).

The details are in [adapter.md](adapter.md#manifests-and-the-version-policy).
