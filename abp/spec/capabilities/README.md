# Capability cards

Core protocol (subscribing, snapshots, events, the session state, showing interactions, the format of the terminal picture) is defined by the specification itself. A **capability** is an optional behavior on top of it: a bridge, a session or a client has it or not. Every optional behavior a client can see belongs to exactly one capability, and every capability has exactly one card here, `<id>@<major>.yaml`. No card, no capability.

A card is structured metadata: what the capability is, what a session needs to have it, its parameters, methods, notifications, events and errors, its rules in short, which agents can have it, and what a client does without it. The behavior itself is tested by a TypeScript suite in [`packages/conformance/src/capabilities/`](../../packages/conformance/src/capabilities/): each case names its card (`card: "session.steering@1"`) and a title, and every adapter that declares the card must pass its cases. The `behavior` list of a card is documentation; the suite is the test.

The keys of this version, by level, and the schemas of the parameter objects are in [`packages/protocol/src/cards.ts`](../../packages/protocol/src/cards.ts). A new card starts from [`_template.yaml`](_template.yaml).

## Wire form

```json
{ "session.steering@1": { "joins": "immediate" }, "session.interrupt@1": {} }
```

- The key is `id@major`. Ids are dotted lowercase names (`session.steering`; segments of `a-z`, `0-9` and `_`). Extension capabilities are named `_<ns>.<feature>@<major>`; whoever uses them defines them, and they never clash with a card here.
- The value is the parameter object, `{}` when the card has no parameters. Unknown parameter fields are ignored.
- A capability that is not supported is absent. There is no `false`.
- Clients decide behavior only from capabilities; `agent.id` is for display. A method whose capability is missing answers `capability_missing`; the bridge never tries something close instead.

Capabilities live at three levels:

| Level | Where | Set by |
| --- | --- | --- |
| bridge | `capabilities` in the `initialize` result | the bridge: `bridge.sessions@1`, `bridge.lifecycle@1`, `bridge.terminal_takeover@1`, `bridge.import@1`, and `bridge.hosts@1` and `bridge.hosted_store@1` from an aggregator |
| session | `Session.capabilities`; a `session_updated` event replaces the whole map | the bridge, for each session, from its adapter's declarations and the session's facts |
| client | `capabilities` in the `initialize` params | the client, for what it can consume; the bridge sends the matching notifications only to connections that declared them, and degrades the others as the card says |

`stream.delta@1` and `session.status@1` are session capabilities that clients also declare: the session has to produce the data, and a connection gets it only if it asked for it. Their cards say `level: [session, client]`.

A session's map is always within what its adapter declares. The bridge offers a declared capability only while the session meets its adapter requirements, versions and fact conditions, and replaces the map when that changes (screen snapshots start arriving, a hook goes missing, the agent version turns out to be untested). It narrows, never widens. The built-in `shell` adapter (a plain terminal without an agent) declares only `terminal.view@1` and `terminal.input@1`.

## Withheld capabilities

A session capability that is not offered is listed in `Session.withheld` with its reasons, so a client can say why something is missing ("available once the hook is installed", "read-only: this agent version is not tested") instead of greying it out:

```json
{ "withheld": [{ "capability": "interaction.permission@1", "reasons": ["hook_missing", "no_screen"], "message": "Install the hooks to answer from here." }] }
```

Reason names are an open set; a client shows an unknown one as plain "not available". The names in use:

| Reason | Meaning |
| --- | --- |
| `not_supported_by_agent` | The adapter does not declare the capability, has no step machine for the input it needs, or turns it off for this agent version: this agent cannot do it. |
| `version_unknown` | The bridge has no version for a versioned agent form. It withholds writes and capabilities with their own version range even when `allow_untested_writes` is on. |
| `untested_version` | For a known version within the adapter's supported range, the default policy withholds writes if the version is untested. A capability whose own version range excludes that version gets the same reason. |
| `unsupported_version` | The agent version is outside the supported range; write capabilities are narrowed away. |
| `hook_missing` | A hook the capability needs is not installed. |
| `hold_disabled` | The hook is installed, but the bridge may not hold it for a remote answer (`permission_hold` is off, or the adapter gives no hold budget). |
| `no_screen` | The adapter has no screen parser, or the product sends no screen snapshots. |
| `read_only_terminal` | The terminal cannot be written. |
| `external_session` | The session was started outside the bridge and is only observed, so write capabilities are withheld until it is adopted. |
| `condition_failed` | A fact condition of the declaration does not hold (for example, the permission mode never asks). |
| `no_terminal`, `no_osc`, `no_transcript`, `no_agent_link` | The other requirements are not met. |

Write capabilities are those that need `terminal.write`, `agent.link`, an `input:<kind>` or `agent.launch`. Reading capabilities (the timeline, the terminal, the session list) are never narrowed by the version policy.

## Fields

| Field | Meaning |
| --- | --- |
| `id` | Capability id without the major (`session.steering`). |
| `version` | Card version `MAJOR.MINOR.PATCH`; `MAJOR` equals the `@major` in the file name. |
| `status` | `draft`, `preview`, `stable` or `deprecated` (see Lifecycle). |
| `level` | `bridge`, `session` or `client`; `[session, client]` for a session capability that clients also declare. |
| `summary` | One sentence. |
| `requires` | Capability keys that must also be present; `[]` if none. |
| `adapter_requirements` | What a session needs, in the adapter contract's terms (below): `all` or `any`, plus `conditions` in prose; or one sentence starting with `none` when nothing from the list is needed (`none (bridge logic)`). |
| `params_schema` | The type of the parameter object, whose JSON Schema is `schema/<name>.json` (`CAPABILITY_PARAMS` in `@agent-bridge/protocol` maps the key to it); absent when there are no parameters. `defineAgent` refuses parameters that do not fit it. |
| `params` | The parameter object: one entry per field with `type`, `meaning`, `optional: true` when it may be left out, and `fields` for nested objects; `{}` when there are none. Types are named, not spelled out. |
| `methods` | JSON-RPC methods the capability adds or relies on (names only). |
| `notifications` | Notifications it adds or relies on (names only). |
| `events` | Event types in `session/event` it produces or relies on (names only). |
| `errors` | Error names (`data.name`) its methods return for reasons of their own, each with when. The common errors below are not repeated. |
| `behavior` | The rules, one short line each. Documentation; the suite is the test. |
| `conformance` | `suite`: the suite file (a list when the cases are in several files), or `none yet`. `cases`: titles of the cases whose `card` is this key. `related`: cases filed under another card or under `protocol` that also check its rules. `missing`: rules no case checks yet. `skipped_on_echo` (only when it applies): why the cases are skipped when the suites run on echo. |
| `scenarios` | Recorded scenarios (`fixtures/<agent>/<version>/<scenario>/`, listed in [`../conformance.md`](../conformance.md)) that exercise it. |
| `agents` | For Claude Code (`claude-code`), Codex (`codex`) and agy (`agy`) in their terminal form: `mark` and an optional short `note`. |
| `degradation` | What a client does when the capability is absent. |

## Adapter requirements

`adapter_requirements` uses the requirements of the adapter contract (`defineAgent` in `@agent-bridge/adapter`):

| Requirement | Holds when |
| --- | --- |
| `terminal.read` | the session has a terminal plane |
| `terminal.write` | the bridge may type into the terminal |
| `screen` | the adapter has a screen parser and the product sends screen snapshots |
| `osc` | an OSC 7501 report was seen |
| `transcript` | the agent's session record is being followed |
| `agent.link` | a structured connection to the agent is open |
| `hook:<event>` | that hook is installed |
| `hook_hold:<event>` | that hook is installed and the bridge may hold it for a remote answer (`permission_hold` on, a hold budget from the adapter) |
| `input:<kind>` | the adapter has a [step machine](../adapter.md#step-machines) for that input and the session can take input |
| `agent.launch` | always: the capability starts the agent again, in a new process the product launches through `bridge.lifecycle@1`; it counts as writing to the agent, so the version policy and external sessions withhold it |

`all: [...]` means every requirement; `any: [[...], [...]]` means every requirement of one group. `hook:<event>` with a placeholder names a role (a hook that confirms delivery), which each adapter fills in with its own event. `conditions` hold the rest in prose: fact conditions, interfaces the product implements, adapter sources. Bridge logic needs nothing from the adapter beyond declaring the card. An adapter writes the same requirements in its declaration; the bridge derives the session's map from them.

## Errors

Errors are JSON-RPC errors with a stable name in `data.name`. These apply to every card and are not repeated in them:

| Name | When |
| --- | --- |
| `not_initialized` | Before `initialize`. |
| `invalid_params` | The parameters do not fit the method, including an `ext` larger than `max_ext_bytes`; nothing is done. |
| `unknown_session` | No session with this id. |
| `capability_missing` | The capability is not in the map; `data.capability` names it. |
| `idempotency_mismatch` | An `idempotency_key` or `input_id` already used, with different parameters. |
| `store_failed`, `session_loading` | Temporarily unavailable; `retryable: true`. |
| `host_unreachable` | Through an aggregator, the session's host cannot be reached; `retryable: true`. |
| `dialog_gone`, `timed_out`, `unexpected`, `rejected`, `local_input` | A step machine typing into the terminal stopped: the dialog went away, no confirmation came in time, the screen was not what it expected, the agent refused, or the local user kept typing. |
| `adapter_failed` | The adapter could not plan the step machine or the launch command for this call. |
| `internal` | A bug. |
| `forbidden` | Never returned by ABP. A product that filters methods in front of the bridge returns it, with `data.category` from the method classification table. |

## Agents

`agents` says, for each agent in its terminal form, whether it can have the capability: ✅ yes, ⚠️ under conditions or not tested yet, ❌ no, — does not apply. This is the plan; an adapter declares a capability only once the recorded scenarios that exercise it pass. Until then, and for an agent marked ❌, the capability is withheld with `not_supported_by_agent`. The card is defined in full even when no agent can have it yet.

## Conformance

`capabilityCases(script)` from `@agent-bridge/conformance` gives the cases for one adapter. A case runs when the adapter declares its card (cases of `bridge.*` cards run for every adapter) and the adapter's script can produce what the case needs; otherwise it is skipped with the reason. Cases whose `card` is `protocol` check core behavior. Echo's script covers everything echo can show; cases that need a plan approval or another on-screen dialog are skipped on echo (its card says so under `skipped_on_echo`). A real agent's script is driven by its recorded scenarios. See [`../conformance.md`](../conformance.md) for the other suites.

## Lifecycle

`draft` → `preview` → `stable` → `deprecated`.

- **draft**: under discussion; adapters must not declare it.
- **preview**: part of the `draft` protocol version, with its conformance cases (or the missing ones listed); adapters declare it for agents whose scenarios pass. Every card here is `preview` now.
- **stable**: part of a dated protocol version.
- **deprecated**: replaced by the next major; still supported for one more protocol version.

Within a major, things are only added. A compatible change (a new optional parameter, a new optional event, clearer text) bumps the minor or patch of `version`. An incompatible change creates the next major as a new card, `<id>@<major+1>.yaml`, and the old card stays. Until the first dated protocol version, cards change directly; after it, a change to what a capability means needs an RFD.
