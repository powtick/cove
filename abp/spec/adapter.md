# Adapter contract

An adapter is everything ABP knows about one agent, declared in a single `defineAgent({...})` call: which versions it handles, which capabilities it offers and what each depends on, and one facet per access form. A facet is pure translation. It names the agent's raw sources (hooks, session record files, OSC 7501, the screen), decodes raw records into events, turns client requests into step machines, and describes launch, install and trust changes as data. The bridge does the rest: it resolves capabilities per session, reads files, answers hooks and runs the step machines. This document specifies that contract. The architecture is in [overview.md](overview.md); the wire is in [protocol/](protocol/) ([wire.md](protocol/wire.md), [sessions.md](protocol/sessions.md), [timeline.md](protocol/timeline.md), [sync.md](protocol/sync.md), [input.md](protocol/input.md), [interactions.md](protocol/interactions.md), [terminal.md](protocol/terminal.md)); what each capability means is in [capabilities/](capabilities/); how adapters are tested is in [conformance.md](conformance.md); what belongs to ABP at all is in [scope.md](scope.md); the other side of the bridge is in [bridge.md](bridge.md).

The types named here live in [`@agent-bridge/adapter`](../packages/adapter/src/) (and a few in `@agent-bridge/protocol` and `@agent-bridge/term`). Their zod schemas and TypeScript interfaces are the single source; this document names them and states the rules. Types that cross a language boundary are listed in `ADAPTER_SCHEMAS` and generated into [`schema/`](../schema/).

## Ground rules

- **Pure.** An adapter performs no I/O: it starts no process, reads no file, opens no socket, reads no clock and draws no random numbers. Paths, bytes, payloads and times come in as arguments; plans, command lines and replies go out as values. The product carries them out.
- **Layering.** Adapters depend only on `@agent-bridge/protocol`, `@agent-bridge/term` and `@agent-bridge/adapter`, never on `bridge` or `client`. The bridge imports no concrete adapter: the product passes the ones it supports (`new BridgeEngine({ …, adapters: [claudeCode, codex] })`).
- **Agent logic stays here.** Clients, the bridge and the other packages never branch on the agent name. What differs between agents is either a capability or adapter-internal.
- **One place.** Adding an agent touches only `adapters/<agent>/` and `fixtures/<agent>/` (plus new capability cards). Needing a change anywhere else means the contract is missing something; that is raised separately. The steps are in [`adapters/README.md`](../adapters/README.md).
- **Failures.** A broken definition is a programming error: `defineAgent` throws a `TypeError`. An adapter function that throws at run time does not stop the bridge: the bridge reports an `adapter_failed` error notice and carries on as if the function had returned nothing useful.

## Overall shape

`AgentDefinition` ([`define.ts`](../packages/adapter/src/define.ts)) has five members:

| Member | Meaning |
| --- | --- |
| `id` | Lowercase letters, digits and `-` (`claude-code`). Used for routing (`X-ABP-Agent`, `SessionSpec.agent`, the fixture directory) and shown to users. Clients never branch on it. |
| `name` | Display name. |
| `manifest` | Default version claims for every form (see [Manifests](#manifests-and-the-version-policy)). |
| `capabilities` | Capabilities keyed `id@major`, each with what it depends on (see [Capability declarations](#capability-declarations)). |
| `forms` | One facet per access form; at least one. |

`Forms` has one optional member per access form. `terminal` (a `TerminalFacet`, summarized in [The terminal facet](#the-terminal-facet)) is the form this contract specifies. `sdk`, `appServer` and `acp` take a `StructuredFacet` (launch spec, framing, handshake, decoder, input); structured forms are specified in a later phase, and the type exists so adapters can sketch them. Each form maps to a session source (`FORM_SOURCES`: `terminal` → `terminal`, `sdk` → `sdk`, `appServer` → `app-server`, `acp` → `acp`).

`defineAgent` checks the definition and throws a `TypeError` naming the first problem: an id that does not match the rule, no form, a capability key that is not `id@major`, a per-form requirement naming an unknown form, an empty `any` list, an unknown requirement, a `hook:` or `hook_hold:` requirement for an event the terminal facet's hooks do not list, or a fact condition without a fact.

The decoder of a form is named `<agent>/<source>` (`claude-code/terminal`). That name and the decoder's version are stamped into every item's source and into the stored head of each epoch.

## Manifests and the version policy

A `Manifest` ([`manifest.ts`](../packages/adapter/src/manifest.ts)) has two optional members:

- `supported`: a half-open `VersionRange` `[min, below)`; a missing bound is unbounded. Without `supported`, no version is supported.
- `tested`: the versions verified with recorded scenarios.

Each facet MAY carry its own `manifest`, which replaces the top-level one for that form.

Agent versions are dot-separated numbers with an optional pre-release suffix. A leading `v` and build metadata (`+…`) are ignored; missing trailing parts count as zero (`1.2` equals `1.2.0`). Unparsable bounds never match.

A facet says where the version comes from with a `VersionSource`:

| `from` | The version comes from |
| --- | --- |
| `launch` | the product, which asks before launching (for example with `--version`) and passes `SessionSpec.agent_version` or `session_facts.agent_version` |
| `transcript` | a field of the session record (`field`); the decoder reports it as the `agent_version` fact |
| `screen` | the screen (a status line); the screen parser reports it |
| `none` | nowhere: the program has no version that matters (a plain shell). The session is always treated as tested. |

Resolving a version gives a `SupportStatus` and the following default policy.

| Version | Status | Result |
| --- | --- | --- |
| in `tested` (and in `supported`) | `supported` | capabilities as declared |
| in `supported` but not tested | `untested` | bridged; every capability that writes to the agent is withheld with reason `untested_version`; diagnostic `untested_version` |
| unknown | `untested` | the bridge withholds write capabilities with reason and diagnostic `version_unknown` |
| outside `supported`, or no `supported` range | `unsupported` | bridged; every capability that writes to the agent is withheld with reason `unsupported_version`; diagnostic `unsupported_version` |
| not `supported`, and `strict_tested_only` is on | | the session is refused (error notice and diagnostic `session_refused`) |

- A capability writes to the agent when the requirement group used for it contains `terminal.write`, `agent.link`, an `input:*` requirement or `agent.launch` (it starts the agent again on the session's conversation, as `session.fork@1` does). So a session of an untested version (or one started elsewhere) is read-only (`SessionSummary.read_only`). Read-only capabilities (showing the timeline, viewing the terminal, the session list) are not affected.
- The status is shown to clients as `Session.agent.support`. With `allow_untested_writes` (`allowUntestedWrites` in `resolveProfile`), a known untested version in the supported range keeps its write capabilities, status and diagnostic. An unknown version stays read-only.
- When the version becomes known during the session (from `session_facts`, the decoder's `agent_version` fact, or the screen), the bridge resolves the capabilities again.

## Capability declarations

Each entry of `AgentDefinition.capabilities` is a `CapabilityDeclaration`:

| Member | Meaning |
| --- | --- |
| `requires` | What the session must have. Either a `Requires` for every form, or a `Requires` per form name (forms not named do not offer the capability). A `Requires` is a list (every requirement must hold) or `{ any: [[…], […]] }` (every requirement of at least one group must hold). |
| `params` | The capability's parameter object, as its card defines it. Default `{}`. |
| `versions` | Offered only for agent versions in this range. An unknown version does not match. |
| `when` | `FactCondition`s that must all hold. |

Requirements:

| Requirement | Holds when |
| --- | --- |
| `terminal.read` | the session has a terminal plane |
| `terminal.write` | the bridge may type into the terminal |
| `screen` | the facet has a screen parser and the product feeds screen snapshots |
| `osc` | an OSC 7501 report was seen |
| `transcript` | a session record file is being read |
| `agent.link` | a structured connection to the agent is open |
| `hook:<event>` | the facet lists that hook and it is installed |
| `hook_hold:<event>` | as `hook:<event>`, and the bridge may hold it for a remote answer: `permission_hold` is on and the hook source has `holdBudgetMs` |
| `input:<kind>` | the facet has the step machine for that input kind, and the session can take input (a writable terminal, or an open agent connection) |
| `agent.launch` | always: the capability starts the agent again, in a new process the product launches (`bridge.lifecycle@1`), and nothing of the session is needed; it counts as writing to the agent |

A `FactCondition` names a `fact` and holds when its value is in `in` (if given) and not in `not_in` (if given). When the fact is unknown it holds only if `unknown` is `pass` (default `fail`). Facts come from the product's `SessionSpec.facts` and `session_facts`, and from the decoder's `DecodeOutput.facts`. The product only supplies facts from its own I/O (versions, configuration directories, the branch); business data goes into `ext` ([scope.md](scope.md)).

An illustration, not a real adapter's declaration:

```ts
capabilities: {
  "interaction.permission@1": {
    requires: { any: [["hook_hold:PermissionRequest", "input:respond"], ["screen", "terminal.write", "input:respond"]] },
    when: [{ fact: "permission_mode", not_in: ["bypassPermissions"], unknown: "pass" }],
  },
}
```

### Resolution

The bridge resolves a definition for each session with `resolveProfile` ([`resolve.ts`](../packages/adapter/src/resolve.ts)) whenever the session's facts change (a terminal opens or closes, screen snapshots start, an OSC report arrives, a record file is followed, a version or fact becomes known). Adapters never write narrowing logic. The result is a `Profile`: the status, the offered capabilities, the withheld ones and diagnostics.

- Among the groups of an `any`, the closest one (the fewest unmet requirements) explains why a capability is withheld.
- A withheld capability is listed in `Session.withheld` with reason names. Unmet requirements give `no_terminal`, `read_only_terminal`, `no_screen`, `no_osc`, `no_transcript`, `no_agent_link`, `hook_missing`, `hold_disabled` (the hook is installed but cannot be held) and `not_supported_by_agent` (the step machine does not exist). A version outside the adapter's supported range gives `unsupported_version`. Otherwise, when the write policy or a declaration's own `versions` range withholds a capability, the reason is `version_unknown` if the version has yet to be reported and `untested_version` for a known version. A failed condition gives `condition_failed`.
- A session started outside the product (`external`) has every writing capability withheld with `external_session`: someone else is typing into it.
- A facet's `resolve(env)` returns `ResolveHints`: notes for people, and declared capabilities to withhold in this environment (reason `not_supported_by_agent`).
- Session capabilities the adapter does not declare at all are listed as `not_supported_by_agent`.
- A session's capability map never goes beyond what the adapter declares.

`capabilitiesUsingHook(agent, event)` lists the capabilities that depend on a hook, for a product's install screen.

## Decoders

A facet's `decoder(ctx)` makes a `Decoder` ([`decoder.ts`](../packages/adapter/src/decoder.ts)) for one session. `DecoderContext` gives the resolved `profile` and the decoder `name`. A decoder has:

- `version`: stamped into every item's source, and with the name into the stored head (`<name>@<version>`);
- `decode(record)`: one raw record, in `seq` order;
- `tick(now_ms)` (optional): time passed; it is called once the `wake_at` an earlier output asked for has come.

A decoder is always run by a `DecoderRunner` (`runDecoder` for a whole log), in the bridge and in tests alike: before each record, the timers the decoder asked for run up to the record's time (`observed_at`, else the caller's clock), one deadline at a time, and a decoder that throws gives nothing for that call. The bridge ticks a live session's decoder on its clock as well, so what waits on a timer goes out without a further record. When a log is over (a golden test, reading an item's original again), `drain` runs the timers still due; there is no separate call for the end of a log.

Each call returns a `DecodeOutput`:

| Member | Meaning |
| --- | --- |
| `events` | Numbered events: turns, items, interactions, session updates, configuration, context usage, … Items carry no `pos` and `rev` 1; the bridge sets both. |
| `status` | Transient status (`SessionStatus` without the session id): not numbered, not stored. |
| `streams` | Text appended to an item that is not final yet (`stream.delta@1`): not numbered, not stored; the final text arrives as an item update. |
| `rewind` | `{ to }`: this turn and later ones are no longer on the timeline; the bridge starts a new epoch ([sync.md](protocol/sync.md)). |
| `wake_at` | Call `tick` at this time (the product's clock, milliseconds). |
| `follow` | More files to read: `FollowRequest`s with a `path` (checked by the transcript source), a `role` (`main`, `subagent`, `segment`, `attachment`) and an optional `key` (a sub-agent id). |
| `bases` | Other sessions of the same agent, by the agent's own id, whose records this one builds on: a fork whose file refers to its parent's for the history. The bridge reads the files it follows for that session once, from the start, as they are now (see [Session record files](#session-record-files)). |
| `taken` | Ids of inputs the agent accepted before recording their user messages. `InputLedger.taken(text)` reserves the earliest matching unacknowledged input without consuming a user message or displacing an earlier prompt. It suspends the candidate's age limit. The first acknowledgement starts the bridge's [bounded wait for the match](protocol/input.md#delivery-and-idempotency). |
| `unmatched` | A local keystroke or a different user message invalidated a previously taken input. Decoders that report `taken` return `InputLedger.withUnmatched(output)` to report each lost match once. The bridge immediately settles the affected input as `unknown` with `taken_unmatched`. |
| `facts` | Facts found (`agent_version`, the permission mode, …). They take part in capability resolution; `agent_version` also sets the session's version. |
| `diagnostics` | Lines that could not be decoded, format changes, … |

Rules:

- **Deterministic.** The same records in the same order with the same decoder version give the same events with the same ids. Recomputing the timeline, replay and golden tests depend on it.
- **All channels.** A decoder sees every raw channel: `transcript`, `hook`, `osc`, `screen` and `input` (and `sdk`, `rpc` for structured forms). It ignores channels it does not know.
- **Time.** Time-based rules (debouncing a `done`, falling back to OSC after hook silence) run in `tick`. Events produced by a timer carry the deadline as their time, not the time `tick` was called. Before each record, the decoder is ticked up to that record's `observed_at`, deadline by deadline, then decodes it (`DecoderRunner`). Decoding again later (a new epoch, a golden test) therefore gives the same result as decoding live. The values (1.5 seconds, 2 minutes) are adapter data; `Deadline` helps keep them.
- **Turns.** The decoder gives every item a turn. `TurnTracker` keeps the running turn, uses native turn ids when there are any, and ends a turn as `unknown` when there is no evidence that it completed.
- **Inputs.** The bridge owns pending inputs. Pass every raw record to `InputLedger.note` before decoding it. The ledger ages unacknowledged writes by `observed_at`. Native rows and steers survive local typing. For each distinct user message call `clientMessage` (or `userMessage` for inputs alone) once. Consume the matching candidate. A steer can overtake a queued row, even with identical text. Set `input_id` and copy `ext` from a match. An action at the head accepts any text. Answers carry their `ext` through `answerExt`. The ledger accepts separate normalizers for typed and recorded text when an agent adds framing. After a new epoch, `ext` comes only from these `input` records. See [delivery and idempotency](protocol/input.md#delivery-and-idempotency).
- **Forks with delayed native history.** `Decoder.forkHistory(history)` may encode the retained turns, items and interactions as `fork_history` input records. The child decodes these records before its first input. The bridge starts the child process once the final projected event can be read from the store. With a hosted store, clients can read the inherited timeline at the aggregator as soon as the fork is confirmed. Claude Code preserves the projected sources and extensions, recognizes copied native message UUIDs even if their prompt ids change, and matches deliveries only against its own new messages. Projected items are final. A pending or running tool call has status `unknown` in the child. Open parent interactions become read-only history. The inherited lines belong to the child's first main transcript, including when a native rewind removes its entire prefix.
- **Rewinds.** Rollback points are found by the decoder and reported in `rewind`. Shared helpers cover the three shapes seen so far: `currentBranch` (records linked by parent pointers), `chainSegments` (segment files linked to the previous one) and `stepRewound` (step numbers that go backwards).
- **Native session changes.** On a switch to another native session, the bridge rebinds `Session.native` (see [Hooks](#hooks)); the decoder, which sees the same record, adds the `boundary` item.
- **Errors.** A record whose `decode` throws gives a `decode_failed` diagnostic; the session goes on.
- **Versions.** Bump the decoder version and [regenerate the fixtures](../fixtures/README.md#regenerating-decoder-fixtures) whenever its output changes. When a session is loaded and its stored epoch was decoded by another `<name>@<version>`, the bridge decodes the raw records again into a new epoch. Otherwise, while loading a session, the bridge feeds the stored raw records to a fresh decoder to restore its state and discards the output (those events are already stored).

`nullDecoder(version)` produces nothing (facets without decoding yet, the shell). `sourceOf` and `recordObject` help build item sources and read JSON records. A stateful decoder holds a `DecoderCore` for what every one keeps alike: the output of the current call (`OutputCollector`), the events after a rewind held back until the next call, the items and interactions it emitted (an unchanged one is not sent again; the open interactions in the order they opened), the session's activity (`working`, `waiting`, `idle`, with background work kept by [`DecoderCore.work`](#work-that-outlives-a-turn)), and a client's answer in flight: `clientAnswer(record)` reads the bridge's records of an answer (while its steps are typed, `holdWhileAnswering` and `resolve` hold what the agent or the terminal says about the interaction, and `screenDialogsGone` keeps the dialogs it answers; `answered` settles the interaction as the client did; `failed` lets the held settlement through and gives back the dialogs that showed it once no dialog is on screen), with the dialogs read from the screen (`screenDialogs`, `dialogShown`).

### Work that outlives a turn

Set `Interaction.subagent` from the requesting child's identity as soon as it is known. Keep its original turn and the same child id as the launching tool call. A parent stop hook can arrive before the child answers, and a denied command alone does not establish child cancellation. See [interaction lifetimes](protocol/interactions.md#states).

`DecoderCore.work` keeps one `BackgroundWork` per session. Use `start` to merge information about a task by its native id. Only `end` moves it to `background.ended`, which holds up to `MAX_ENDED_TASKS` results in descending order of end time. A partial snapshot, a foreground wait and an idle prompt all leave the task active. Use `restart` for an explicit new run of the same id. Set `incomplete` on partial entries or on the index when the available sources cannot enumerate all work. Use `tryTimestampFromMillis` for computed deadlines such as monitor expiry or the next scheduled delivery. It returns `undefined` when the time is missing or outside the supported range.

When concurrent launch receipts can arrive out of order and the picker depends on native launch order, use `new BackgroundWork({ requireOrder: true })`. With multiple active tasks, `background.unordered` stays true until `order(ids)` receives every active id exactly once in native order. A new launch or a mismatched snapshot invalidates that evidence. The flag clears when at most one task remains. It has no effect on `background.incomplete` or the count.

`task(id)` looks up active work. Use `ended(id)` to identify a recently ended task when its notification arrives later. Only the actual delivery produces a timeline event.

`put` indexes the sub-agent on its launching tool call. A nested launch uses the actor's id as `parent` and adds one to the actor's known depth. Top-level children have depth one. A child's own items advance its activity. The index is independent of the client's loaded history. `finish` publishes changes even when foreground activity stayed the same. `dropTurns` removes work whose launch item was rewound.

A child can return while its own background tasks still run. Resolve those tasks from their own lifecycle records, including terminal notifications routed to the child. Keep a running child's requests open across normal completion of its parent's turn. On confirmed cancellation, `DecoderCore.cancelChild` marks the child's pending and running foreground calls cancelled and withdraws that child's open interactions by id. The adapter publishes the changed calls and settles each request through its usual answer handling. A stop request alone is insufficient evidence.

## Raw records

`RawRecord` ([`protocol/src/raw.ts`](../packages/protocol/src/raw.ts)) is one entry of the raw record plane: `seq` (strictly increasing per session), `channel`, `observed_at` (the product's clock), `label`, `data` (`text` when the bytes are valid UTF-8, else `base64`), `term_seq` (where the terminal log stood, to line the record up with the terminal picture; absent when the bridge keeps no terminal log) and `file` (for `transcript` records: the path and the byte offset the record starts at). Records are append-only and never rewritten.

| Channel | One record is | Label |
| --- | --- | --- |
| `transcript` | one record of a session record file | none for the main file; the file's role, or `<role>:<key>`, for other files (`watch` for a file found by listing a watched directory, `base:<native id>` for another session's file read for `bases`); or a marker: `file_reset`, `record_dropped`, `imported`, `base_read` |
| `hook` | a hook payload, verbatim | the hook event name |
| `osc` | an OSC 7501 report seen in the terminal output | the reported state |
| `screen` | a parsed screen state that changed materially: the JSON of `ScreenState` | the matched dialog rule and version (`permission@3`), or `screen@<rules>` when no dialog rule matched |
| `input` | what the bridge did for a client: one step of a step machine, a held hook it answered, the answer to an interaction, a command or action it queued, a delivery state change, or session metadata it changed | the input kind (`prompt`, `respond`, `approve_edited`, …), `local_input`, `queued`, `delivery`, or `meta` |
| `sdk`, `rpc` | a message on a structured connection | `in` from the agent, `out` to it |

The channel is an open enum. Decoders ignore channels they do not know.

`input` records hold JSON (`InputRecordData`): the input `kind`, the `input_id` or the `interaction`, a summary of the `action`, and on the first non-draft step of an input the normalized `text` and the call's `ext`. The first text step also includes the product's `delivery_timeout_ms` when explicitly set, so replay respects longer delivery windows. When an answer completes, the bridge stores one more record with `action: "answered"` and the `resolution`, which carries the answer's `ext`; a decoder settles the interaction with it, so decoding again gives the client's resolution (a dialog leaving the screen, or the agent's own record of the call, while a client's answer is typed is not the terminal's answer). When the answer's step machine sent text as a message of its own (`sentAsMessage`), the record also has that `text`: it enters the same ledger as a client write and can match its recorded user message (`InputLedger.clientMessage` gives the interaction). When an answer fails (the step machine gave up), the bridge stores `{ "kind": …, "interaction": …, "action": "failed", "reason": … }` instead: nothing waits for the answer any more, and what the agent or the screen said meanwhile settles the interaction. When a client's rewind completes, it stores `{ "kind": "rewind", "action": "done", "to": <turn> }`: an agent that writes nothing when it rewinds (Claude Code shows it only with the next message) is reported at once. In a fork from an earlier turn, `to` is the new session's turn at the fork point once the new session shows the turns it copied, and is absent before that (the agent's own records then show the rewind with the next message). When the fork step machine of an agent that forks inside its UI completes, it stores `{ "kind": "fork", "action": "done", "from": <native id> }`, `from` the original session's own id: the new conversation's record may not name it, and a decoder needs it to read the original's records for the history (`bases`). A local keystroke after a pause is stored as `{ "kind": "local_input" }` with the label `local_input`. When a client's command or action has to wait in the queue, the bridge stores what it runs, `{ "kind": "queued", "input_id": …, "command": { "name", "args"? } }` or `{ …, "action": { "id", "params"? } }` with the label `queued`: a pending input says only the text it types, and after a restart the queued input is sent as what it was (a prompt's parts say everything, so a queued prompt gets no such record). When a session is created or forked with `ext`, or `session/set_meta` changes `title`, `archived_at` or `ext`, the bridge stores `{ "kind": "meta", "patch": { … } }` with the label `meta`, so decoding the raw records again into a new epoch restores `Session.ext`, user titles and `archived_at` in order. These records carry no `text` and open no candidate. Input typed at the local terminal and records the agent produced have no `ext`.

The bridge records a locally observed queue row as `terminal_queue` with its input ID and text. The ledger keeps its origin through delivery. Records labelled `delivery` with action `native` or `steering` protect an agent-owned candidate from expiry and unrelated local input. A `steering` record carries `inferred: true` when the only evidence is a missing queue row. A subsequent `native` record restores that candidate in place and removes steering priority. A `steering` record without this flag confirms promotion. After a group promotion key, the bridge records this confirmation even for rows whose first `steering` record was inferred. Replay uses the latest record for the same input ID. A `cancelled` record with `draft: true` says that the text went back into the composer: the candidate stays until a message matches it or another one is sent.

An input that becomes uncertain gets a record labelled `delivery` with `{ "kind": "delivery", "input_id": …, "action": "unknown" }`. Cancelling it records `"action": "cancelled"`. These records have no text. On the first uncertainty record, `InputLedger` starts the [late confirmation window](protocol/input.md#delivery-and-idempotency) for a remaining candidate before checking its initial expiry. The window runs from that record's `observed_at` for 10 minutes or the original write's `delivery_timeout_ms` if longer. Repeated `unknown` records cannot extend the window or restore a lost candidate. Local typing, a mismatch or cancellation ends the match. A new write also ends it unless the first uncertainty record carried `auto_released: true` with an observation time and the new submission has different normalized text. The bridge adds that flag only on timeout after verifying and submitting a draft. Identical text alone belongs to the latest submission. A replay uses these records directly, independent of the bridge's current timeout settings.

Markers:

- `file_reset`: a session record file was replaced or truncated; `data` is the path. The decoder drops its buffered state for that file.
- `record_dropped`: a record too large to store was dropped; `data` is JSON with the path, offset and length.
- `imported`: the session was imported from the agent's history; `data` is JSON with the path and the native id. It lets the bridge find the file again after a restart (see [History import](#history-import-and-command-lists)).
- `base_read`: every file of a session the decoder named in `bases` was read; `data` is JSON with the `native_id` and the `files`. When the bridge knows no session with that id, `files` is empty and a `base_unavailable` diagnostic says so.

## Session record files

A facet's `sources.transcript` is a `TranscriptSource` ([`transcript.ts`](../packages/adapter/src/transcript.ts)). Each function gets a `PathContext`: the `home` of the user the agent runs as (`BridgeConfig.home`) and the `env` (version and facts, through which configuration directories such as a custom config home are passed).

| Member | Meaning |
| --- | --- |
| `roots(ctx)` | The directories the bridge may read, as configured. |
| `accepts(path, ctx)` | Whether a path may be read. Default: strictly inside one of the roots (`pathWithin`). |
| `watch(main, ctx)` | Directories to list for more files of this session: sub-agent files, the next segment in a new date directory. `ctx.now_ms` is given for date-based layouts. |
| `belongs(main, path)` | Optional. Whether a new file found in a watched directory belongs to the session whose main file is `main`; a watched directory may be shared with other sessions. Default: every file `accepts` allows. |
| `split(buffer, file)` | Splits buffered bytes of a file into complete records and says how many bytes it used. `file` is the file as the bridge follows it: its `path`, its `role` (`main`, the role of the decoder's follow request, or `watch`) and the request's `key`. Default `splitLines`: one record per `\n`-terminated line, empty lines dropped, a partial last line kept. A source whose files differ tells them apart by the role (Claude Code's decoder follows the large outputs it saves as `attachment`s, read as plain text in pieces cut at character boundaries that join to the file byte for byte). |
| `ident(first_record)` | A fingerprint of a file from its first complete record, to notice a replaced file. Default `recordDigest` (64-bit FNV-1a; a fingerprint, not a security measure). |

### Reading

- **Path check.** Every path the bridge reads is checked with `accepts` first, whether it came from a hook, from the product or from the decoder. `pathWithin` refuses relative paths, NUL, and paths with `.`, `..` or empty segments rather than normalizing them; POSIX paths must be absolute with `/` separators and no backslashes, while Windows absolute paths (drive letter or UNC) are accepted with either separator and compared case-insensitively against Windows roots. A rejected path gives a `transcript_path_rejected` diagnostic; a hook naming one is answered with status 403. A forged hook cannot make the bridge read arbitrary files.
- **Incremental reads.** The bridge asks for bytes from its read offset (`read_file`, `read_chunk` bytes at a time), splits them, stores each complete record verbatim as a `transcript` raw record (with `file`: where in the file the record starts), keeps a partial last record for the next read, and stores the new offset as a cursor (`store_cursor`). It reads again when the product reports a change (`file_changed`), when a hook for the session arrives, and on `tick` every `transcript_poll_ms` while the session is live, for products that do not watch files.
- **A cursor that was not stored.** When storing a cursor failed and the bridge restarts, it reads the file again from the cursor that was stored. Records whose start it stored already (the raw records say where each one starts) are not stored or decoded again; the first one past them is. A file read again from the beginning after a `file_reset` starts over.
- **Several files.** A session may follow several files, each with its own `FileCursor`. The main file comes from a hook, from `SessionSpec.transcript_path` or from `session_facts`. Other files come from listing the `watch` directories or from the decoder's `follow`. Records of files other than the main one are labelled with the file's role (and key); files found by listing are labelled `watch`.
- **Another session's files.** For `bases`, the bridge looks the native id up among its sessions of the same agent and reads the files that session follows (its main file and segments) once, from offset 0 to their current end, without a cursor and without watching them: the other session may follow them at the same time. The records are stored in this session's raw plane labelled `base:<native id>`, then a `base_read` marker. Decoding the stored records again does not read the files again.
- **Watched directories.** The files a watched directory holds at the session's first listing belong to the time before (in a shared directory, other sessions' records) and are not followed. Files that appear later are followed, each with its own cursor, when `accepts` and `belongs` allow them and no session follows them yet. A directory that first shows up later (a new date directory) has no such baseline: every file in it is a candidate. Requests that arrive while a listing is in progress coalesce into one more listing of that directory alone.
- **Replaced and truncated files.** Normally the bridge only asks for the size and the platform file identity (`stat_file`). Only when the size is smaller than the cursor, or the identity changed, does it read the beginning again and compute the fingerprint of the first record. If the fingerprint differs from the one in the cursor, the file counts as replaced: the bridge stores a `file_reset` record, reports `transcript_reset`, and reads the file from offset 0. The fingerprint is taken only from a complete first record, so a new file of a few bytes that grows is not mistaken for a replacement.
- **Oversized records.** A stored record has at most 2 MiB (`MAX_RECORD_BYTES`). Most of a longer one is image data, so the bridge leaves out the runs of base64 that do not fit (`trimRecord`: from the first on, those that fit stay) and stores the rest unchanged, with a `record_trimmed` diagnostic. The message, tool result or receipt around the images still decodes. A record that is too long without them, or longer than 32 MiB (`MAX_READ_RECORD_BYTES`), is dropped whole and replaced by a `record_dropped` marker, with a `record_dropped` diagnostic. The cursor stays before a record until its end was read, so a restart never begins in the middle of one.

### Attaching mid-run

The bridge can start following a session's records while the agent already runs. There are three ways in, all checked by `accepts`:

1. a hook carries the record path or the native id (the hook itself is routed by `X-ABP-Session`, not by the native id; see [Hooks](#hooks));
2. the product sends `session_facts` with `native_id` or `transcript_path`;
3. the decoder asks to `follow` a file.

The native id is not the session's key: it changes within one process for some agents (clearing the context, resuming another session). The bridge rebinds it only on an explicit switch signal (`HookIdentity.switch`, or a `native` patch from the decoder): it updates `Session.native`, keeping earlier ids in `native.previous`.

## Hooks

A facet's `sources.hooks` is a `HookSource` ([`hooks.ts`](../packages/adapter/src/hooks.ts)). It owns everything agent-specific about hooks.

| Member | Meaning |
| --- | --- |
| `required` | The hooks the adapter needs, in configuration order: `RequiredHook`s with the agent's `event` name, its `purpose`, whether it is `blocking` (the agent waits for the reply) and the `timeout_s` written into the configuration. Capabilities name them as `hook:<event>` or `hook_hold:<event>`. |
| `targets(env)` | Where the hooks can be delivered, preferred first (`HookTarget`). |
| `config(endpoint, options)` | The complete native hook configuration for a `HookEndpoint`. A per-launch configuration may write the ABP session id into it (`abp_session`). |
| `tomlTrust?(path, installed, matches, sha256)` | Optional native trust plan for an authorized product relay. The product supplies the final configuration, an exact command predicate and a digest function. Update only the listed TOML fields, preserve disabled handlers and never authorize unrelated entries. |
| `install(existing, delivery, target)` | An `InstallPlan` that adds or updates the adapter's hooks in a configuration file (`existing` is its text, absent when the file does not exist). |
| `uninstall(existing, target, owner?)` | An `InstallPlan` that removes them. |
| `launchArgs(endpoint, options)` | Arguments that deliver the configuration for one launch, when a `launch` target exists. `abp_session` goes into the hook request header; `native_session` is the agent's own session id, which differs from it on a resume. |
| `identify(payload)` | Reads a payload: a `HookIdentity`, or nothing when the payload names no event. |
| `reply(hook, decision)` | Writes the bridge's `HookDecision` on a held hook the agent's way. It sees the original payload (a question's reply needs the original questions). Default: status 200 with an empty body for `none`. |
| `observeReply(identity, payload)` | The reply to a hook the bridge does not hold, when the default (200, empty body) is not right. |
| `holdBudgetMs(hook)` | How long the bridge may hold this hook waiting for a remote answer, or nothing for never. |

`HookTarget` has a `scope` (`launch`: one launch only; `user`: the user's global configuration; `workspace`: one workspace), the absolute `path` of the configuration file for `user` and `workspace`, its `format` (`json` or `toml`), and `needs_trust` when the user must trust the hooks once inside the agent after installing.

`HookEndpoint` is where hooks are delivered: the `url`, the `token`, and for globally installed hooks a `file` holding the URL (first line) and the token (second line), which the product keeps current.

`HookIdentity` gives the `event` (stored as the raw record's label), the `native_id`, the `transcript_path`, the `cwd`, the `role` (`main` or `subagent`, when the payload says) and `switch` (an explicit switch to another native session, such as a session start after clearing the context or a resume inside the process).

`HeldHook` is a hook request the bridge holds open: its `id` (the `hook_id` of the `hook_http` input), its identity, the original payload, and the interaction it shows up as. `HookDecision` is `none` (no decision: the agent goes on as without the hook), `allow` (with `answers` for questions, or `updated_input` for `interaction.edit_input@1`) or `deny` (with an optional `reason`).

### Install and uninstall plans

`InstallPlan` describes a change to a configuration file as data: the `path`, the text read (`before`), the whole file afterwards (`after`), whether anything `changed`, and a `summary` of the changes for the product's consent screen. `installPlan(path, before, after, summary)` builds one.

- Command-capable file targets accept a `HookEndpoint` for the default forwarding command or a `ProductHookCommand`. Its `command` is identical for every event. The product reads the event from stdin and uses the corresponding `required` entry for output and timeout.
- On install and uninstall, `ownsCommand` identifies product command handlers at any event. In a named-set format the entire `groupName` belongs to the product. Both forms also remove ABP handlers carrying the adapter's `X-ABP-Agent` marker. Other handlers and settings keep their values and key order.
- A missing file starts empty. Before proposing a write, the plan validates the native configuration and verifies that the serialized file parses to the planned value. Malformed JSON or an invalid native structure returns an error.
- Unrelated fields retain their order and original JSON spelling, including number literals and escaped strings. A semantically unchanged file retains its exact input bytes. In Codex this also preserves valid third-party handlers and metadata on unknown events. An invalid native root, a repeated known field, or an invalid handler field invalidates the file. Native integer fields are checked against their original tokens.
- Installing twice changes nothing (`changed` is false).
- A hooks file of an agent that only runs command hooks never gets an `http` entry (in some agents one such entry voids the whole file).
- The product asks the user before writing. Before it writes, it MUST read the file again and give up if the text is no longer `before`, so a concurrent edit is never lost.
- Development and tests never touch an agent's real global configuration: they use a separate configuration home or a `workspace` target in a temporary directory.

### The forwarding command

For agents that only run command hooks, `forwardCommand` gives the command a hook entry runs. Its rules:

- It always exits 0.
- Its own timeout is one second shorter than the hook's (at least one second).
- An observe-only hook (the bridge's answer does not matter) prints nothing, ever: some agents feed hook output to the model, and some treat any output as a decision.
- A deciding hook prints the reply body only when the bridge answers with a 2xx status. A non-2xx answer, a refused connection or a timeout prints nothing. When the bridge makes no decision the body is empty, so the command prints nothing (for some agents `{}` would already be a decision).
- It sends `X-ABP-Token`, `X-ABP-Agent` and `X-ABP-Session`, the last read from the `ABP_SESSION_ID` environment variable.
- The command text is byte for byte the same across installs: some agents remember trust by a hash of the command, and a changed command would make the user review it again. So it holds no URL, port or token. It reads the endpoint from `ABP_HOOK_URL` and `ABP_HOOK_TOKEN`, else from the endpoint file whose path is fixed in the command, and does nothing (exit 0) when neither is there.

### How the bridge handles a hook request

A product can bind an authenticated local caller to its session and submit `session_hook` directly. This path uses the open session’s adapter. For HTTP, the product forwards every hook request to the bridge unfiltered (`hook_http`, see [bridge.md](bridge.md)). The bridge:

1. checks the token in `X-ABP-Token` (status 401 and `hook_rejected` otherwise) and finds the adapter named by `X-ABP-Agent` (status 400 for an unknown agent);
2. parses the body as JSON and lets the adapter `identify` it (status 400 when it cannot);
3. checks a `transcript_path` against the transcript source (status 403 and `transcript_path_rejected` when it is outside);
4. routes the hook to the ABP session named by `X-ABP-Session` when that session belongs to the same agent; only without that header does it look the session up by native id; a hook from an unknown session opens an observed, read-only session (origin `external`) or is dropped, as `external_sessions` says;
5. answers a hook for a session that is still loading at once with "no decision", and records it once the session is ready;
6. records the payload as a `hook` raw record labelled with the event, which the decoder may turn into events, and follows the record path the hook names;
7. holds the hook when it may (below), or answers at once: by default status 200 with an empty body, meaning no decision, so a person at the terminal is never kept waiting.

Hooks belong to the ABP session, not to the native id. The product puts `ABP_SESSION_ID` into the environment of every agent it starts, and the forwarding command sends it. An agent started inside the session (a sub-agent, or an agent run by a tool) inherits that variable, so the bridge guards against it taking over the session. For a hook that names the session but a native id other than the session's current one:

- `role: "subagent"`: handled as the sub-agent's; it does not rebind the native id and does not change the main record file;
- `switch: true`: the native id is rebound;
- anything else: recorded as a raw record, not rebound, with a `foreign_native_id` diagnostic.

### Holding a hook for a remote answer

Some agents run a blocking hook while their own dialog is open. The bridge can hold such a hook until a client answers, then reply through it (the `hook_reply` action, usually through `answerViaHook`).

- The bridge holds a hook only while `permission_hold` is `on` and `holdBudgetMs` returns a budget for it. The budget MUST stay below the hook's timeout; both are adapter data.
- `holdBudgetMs` returns nothing for hooks that must not be held: sub-agents (their dialog is not visible locally while the hook is held), plan approval, and hooks that run before the agent shows its dialog (holding them would hide the dialog from the local user).
- Each held hook goes through `open → answering → answered | closed`; only the first transition out of `open` writes a decision.
- When the budget runs out, the agent exits, the session is detached or forgotten, or the hold can no longer be used, the hook is answered with `none` (diagnostic `hook_hold_expired` for a budget). Holding is meant only for hooks whose failure the agent survives (its dialog stays usable), so a request dropped when the product shuts down does no harm. The agent then shows its own dialog; the interaction gets a new occurrence and is answered from the screen or the terminal.
- A reply never carries rule updates such as "always allow from now on": one answer covers one request.
- After an `allow`, the step machine keeps watching the screen: the agent's own checks may still show the dialog, which then counts as a new occurrence.

### Where each agent's hooks go

| Agent | Target | Notes |
| --- | --- | --- |
| Claude Code | `user` at `~/.claude/settings.json` | Claude Code can scrub credential variables from its child processes. A product may use the launch session id for routing and authenticate its command handler through its own local transport. The main agent’s permission request can wait for a remote answer. |
| Codex | `user`: `$CODEX_HOME/hooks.json` (by default `~/.codex/hooks.json`), `needs_trust` | Command hooks only. Native review or a product-authorized, per-handler trust plan. Never pass `--dangerously-bypass-hook-trust`. Terminal launches MUST use `--no-daemon` so the hook sees the correct `ABP_SESSION_ID`. |
| agy | `user`: `~/.gemini/config/hooks.json`, as ABP's own hook set merged with the sets already there; or `workspace`: `<workspace>/.agents/hooks.json` | Command hooks only, as forwarding commands. Printing anything from `PreToolUse` is a decision (`{}` denies the tool call), and a failing or slow `PreToolUse` hook fails the tool call. |

Global installs happen only after the user agrees; asking is the product's job. In development and tests, Codex runs with its own `CODEX_HOME`, and agy with a `HOME` of its own (its global hooks file is then that home's) or a `.agents/hooks.json` in a temporary workspace.

## Screen parsing

A facet's `sources.screen` is a `ScreenSource` ([`screen.ts`](../packages/adapter/src/screen.ts)): a rule set version (`rules`, written into `screen` record labels and diagnostics) and `parser(ctx)`, which makes a `ScreenParser` for one session. `waitForPrompt: true` tells a bridge configured with `startup_timeout_ms` to wait for `input.ready` before submitting prompts after launch. Keep `input.ready` false while a startup dialog is open and during any redraw before the input box takes text. `parse(screen)` turns a `ScreenSnapshot` into a `ScreenState`:

| Member | Meaning |
| --- | --- |
| `dialog` | A `Dialog` waiting for an answer. |
| `reattached` | The bridge marks a dialog on the first screen after reattaching with `true` in the raw record. A decoder can recover a request whose hook was missed during the gap, including a permission, plan approval, question or form. An existing request keeps its identity and hook data. The screen cannot restore a held hook. Replay uses the same evidence. |
| `input` | The input box: whether it takes text (`ready`), whether it is `empty` (placeholder text does not count), the `text` typed, and a `suggestion`: a next prompt the agent suggests in the empty box (shown, not typed). The decoder sends it as `suggestion` in `session/status` while it is there. |
| `busy` | The agent looks busy; absent when unknown. |
| `blocker` | A startup screen in the way (trust this folder, review hooks, …) that would swallow input: its `kind` and `text`. While it is shown, the bridge holds the input queue and refuses steering with `interaction_pending`, as it does for a dialog. |
| `observed` | A `ScreenObservation`: what the screen shows that some agents show nowhere else (version, session title, model, effort, permission mode, branch, context usage, usage limits, the number of background tasks, the current activity), and other settings by the adapter's `ConfigOption.id` (`settings`, such as Codex's plan mode). An observed `title` is the name of the session itself, with any terminal status indicators and directory suffix removed. Reset times of limits are kept as shown (`resets_text`): local times without a zone cannot be converted. |

A `Dialog` has an `id` (a fingerprint of this instance, to tell it from a new dialog that looks the same), the `rule` that matched with its version (`permission@3`), the interaction `kind`, an optional `title`, the `prompt`, the `options` in screen order, the `questions` of a question dialog when they can be parsed, the `selected` option (from inverse video) and `expires_in_ms` when the dialog shows a countdown.

A `DialogOption` has an `id`, the `label` as shown, the `keys` that choose it on this screen (in text form: `2`, `down`, `enter`), its `kind` (the option kinds of [interactions.md](protocol/interactions.md)) and `persists` when choosing it writes the user's or the project's configuration.

- Options are found by their text, never by their position: the option sets of every agent change with the command and the mode. `optionId(label)` derives the id from the normalized text, without numbering or selection marks.
- Dialogs drawn as option rows share their reading: an adapter describes its own in a `DialogStyle` (the rules' version, the mark of the selected row, whether a number or a hot key chooses a row, a second column that describes it, and what tells one dialog from another besides its rule, prompt and options), and `numberedRows`, `rowKeys` and `dialogOf` read the rows, derive each option's keys and build the `Dialog` with it (`numberedRow` is the row pattern, `lastIndex` finds the last matching line).
- An option that `persists` is chosen only when the client confirmed it (`allow_persist`); otherwise the answer fails with `persist_not_confirmed`.
- `ScreenSnapshot` ([`term/src/screen.ts`](../packages/term/src/screen.ts)) may carry `styles`: per row, `StyleRun`s with a start and length in code points and `dim`, `inverse`, `bold`. Parsers use them to tell placeholder text from typed text and to find the highlighted option. Without styles a snapshot is read as plain text.
- When the parsed state changes materially (`screenStateChanged`: anything but a countdown), the bridge stores it as a `screen` raw record, so decoders can derive interactions from it (an agent without a permission hook) and replays still work. A change of `input.empty` also updates the transient `input_draft` status.

## Step machines

Clients send requests; the bridge turns each into actions with the facet's step machine for that input kind. `InputFactories` ([`define.ts`](../packages/adapter/src/define.ts)) has one optional factory per `InputKind`. A kind left out is not supported, and every capability requiring `input:<kind>` is withheld.

| Kind | Used by | The request carries |
| --- | --- | --- |
| `prompt` | `session/prompt` | the input id, its parts, the text (parts joined, file references and staged attachments written the adapter's way) and the staged attachment paths |
| `steer` | `session/steer` | as `prompt`, plus the running turn |
| `interrupt` | `session/interrupt` | the turn |
| `editQueue` | `input/cancel`, `input/send_now`, `session/interrupt` | cancel, promote or recover a returned draft, with expected text and attachment details |
| `agent_message` | `session/agent_message` | the sub-agent id and plain text. On confirmation the final step returns `{ state: "queued" }` or `{ state: "delivered" }` in `value`. |
| `background_stop` | `session/background_stop` | the resolved task in `task` or an explicit `all: true` for shell commands only |
| `respond` | `interaction/respond`, `interaction/approve_edited` | the interaction (its current occurrence, options, questions and any held hook), the chosen option, answers, reason, form values and the form's `action`, `allow_persist`, and `edited_input` for `approve_edited` |
| `set_config` | `session/set_config`, for settings that apply now | the setting id and value |
| `command` | `session/command` | the input id, the command name and its arguments |
| `action` | `session/action` | the agent action, its parameters, and the input id when it types input |
| `rewind` | `session/rewind`, and a fork from an earlier turn | the target turn, `files: "restore" | "keep"`, the text to send again, if any, and the turns that go, oldest first, each with the first prompt it recorded (`RewindTurn`) |
| `fork` | `session/fork`, for agents that fork inside their own UI: run in the new process, which resumed the original | nothing |
| `exit` | `session/close`, and `session/set_config` for settings applied by restarting | nothing; when the exit does not finish within `exit_timeout_ms`, the bridge asks the product to stop the process |

A setting that requires an idle input box can refuse with `not_idle` without writing any keys. When an agent opens a native picker, wait for evidence of the selected row and the expected choices before typing into it. A new heading can be drawn before the rows of the previous picker have disappeared.

For a setting that applies by restarting, the adapter's launch spec resumes the same native session with the chosen configuration. The bridge keeps the session in `starting` during the gap; only a failed launch reports `exited`.

The bridge uses `composeInputText(parts, attachments, style)` ([`pieces.ts`](../packages/adapter/src/pieces.ts)) for prompts and steering. It preserves each text part, joins adjacent text parts with a newline and separates inline references with spaces. It omits unstaged attachments. A facet's `ReferenceStyle` supplies `file(path)` for workspace references and `attachment(path, part)` for staged paths (both default to `@<path>`). When the style supplies `attachmentLine(path)`, ordinary files go on separate lines at the end in part order, while images stay inline. The shared `terminalReferences` style and `inputPieces` use the same composition rules for both the recorded input and the actual keystrokes.

A bridge-held input can be withdrawn directly. A native row uses `editQueue` with the requested action and the affected rows in order. Every factory also gets an `InputContext`: the session's profile, the session object, the open interactions and the latest parsed screen. The bridge sets `wait_for_prompt` when the terminal is writable, screen snapshots are available, the adapter sets `waitForPrompt` and the product enables `startup_timeout_ms`. Products using this gate must supply snapshots of changes to the draft between paste and submit.

A factory returns an `InputStrategy` ([`input.ts`](../packages/adapter/src/input.ts)), a state machine with one method, `step(observation)`, which returns a `Step`:

- `do` runs the actions and calls `step` again. A prompt or steer can mark initial steps `draft: true` to prepare and check text in the composer. These steps record actions without registering a delivery candidate. The next `do` step submits the verified draft and registers the candidate once.
- `wait`: call `step` again when the condition holds, or after `timeout_ms` with `timed_out` set;
- `done`: finished; `value` becomes the result where the method returns one. An answer that sent text as a message of its own (feedback typed after a rejected plan) ends with `sentAsMessage(text)`: `done` with `sent: { text }` (`SentMessage`), and the bridge stores the text with the answer;
- `abort`: gave up, with a reason.

Actions (`Action`):

| Action | Meaning |
| --- | --- |
| `paste { text, bracketed }` | Paste text, bracketed when the program enabled bracketed paste and `bracketed` is set. |
| `type { text, per_char_ms }` | Type text key by key, for input boxes without bracketed paste. |
| `keys { keys }` | Press logical keys (`enter`, `ctrl+c`, `shift+tab`), encoded for the terminal's current modes. |
| `waitFor { condition, timeout_ms }` | Hold the remaining actions until the condition holds; abort with `timed_out` after the timeout. |
| `delay { ms }` | Wait a fixed time. Only for a beat the agent needs, such as submitting apart from a paste. |
| `hook_reply { hook, decision }` | Answer a held hook. |
| `rpc { method, params }` | Send a JSON-RPC request on the agent connection; the answer arrives as `Observation.rpc`. |
| `send { message }` | Write one message to the agent connection. |

Conditions (`Condition`) are serializable data, not functions:

| Condition | Holds when |
| --- | --- |
| `dialogShown { dialog? }` | a dialog is shown (this one, if named) |
| `dialogGone { dialog }` | that dialog is no longer shown |
| `inputReady { empty? }` | the input box takes text (and is empty, if asked) |
| `screenContains { text }` | the screen contains the text |
| `screenChanged` | the screen changed since the previous step |
| `bracketedPaste` | the terminal has enabled bracketed paste mode (2004) |
| `status { state }` | the latest OSC 7501 report has this state |
| `event { match }` | the decoder emitted a matching event since the previous step. An `EventMatch` gives the event `type` and dotted paths that must equal given values (`"item.body.input_id": "…"`). |
| `localIdle` | the local user is not typing |
| `rpcAnswered` | the last `rpc` was answered |

An `Observation` gives the caller's clock (`now_ms`), the latest screen and its parsed state, the latest OSC 7501 status, the events the decoder produced since the previous step, the hooks the bridge holds for the session, the answer to the last `rpc`, whether the screen changed, whether local or remote typing invalidated the last frame (`screen_stale`), the current terminal paste mode (`bracketed_paste`), whether the local user is active, `timed_out`, and `cancelled` (the client withdrew this input: stop before typing more).

For a control that navigates a terminal, `screenSteps` issues one action at a time and requires a changed screen before the next action. An unrelated redraw cannot extend the deadline. Local input, cancellation, a dialog or a blocker aborts the sequence. `menuCommand` needs an empty ready prompt. `menuKey` needs exactly one selected row and one matching target. The adapter checks the current view and identity again after navigation and waits for a native acknowledgement after submission. The decoder settles the task from lifecycle evidence independently of the input receipt.

A verifying strategy can return an abort with `requeue: true` before any write when the composer becomes unavailable. The bridge holds the untouched prompt or steer ahead of its followers until a fresh, ready and empty composer appears. Other abort reasons travel to the client as the error name. `dialog_gone`, `timed_out`, `unexpected`, `rejected` and `local_input` abort an input that may have started. `dialog_open`, `input_draft`, `not_working`, `only_background` and `persist_not_confirmed` mean nothing was typed because a precondition did not hold.

Rules:

- Before pressing keys that answer a dialog, a step machine MUST check that the dialog is still the one it means to answer (`dialogStillShown`), and abort with `dialog_gone` otherwise. A stale answer never lands on another prompt.
- Every key, paste and typed text waits while the local user types. A step machine that waits longer than `local_input_max_wait_ms` gives up with `local_input`.
- Inputs for one session run one at a time.
- The bridge stores each step that does something as an `input` raw record.

Shared building blocks ([`steps.ts`](../packages/adapter/src/steps.ts)); adapters compose them instead of writing step machines by hand:

| Block | What it does |
| --- | --- |
| [`stopInTaskMenu(ids, position, menu)`](../packages/adapter/src/task-menu.ts) | The adapter derives the running row position from native launch ids. Recheck the visible list and selected index at each step. Compare state updates against the original `background.tasks` id sequence by default. Set `menu.tracksBackground` to false only for ids obtained independently of that list. A single stop dismisses its own task menu on success, failed lookup or timeout. On failure after submitting the command, compare the screen with the empty prompt seen before typing. A menu can keep the input box visible even when its hints are unrecognizable. Unless the original prompt has returned, send Escape once and wait for a changed screen with an empty, ready prompt. A pre-existing draft, local input or another dialog must not receive an Escape. |
| `pasteAndSubmit(text, options)` | Refuses while a dialog or a startup screen (`blocker`) is shown (`dialog_open`) or the input box holds a draft (`input_draft`), optionally waits for the input box, pastes or types (or pastes several `pieces` one after another, for an agent that treats a paste by its content), optionally waits a beat, and submits. |
| `typeInput(request, options)` | Types an input for an agent whose terminal takes a staged image as its path pasted on its own (`inputPieces`, which uses `terminalReferences` for `Attachment: <path>` lines and `@path` workspace mentions), then the submit keys (Enter, or `submit`); with images, the keys wait until the screen shows them attached (`attachedImages`, by default the `[Image #N]` marks in the input box); `before` runs first (an agent that takes text only once it is ready). |
| [`verifiedInput(request, options)`](../packages/adapter/src/verified-input.ts) | Paste the same pieces as `typeInput` and verify the visible draft and image count before sending the submit keys. The adapter supplies safe clear keys, a current attachment count and a matcher for the visible draft. Multiline text requires bracketed paste mode. Never paste images twice. At most three pastes share a fixed deadline. Local edits, dialogs and unrelated text prevent replacement. |
| `answerDialog(options)` | Answers a known dialog by option id: checks it is still shown, presses the option's keys, waits for the dialog to close. |
| `answerDialogByOption(options)` | As `answerDialog`, choosing by option id or by option kind; presses a `persists` option only with `allowPersist`; can type text after choosing. |
| `answerViaHook(interaction, decision, fallback)` | Replies through the held hook of the interaction when there is one, otherwise runs the fallback (usually keys on the dialog). |
| `clearInput(options)` | Clears a non-empty input box and waits until it is empty; with `maxPresses`, presses again while text is left (keys that clear one line of several). |
| `cycleUntil(options)` | Presses keys that move a setting (a mode cycle, a scale) one press at a time, each after the previous one showed, until the value read from the observation is the target; gives up after `maxPresses`. |
| `interruptSafely(options)` | Presses the interrupt keys only while the agent is working, because some keys do something else when idle (quit, open a rewind picker); otherwise aborts with `not_working`. Working is an OSC `working` report or a busy screen (`workingByDefault`), or what the adapter's `working` predicate says (Claude Code counts a dialog it waits on, OSC `blocked`, too). |
| `awaitDelivery(inputId, timeoutMs)` | Waits for the decoder to emit the user message of the input; finishes with `{ delivered: false }` after the timeout, which leaves the input `unknown` rather than failed. |
| `sendKeys(keys)` | Presses keys. |
| `rpcRequest(options)` | Sends a JSON-RPC request and finishes with its result; an error aborts with `rejected`. |
| `sendMessage(message)` | Writes one message to the agent connection. |
| `sequence(...strategies)` | Runs strategies one after another; the first abort ends it. |
| `until(holds, timeoutMs, what, reason?)` | Waits until a condition read from the observation holds; gives up after `timeoutMs` with `reason` (default `timed_out`). |
| `noDialog()` | Refuses with `dialog_open` while a dialog or a startup screen (`blocker`) is shown, since keys would land on it. |
| `inputReady(timeoutMs)` | Waits for the input box (after a start, a picker, a view), up to `timeoutMs`. |
| `dialogOnScreen(kind)` | Waits a moment for a dialog of `kind` to be drawn (an OSC report or a hook may come before it), aborting with `dialog_gone` after 5 s. |
| `submitCommand(text, options)` | Pastes a slash command and submits it; when the command is still in the input box a moment later (the first Enter took the completion menu's choice), Enter again. |
| `flat(text)` | Text as the input box shows it, for comparing (whitespace collapsed). |
| `strategy(step)`, `doOnce(actions)`, `refuse(reason)` | A strategy from a step function; actions performed once; a strategy that gives up at once. |

A terminal facet may also give `rewindPlan(removed)`: from the turns a rewind would remove (oldest first, with their prompts), what the agent can do with files (`restore`, `keep`, or nothing) and the user text it gives back to the input box. The bridge uses it for the rewind preview. The [Claude Code confirmation](protocol/input.md#rewind-edit-and-resend-fork) waits on `screenChanged` when a terminal write ends inside the quote or before the restore choices appear. To give the turns their prompts, the bridge keeps the first user message of each turn in memory (its first 500 characters).

An agent that forks only at its latest point but has a `rewind` step machine forks from an earlier turn too (`session.fork@1 { at_turn }`): the bridge launches the fork with a run ahead of the queue, which starts once the new agent is up and free and runs the new session's `rewind` step machine back to the fork point, with the original session's turns after it (taken when the fork was previewed) and the fork's first input as the resend. Nothing else is sent to the new session before that. A rewind's confirmation likewise uses the turns its preview took.

An agent that forks only inside its UI has a `fork` step machine: the bridge launches the fork (launch mode `fork`, which for such an agent resumes the original), then runs the `fork` step machine in the new process with a run ahead of the queue that starts once the agent is up and free, and records `{ kind: "fork", action: "done", from }` when it is done. A fork from an earlier turn then runs the rewind as above, and the first input comes last. If the fork step machine gives up, the rewind and the first input are not sent (the process is still in the original session).

## Kitty keyboard protocol and terminal queries

`ModeTracker` ([`term/src/vt.ts`](../packages/term/src/vt.ts)) follows the modes a program sets, across chunk boundaries, including the Kitty keyboard protocol's flag stack: `CSI > flags u` pushes (the stack is bounded at 16 entries), `CSI < n u` pops `n`, `CSI = flags ; how u` sets, adds or removes flags on the top entry, and a full reset (`ESC c`) clears everything. While the flags in effect are not 0, `keyEncoder` encodes keys in the Kitty form (`CSI code ; modifiers u`) for the keys that are ambiguous in the legacy encoding (escape, anything with ctrl or alt, shift+tab), and for every key when the "report all keys" flag is set; otherwise it uses the legacy encoding. When the "report event types" flag is set, a press carries its event type explicitly (`CSI code ; modifiers:1 u`): the protocol allows leaving it out, but Codex ignores a key without it. `modeReplay` puts a freshly reset terminal into the current modes, Kitty flags included, at the start of a client's initial picture.

Programs send terminal queries (DA1, DA2, cursor position, XTVERSION, DECRQM, colors, the Kitty keyboard flags, the OSC 7501 probe). Each query MUST have exactly one answerer, or the extra answer is read as user input. The rules ([terminal.md](protocol/terminal.md)):

- The product's terminal emulator answers ordinary queries: the local window's emulator if there is one, otherwise a headless emulator the product runs for the terminal. Queries such as the cursor position MUST be answered synchronously, in byte order; the bridge's screen snapshots arrive too late for that.
- The adapter declares which queries must not be answered, in the facet's `terminal`: `TerminalQuirks` ([`terminal.ts`](../packages/adapter/src/terminal.ts)) has `answer`, which maps each `TerminalQuery` (`da1`, `da2`, `dsr_cursor`, `xtversion`, `decrqm`, `osc_color`, `kitty_keyboard`) to `standard` or `never` (kinds not listed are answered as standard), and `avoid_keys`, key sequences with side effects in some states (documentation; step machines avoid them themselves). The product reads the table with `BridgeEngine.terminalQuirks(session)` and configures its emulator.
- Only the bridge answers the OSC 7501 probe, and only when the facet's `sources.osc` has `answerProbe` and the terminal is writable. The product's emulators, the local window's included, MUST swallow the probe. Within one chunk of output, the bridge's probe answer MUST be written before the emulator's answers (some agents use DA1 to time out the probe): the product hands output to the bridge first, then writes its emulator's answers.
- Remote clients never answer queries: kind-2 frames are for display only.
- Nothing answers while replaying stored bytes or drawing an initial picture.

For example, Claude Code declares `kitty_keyboard: "never"` (an answer would put a stray `u` into its input box), and Claude Code and agy need the OSC 7501 probe answered before they report status.

## Diagnostics

A `Diagnostic` ([`diagnostics.ts`](../packages/adapter/src/diagnostics.ts)) has a stable `code`, a `severity` (`info`, `warning`, `error`), the `session` and `capability` it concerns, a `message` for people and structured `data`. Codes are an open enum; products show unknown ones by their message.

| Code | When |
| --- | --- |
| `untested_version` | the version is in the supported range but not tested. The default policy withholds write capabilities |
| `unsupported_version` | the version is outside the supported range |
| `version_unknown` | the version is unknown. The bridge withholds write capabilities even with `allow_untested_writes` |
| `capability_withheld` | a declared capability is withheld (`data.missing`: the unmet requirements of the closest group) |
| `hook_missing` | a hook a capability needs is not installed |
| `hook_rejected` | a hook request with a wrong token, an unknown agent or an unreadable payload |
| `transcript_path_rejected` | a record file path outside the agent's directories |
| `transcript_reset` | a record file was replaced or truncated and is read again |
| `decode_failed` | the decoder failed on a record (`data.raw_seq`) |
| `screen_rule_miss` | the screen rules did not recognize something they should have |
| `step_aborted` | a step machine gave up (`data.reason`, `data.input_id`) |
| `delivery_unknown` | an input was typed but its delivery was never confirmed |
| `hook_hold_expired` | a held hook was released after its budget |
| `foreign_native_id` | a hook named another native id; it was kept apart |
| `record_dropped` | an oversized record was dropped |
| `record_trimmed` | image data that did not fit was left out of an oversized record |
| `adapter_failed` | adapter code failed |
| `session_refused` | `strict_tested_only` refused a session |
| `store_failed` | a store append or write failed; the bridge tells subscribers it lost events ([bridge.md](bridge.md#store-failures)) |
| `events_unreadable` | a session's stored events could not be read; its raw records are decoded again into a new epoch |
| `summary_unreadable` | a decoder upgrade could not read the session summary and used the open time for the missing creation time |

Diagnostics go to the product as `notify` outputs with a `diagnostic` notice. Those about capabilities are summarized for clients in `Session.withheld`.

## The terminal facet

`TerminalFacet` ([`define.ts`](../packages/adapter/src/define.ts)) brings the parts above together:

| Member | Section |
| --- | --- |
| `manifest` | [Manifests](#manifests-and-the-version-policy) |
| `version` | [Manifests](#manifests-and-the-version-policy) |
| `resolve(env)` | [Resolution](#resolution) |
| `sources.hooks` | [Hooks](#hooks) |
| `sources.transcript` | [Session record files](#session-record-files) |
| `sources.osc` | `OscSource`: OSC 7501 reports are always recorded; `answerProbe` says whether the bridge answers the support probe |
| `sources.screen` | [Screen parsing](#screen-parsing) |
| `decoder(ctx)` | [Decoders](#decoders) |
| `input` | [Step machines](#step-machines) |
| `references` | [Step machines](#step-machines): how file references and staged attachments are written into an input |
| `terminal` | [Terminal queries](#kitty-keyboard-protocol-and-terminal-queries) |
| `launch(request)` | [Launch requests](#launch-requests-and-pre-trust) |
| `history` | [History import](#history-import-and-command-lists) |
| `commands` | [Command lists](#history-import-and-command-lists) |
| `trust` | [Pre-trust](#launch-requests-and-pre-trust) |
| `rewindPlan(removed)` | [Step machines](#step-machines) |

How the three agents of the first phase fit it (adapter status is in [`adapters/README.md`](../adapters/README.md)):

| | Claude Code | Codex | agy |
| --- | --- | --- | --- |
| Version | from launch | from launch | from launch |
| Hooks | user-wide command hooks | user-wide, trusted once | user-wide, merged |
| Permission requests | `PermissionRequest` hook of the main agent, held up to 570 s (its entry's timeout is 600 s) while the dialog is open (plan approval and sub-agents are not held); the screen | `PermissionRequest` hook, observed only (it runs before the dialog, so holding it would hide the dialog); OSC; answered by keys on the dialog (D61) | no permission hook: OSC `blocked` and the screen (`screen` raw records); answered by the option's number on the dialog |
| Session records | `~/.claude/projects/` (or the configured config directory, as the `claude_config_dir` fact); sub-agent files in `<session>/subagents/`; large outputs saved to `<session>/tool-results/`, followed by the decoder | `$CODEX_HOME/sessions/<yyyy>/<mm>/<dd>/`, a file only after the first prompt; a new segment goes into the directory of the local day it starts (the product gives the UTC offset as the fact `utc_offset_minutes`; UTC without it); a date directory holds every session's files, so only segments of the same thread belong; `/clear` starts a new thread its `SessionStart` hook names; sub-agent files are followed from their `SubagentStart` hook | one directory per conversation, `brain/<id>/.system_generated/logs/transcript_full.jsonl` (the id is the directory's name); a sub-agent is a conversation of its own (its hooks carry no user input: `role: "subagent"`), its file followed from the call that started it; a fork's file holds only its own steps (the decoder reads the original's through `bases`) |
| Rewinds | a parent-pointer tree (`currentBranch`) | a new segment file keeping the thread up to its `history_base.end_ordinal_exclusive` | step numbers going backwards: the next step after a rewind is numbered again from the rewind point (the file keeps the abandoned steps) |
| OSC 7501 | reports after the probe is answered | reports without a probe | reports after the probe is answered |
| Terminal queries | `kitty_keyboard: "never"` | the first output asks for the cursor position: the emulator must answer in byte order | standard answers; it works without a Kitty keyboard answer |
| Launch | `--session-id` for a new session, `--resume` (with `--fork-session` to fork; from an earlier turn the new process rewinds), `--model`, `--effort`, `--permission-mode`; auto-update turned off by the product's environment | `--no-daemon` always; `resume` and `fork` subcommands (from an earlier turn the new process rewinds), `-m`, `-c model_reasoning_effort=…`, `-a` and `-s` for a permission preset | `--conversation` to resume, and to fork (the bridge then types `/fork`, `input:fork`); `--model <model>-<effort>` (the effort is part of the model id), `--mode` (no flag for the default mode) |

## History import and command lists

`HistorySource` ([`sources.ts`](../packages/adapter/src/sources.ts)) serves `bridge.import@1`:

- `roots(ctx)`: the directories to list;
- `classify(path)`: what an entry of a listed directory is: a `directory` to list as well (Claude Code keeps one directory per project), one `session`'s record file, or `other`;
- `summarize(head, tail, path)`: from the head and the tail of a file (and its path, for an agent whose records do not name the session: agy's id is the name of the conversation's directory), a `NativeSessionInfo` with the `native_id`, the `cwd` (from which the product derives the workspace; never on the wire), the `title`, `created_at`, `last_activity_at` and whether it is `resumable`.

How `sessions/import` runs, for the agents listed in `BridgeConfig.import`:

1. The bridge lists each root (`list_dir`), and each `directory` entry in turn, at most `MAX_HISTORY_DEPTH` (4) levels below a root and each directory once. It keeps the `session` entries, skipping files and native ids it already bridges, up to the request's limit (200 by default).
2. It reads the first chunk of each file as the head (`read_file`). A file longer than one chunk is asked for its size (`stat_file`) and its last chunk is read as the tail; without a size (the product has no `stat`) the bridge reads on to the end. Then it calls `summarize`. Files that cannot be summarized, or whose last activity is older than `since`, are skipped.
3. Each remaining file becomes a session with origin `imported`, presence `detached` and the `resumable` the adapter found. The session needs an id from the product's generator.
4. The bridge stores one `transcript` raw record labelled `imported`, with the path and the native id, as a marker, a cursor at offset 0 for the file, and the session's summary. The session stays cold: its records are read when it is first used. After a restart the cursor in the session's head names the file before anything is read, so importing again skips it, and the marker tells the bridge which file to follow once it is used.

The bridge reads only the directories the adapter declares, and only the files it needs. An adapter MUST NOT name a file that lists every session of the machine (such as an agent's global history index): that would expose every session at once.

`CommandSource` serves `session.commands@1`: `builtin(version)` gives the built-in slash commands of an agent version; `dirs(ctx)` names the directories holding custom commands and skills; `parse(path, content)` turns one command file into a `SlashCommand`. Commands or skills the decoder finds in the session records reach `Session.commands` through `session_updated`.

## Launch requests and pre-trust

A facet's `launch(request)` turns a `LaunchRequest` ([`launch.ts`](../packages/adapter/src/launch.ts)) into a `LaunchSpec`, or an error.

`LaunchRequest` carries the ABP session id (`abp_session`), the working directory (`cwd`, resolved by the product), the `mode` (`new`, `resume` or `fork`), the agent's own session id for `resume` and `fork` (`native_session`), launch settings (`config`: model, effort, permission mode, …), a `HookEndpoint` when the hooks are delivered for this launch only (`hooks`), extra arguments from the user (`args`, appended last) and extra environment variables (`env`).

When resuming, adopting or forking a session, the bridge supplies the known permission mode in `config.mode`. An explicit resume setting takes priority. Claude Code receives `--permission-mode` even for manual mode (`default`). Codex receives `-a` and `-s`. agy uses `--dangerously-skip-permissions` for bypass, no flag for default and `--mode` for the other modes.

`LaunchSpec` says what to run, as data: the `program`, its `args`, the environment variables to add (`env`), the `cwd`, and the `framing` of the agent connection for structured forms (absent for terminal launches). The bridge always adds `ABP_SESSION_ID`. Where and how the program runs is the product's choice: it connects a PTY (terminal form) or stdin and stdout (structured forms).

- A launch spec MUST NOT contain anything that writes the user's global configuration. For example, Claude Code runs with auto-update turned off through the product's environment, and Codex always runs with `--no-daemon`.
- The bridge asks for a launch with the `launch` output and gets the outcome back as `launch_result` ([bridge.md](bridge.md)).
- When an agent does not distinguish a launch setting in its own raw sources (for example, a flag whose screen output matches another mode), a terminal facet MAY define `recordLaunchConfig(config, previous)`; when it returns a non-empty map, the bridge appends an `input` raw record labelled `launch_config` so the decoder can distinguish it and replay deterministically.

`TrustSource` writes folder trust ahead of time, so that the agent's "trust this folder" screen does not block a new session: `target(ctx)` says which configuration file holds trust (a `HookTarget`), and `plan(existing, cwd)` gives an `InstallPlan` under the same rules as hook plans. The product asks the user, then applies the plan (through `Bridge.applyPlan` and its `Plans` interface). A product MAY instead leave trust alone and let a client answer the trust screen remotely when it appears (`interaction.dialog@1`; choosing "trust" needs `allow_persist`).

## The built-in `shell` adapter

`adapters/shell` is a plain terminal without an agent, shipped with ABP so that products do not write their own. Like `echo` (the scripted test agent), it depends on no real agent. It is one ordinary `defineAgent` call:

- It has only the terminal form. `launch` starts a login shell (`-l`) with no agent arguments. The program is the first of: the `shell` launch setting (`LaunchRequest.config.shell`), `SHELL` in the launch request's environment (`LaunchRequest.env`), otherwise `/bin/sh`. Nothing is expanded: the program runs as given, never through a shell that would read `$SHELL` itself.
- Its version source is `none`: nothing is narrowed for it.
- It declares only `terminal.view@1` (`terminal.read`) and `terminal.input@1` (`terminal.write`). Every other session capability is withheld as `not_supported_by_agent`.
- It has no hooks, no session record files, no screen rules and no OSC 7501 (a shell does not send it); its decoder produces nothing. Terminal queries are answered by the product's emulator as usual.
- Its session has a presence as usual (`live` while the process runs, `exited` after it). Its activity has no evidence and stays `unknown`. It has no turns, items, interactions or pending inputs.
- It is not resumable: when the shell exits the session ends, and a new shell is a new session.
- It is tested like echo, with scripts: the terminal plane rules (the initial picture, backpressure, the local user first, sizes, `typing`).

## Native input queues

A terminal parser reports visible queue rows and pending steers separately in `ScreenState.queue`. Each row can claim one input ID. Normalize truncated previews to a trailing ellipsis and compare without whitespace because terminal wrapping can split a word. Identify a clipped composer explicitly. Report `clipped` for a queue the terminal has no room for, and end its last visible row with an ellipsis. When the terminal folds the middle of a draft, split it at the fold markers into `input.fragments`. Each fragment must be nonempty and match the original in order without overlap, including during clearing. A contiguous visible portion of a recalled draft is evidence only after the corresponding rows disappear. Bound line deletions by the original text wrapped at the observed terminal width, counting wide CJK characters as two columns and preserving explicit line breaks. Verify the remaining text after each batch of line deletions. During a partial repaint wait without writing more keys. Report recovery only when the composer is empty. If a recall key removed rows into a previously empty composer and recovery fails, the bridge cancels those undelivered rows and leaves the remaining draft in place. A direct terminal steer can overtake an identical queued prompt. Use the queue submit key for `TextInputRequest.queue`. The edit factory promotes queued rows, or verifies the draft recalled by an edit key or interrupt before clearing it. A promotion that recalls text first requires the same verification before submission. Where promotion requires an advertised shortcut, refuse the edit if the hint is missing. The product supplies selected settings as facts. The ledger reserves native candidates until the transcript confirms them or an edit withdraws them. A picture counts wherever `[Image #N]` stands in the place of a path of the message, also when the composer has room only for the end of a long one.

A recorded enqueue confirms ownership even when the agent later consumes several queued messages in a single turn. Match image-bearing prompts by their input ID. For a recorded enqueue the native pending state is `queued`, including when the agent was already working before its first transcript line arrived.

InputLedger.batch matches a joined transcript against normalized candidates and returns the original text of each prompt so line breaks survive delivery. InputLedger.merged divides a recorded message that joins queued prompts line by line, in any order and with the person's own text after them, into the recorded text of each. Text after the prompts counts as such only when all their rows left the queue.

The queue edit request carries staged texts and, when images are present, the image count and plain message bodies. The adapter can refuse before editing if clearing an attachment would interrupt work.
