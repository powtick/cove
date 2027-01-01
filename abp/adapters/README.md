# Adapters

One package per agent. Each declares everything about its agent in a single `defineAgent({...})` call from [`@agent-bridge/adapter`](../packages/adapter/): versions, capabilities with their requirements, and one facet per access form. Adapters are the only place where agent-specific knowledge lives. They depend only on `@agent-bridge/protocol`, `@agent-bridge/term` and `@agent-bridge/adapter`, and do no I/O. The contract is specified in [`spec/adapter.md`](../spec/adapter.md).

| Package | Agent | Forms | Status |
| --- | --- | --- | --- |
| [`@agent-bridge/adapter-claude-code`](claude-code/) | Claude Code | `terminal`, `sdk` | Read and write paths complete for the terminal form: global command hooks, the main agent's `PermissionRequest` held for remote answers, session records with sub-agent files and saved large outputs, OSC 7501, screen rules (dialogs, input box, status lines, the `/model` picker), a decoder for turns, items, interactions, state, to-dos, commands and goals, step machines for supported input kinds (`fork` uses a separate launch), history import and the command list. Supported range `[2.1.0, 3.0.0)`, `2.1.322`, `2.1.336`, `2.1.348`, `2.1.353` and `2.1.358` tested; the sdk form decodes nothing. |
| [`@agent-bridge/adapter-agy`](agy/) | agy | `terminal` | Read and write paths complete for the terminal form: forwarding hooks installed as ABP's hook set in `~/.gemini/config/hooks.json` (none held: agy has no permission hook), the record file with its sub-agents' files, OSC 7501 (the bridge answers the probe), screen rules (dialogs, startup screens, the input box, the status line, the review panel, the login selector on startup or reattachment), a decoder for turns, items, interactions, state and commands, step machines for supported input kinds (`fork` types `/fork` in a process resumed on the original), history import and the command list. Supported range `[1.5.0, 2.0.0)`, `1.5.21`, `1.5.30`, `1.5.31`, `1.5.32`, `1.6.0` and `1.6.7` tested. |
| [`@agent-bridge/adapter-codex`](codex/) | Codex | `terminal`, `appServer` | Read and write paths complete for the terminal form: forwarding hooks in `$CODEX_HOME/hooks.json` (none held: the permission hook runs before its dialog), rollout files with their later segments and sub-agent files, OSC 7501, screen rules (dialogs, startup screens, the input box, the status line, pickers, the transcript view), a decoder for turns, items, interactions, state, commands, goals and reviews, step machines for supported input kinds (`fork` uses a separate launch), history import and the command list. Supported range `[0.160.0, 1.0.0)`, `0.167.0`, `0.177.3`, `0.177.4`, `0.179.0` and `0.180.0` tested; the appServer form decodes nothing. |
| [`@agent-bridge/adapter-echo`](echo/) | Echo | `terminal` | A scripted fake agent for tests and the dev tool that uses every part of the terminal form. Version `1.0.0` is tested. Never published or registered in a product. |
| [`@agent-bridge/adapter-shell`](shell/) | Shell | `terminal` | A plain terminal without an agent: `terminal.view@1` and `terminal.input@1`, nothing else. Its version does not matter (`version: { from: "none" }`). |
| [`_template`](_template/) | | `terminal` | The starting point for a new agent. Compiled, registered nowhere. |

For file edits, use the [diff blocks](../spec/protocol/timeline.md#tool-calls) of a tool call. Claude Code can supply a structured patch, agy supplies text fragments, and Codex can report several files in a single `exec` call. Each adapter uses the same path, change and bounded text fields.

The Claude Code decoder identifies stopped tasks from task notifications with an id or successful `TaskStop` results. A group stop marker has no task id. The decoder treats it, API routing metadata and model-only context attachments as bookkeeping. On 2.1.353 the `call-started` and `declined-call` lines repeat a tool call's `PreToolUse` hook and permission denial, the `edited_text_file` attachment repeats file context, and the new user, queue, attachment and hook payload fields repeat existing state or supply model context.

A successful Claude Code `TodoWrite` replaces the entire task list. A later `TaskUpdate` for an ID from the replaced list cannot bring it back. Failed or invalid writes leave existing tasks alone.

Claude Code reports `Session.context.window_tokens` when the main prompt’s hook gives its context window size and its recorded reply gives token usage. Either one can arrive first.

Claude Code records its progress notes as thinking blocks whose signature names the kind `narration`. The decoder reports them as thinking summaries ([`reasoning`](../spec/protocol/timeline.md#item-types) with `summary: true`). All other thinking has `summary: false`.

When Claude Code compacts context while idle, the decoder keeps the compaction on the preceding turn and returns the session to idle without waiting for a `Stop` hook. The `compact_file_reference` attachments seen on 2.1.348 supply context to the model and produce no timeline items.

Claude Code reports an API failure that stops the agent in [`Session.state.error`](../spec/protocol/sessions.md#the-state-model). A quota or credit limit has the name `usage_limit`. Other rate limits use `rate_limited`. The message preserves the agent's explanation, including any reset time it gives, even when the full text appears only during a retry.

Claude Code matches the navigation hints and active question tab before testing the permission prompt. Both dialogs can end in `esc to cancel` and ask “Do you want to …?”. The Ask picker supplies the full prompt across quoted or unquoted lines. The adapter checks all those lines against the question before sending keys. On the picker's write-in the hints are those of a text field (`enter to submit` or `enter to confirm`); they still identify the picker, since that row is where a written reply puts the cursor.

Claude Code reports the native English label of every mode in its Shift+Tab cycle. Products can use the same choices including bypass (`BYPASS_MODE_CHOICES`) for the launch menu.

The Claude Code launch settings merger accepts a product-owned `stagedDirectory` for this launch. It adds that directory to `permissions.additionalDirectories` alongside the configured paths. An opaque settings file stays in place and uses the agent's native directory confirmation.

Claude Code can record a steer as a `queued_command` with a string or with text and image blocks. Both forms confirm delivery to the running turn. The adapter removes [paired paste delimiters](claude-code/README.md#decoding-decoderts) even when they wrap the entire steer, so the enqueue and the message match the same input. It keeps the images on the message and ignores image markers and staged paths when matching the input.

agy can draw an empty prompt under a custom model label while history is loading. Its [screen rules](agy/README.md#sources) block typing in the conversation picker. With the startup screen gate enabled, [prompts and steers](agy/README.md#writing-inputts) wait for a matching draft before submitting once. A missing draft can be replaced within a fixed budget. An unconfirmed submission stays visible and leaves the queue free to advance. The first use on a device shows the color scheme, then the terms page; both belong to one startup turn, so confirming the first leaves the second's card open.

Codex can display a startup draft that treats pasted image paths as plain text. The [screen rules](codex/README.md#sources) recognize the loading banner with or without its animated logo. The bridge keeps the first prompt queued even if Codex reports idle. The model status line marks the end of the draft even when a service tier follows the effort and the shortcut footer is absent. Once the full prompt is ready, the adapter pastes each image path separately and waits for all the image markers before pressing Enter.

Codex marks a verified patch rejection as a failed edit even if the surrounding script catches the error and exits successfully.

The Codex question recording checks both `request_user_input_async` followed by a normal prompt and a numbered question from `message_user`. Pressing a number submits the selected answer immediately. The decoder pairs the nested question and its answer by hook call id, even when the highlighted row never changes.

The Codex recorder removes long tool definitions returned by a tool lookup inside an `exec` result. It retains the exit status and ordinary command output.

The Codex recording profile sets low effort for both default and Plan mode. The recorder and the input strategy read the Plan mode indicator on the model line or in the shortcut footer below a wrapped title. The recorder verifies the model and effort before submitting a plan prompt. For macOS recordings the outer sandbox denies reads of the real home and confines file writes to the temporary lab. Only under this policy does Codex run ordinary commands without a nested sandbox. Approval scenarios still use read-only mode. Sub-agent recordings wait for the parent to finish reporting a nested task, an interrupted child or an approved child command. The command-list recording waits for a slash in the input box and removes it with one Backspace before running `/ps`. The background terminal hint mentions `/ps` even when the menu is closed. A pinned executable directory for a recording run is named by `ABP_RECORD_CODEX` (inside the lab, so the sandbox sees it).

The Claude Code and Codex recorders wait for the terminal to leave the working state after a stop hook before attempting to quit. The Claude Code recorder scrubs macOS and Linux home directory names the model guesses in commands. A pinned executable for a recording run is named by `ABP_RECORD_CLAUDE` (inside the lab, so the sandbox sees it). The recorder scrubs macOS per-user temporary paths from tool output for all agents. A sandboxed tool can quote the host directory even when the terminal wraps the file name onto a second line.

The Claude Code `steer-with-image` recording holds a foreground command on a named pipe. A client queues a message with text and a PNG, then calls `input/send_now`. The recorder releases the command when the native queue receives the message. It checks for the original input id, text and image reference on the delivered steer and for the input to leave the queue.

Clients can use the tested terminal versions listed above for reading and writing. Codex 0.177.3 and 0.177.4 accept asynchronous questions. On 0.177.4 a nested tool can also ask at the terminal. Only 0.167.0 among the tested versions offers the numbered picker for remote answers. On Codex 0.179.0 and 0.180.0 a new chat disables goals and `/goal` selects a model for persistent mode, so its session actions omit the goal actions and `goal` is skipped by the recording profile. From agy 1.6.0 sub-agents no longer have the `ask_question` tool; the parent agent still asks questions. On agy 1.6.7 the banner of a child's approval includes its role, which must match the blocked row along with the agent type and the tool. Stopping a task or exiting can send a separate `PostToolUse` that confirms a background command was cancelled. Another version in an adapter's supported range is decoded but bridged read-only: every capability that writes to the agent is withheld as `untested_version`.

The standard scenarios of the three real agents are recorded in `fixtures/<agent>/<version>/` (`bun run record <agent>`, see [tools/dev/README.md](../tools/dev/README.md#recording-fixtures-bun-run-record)). The version manifest keeps the latest result for each scenario across named retries. What the recorder knows about each of them is in `test/record.ts` in its directory. Each has a capability script driven by those recordings, `test/script.ts`: it plays recorded hooks, record lines, OSC 7501 reports and screens into the conformance `World`, so the capability cases run on real data (`packages/conformance/test/agent-scripts.test.ts`). `test/cases.json` says which cases pass, which fail for now and why, and which are skipped and what is missing; `bun tools/fixtures/agent-cases.ts` writes it again. A profile can add native scenarios and override standard ones by name. See `bun run record --list` for the per-agent set. The prompt suite checks that a multiline paste produces one user message with the original text and input id. The background script replays the launch and outcome separately, preserving the native ids across the two slices.

An installed version that is inside an adapter's `supported` range but not in its `tested` list is upgraded by recording it and comparing the recording with the baseline: follow [UPGRADING.md](UPGRADING.md). The baseline can also contain decoder excerpts with only `meta.json`, `raw.jsonl` and `expected.items.jsonl`. The comparison replays these locally and checks the candidate with the same capabilities it would have after promotion and leaves the installed manifest unchanged.

A product registers the adapters it supports by passing them to the bridge:

```ts
import claudeCode from "@agent-bridge/adapter-claude-code";
import agy from "@agent-bridge/adapter-agy";
import codex from "@agent-bridge/adapter-codex";
import shell from "@agent-bridge/adapter-shell";

new BridgeEngine({ /* … */ adapters: [agy, claudeCode, codex, shell] });
```

## Background work in terminal sessions

Each row gives the minimum recorded version for `status.background@1` and `item.subagent@1`. Both require a transcript. Codex also requires `PreToolUse` for background commands and `SubagentStart` for the child index. Control requires a writable terminal, a screen and the corresponding input strategy. The version policy above also applies.

| Agent | Deliveries | `session.background_stop@1` | `session.agent_message@1` |
| --- | --- | --- | --- |
| Claude Code 2.1.358 | `session.background_wake@1`, including mid-turn notifications, and `item.monitor@1` | Individual shell, sub-agent or monitor | Direct delivery or a native queue while running |
| Codex 0.180.0 | Completion updates the index without waking a turn | All background shell commands together | Unavailable |
| agy 1.6.7 | `session.background_wake@1` between turns and `item.schedule@1` | Individual shell or schedule | Unavailable |

Claude Code correlates launches, hook snapshots and child transcripts. A monitor counts stream deliveries separately from expiry. In `/tasks` the adapter reads key hints case-insensitively, maps the native id sequence to descending launch order, uses `x` to stop or opens the child with `f` when required, and checks its exact name and type before pasting. A stopped monitor can remain in its detail view with only the close hints. The adapter dismisses that view and waits for the empty parent prompt. The recording scripts wait for the picker’s close hint to disappear before submitting another command. A child can remain in the foreground. Escape can interrupt it, so the adapter leaves that view open and guards parent input.

Codex correlates a terminal's execution id with the cell that launched it. When `exec` or `wait` reports a [rejected launch](codex/README.md#decoding-decoderts), the failed cell stays in history and the decoder excludes only the command it can identify. If the cell source indicates a missing launch record, even a single matching command remains visible until its own result arrives.

`/stop` requires the native bulk-stop menu and acknowledgement. Correlate a failed command result that arrives just before the acknowledgement by execution id and `term_seq`. A matching late confirmation can correct an ended task to `cancelled` while preserving its exit code and end time. A request alone never closes a terminal. A separate app-server cannot address a live thread owned by the terminal's process. Child activity and results are read-only. A subsequent turn in the child rollout reopens the same id and clears the previous result.

agy identifies launches from tool steps and matches deliveries by sender. A command's exit code ends its task even when agy delivers only an output preview. Timers use the creation time and duration. Minute intervals use the next matching minute. Calendar expressions without a known time zone retain the expression and prompt without a guessed next delivery. `/tasks` lists commands and schedules together by descending native step number within one conversation. Recheck the running rows before `k`. Resuming a child in another process can disrupt live work, so the child remains read-only.

An individual stop uses the native id recorded at launch. Duplicate and clipped rows are safe to select when the full running list still corresponds to the same ordered ids. Direct messages require a unique top-level title. A direct message to an absent id fails with `unknown_subagent`. An indexed child with a missing or duplicate title or a nested location gives `invalid_target`.

For child permissions Claude Code and Codex use hook identity. The Claude Code recorder waits for the permission prompt to settle, selects the refusal by label and checks that the prompt closes. agy requires agreement between the approval banner and the blocked agent row. If the match is ambiguous the permission has no child attribution. Its recorder waits for the initial parent turn to finish before answering a child, then checks the denial or the result delivered to the parent.

The agy recorder waits for background results in the parent transcript and the following parent `Stop`. A child’s instructions can contain the expected answer before the child has replied. The recorder probes a completed child in isolation and passes the recording profile’s model and effort to the separate `--conversation --print` process. It derives temporary file link replacements from the configured and resolved lab directories. Animated links can draw the directory prefix and lab name in separate terminal updates.

## Adding an agent

1. **Take notes.** Write `adapters/<agent>/NOTES.md` while you explore the agent: where it keeps its sessions and how a session is identified; the record file format; which hooks it has, their payloads, where they are configured, what their replies mean, whether it runs HTTP hooks or only commands; what its terminal UI shows for dialogs, the input box and a busy agent, and which keys answer them; which terminal queries it sends; how it reports its version; the versions you looked at.

2. **Record the standard scenarios.** [`spec/conformance.md`](../spec/conformance.md#standard-scenarios) lists all 53 and what each one records; record every one the agent can do, one directory each under `fixtures/<agent>/<version>/<scenario>/`. The recorder in `tools/dev` (`bun run record <agent>`) does this for every agent with a recording profile: write `adapters/<agent>/test/record.ts`, whose default export takes the recorder's kit and returns the agent's `RecordProfile` (`tools/dev/src/record/profile.ts`: its isolated home and launch, the global configuration the sandbox hides, and the dialect the standard scenarios use wherever agents differ). The recorder itself stays as it is. Record with a product running the bridge: write the inputs `Bridge.onInput` reports to `bridge.jsonl` (`BridgeInputSchema.encode`), the writes to the agent that `Bridge.onOutput` reports to `expected.writes.jsonl` (`agentWrites` from `@agent-bridge/conformance`), export the session with `exportSession` (`raw.jsonl`, `term.cast`), and save screen snapshots under `screens/`. Nothing in them may depend on the machine they were recorded on (see [`fixtures/README.md`](../fixtures/README.md#machine-independence)).

3. **Copy the template**: `adapters/_template/` to `adapters/<agent>/`, rename the package to `@agent-bridge/adapter-<agent>`, set the agent id (lowercase letters, digits and `-`), and run `bun install`.

4. **Fill in the manifest.** `manifest.supported` is the half-open range `{ min, below }` you mean to handle; `manifest.tested` lists the versions whose recordings pass. A facet may carry its own `manifest` for its form. The terminal facet's `version` says where the version comes from: `launch` (the product runs the agent's version command and passes `agent_version`), `transcript` (a field of the session record, reported by the decoder as the `agent_version` fact), `screen`, or `none` (a program whose version does not matter). See [`spec/versioning.md`](../spec/versioning.md#agent-versions) for what happens to untested versions.

5. **Fill in the sources** (`sources` of the terminal facet):
   - `hooks`, a `HookSource`: the `required` hooks (event, purpose, whether the agent waits for the reply, timeout); `targets(env)`, where they can go (`launch`, or a `user` or `workspace` file, JSON or TOML, with `needs_trust` when the user must trust them inside the agent); `config(endpoint, { abp_session })`, the complete configuration; `install` and `uninstall`, which return an `InstallPlan` that touches entries owned by the supplied command predicate or carrying the `X-ABP-Agent` marker and changes nothing when run twice; `launchArgs` when the hooks can be passed at launch; `identify(payload)`, which reads the event, native id, record file, working directory, sub-agent role and an explicit session switch. Agents that only run command hooks get the byte-stable `forwardCommand({ agent, endpointFile, timeoutS, decides })`, which reads the endpoint from `ABP_HOOK_URL` and `ABP_HOOK_TOKEN` or the endpoint file, sends `ABP_SESSION_ID` as `X-ABP-Session`, and always exits 0. `reply`, `observeReply` and `holdBudgetMs` are for hooks whose answer matters; a hook is held for a remote answer only when `holdBudgetMs` returns a budget below the hook's timeout.
   - `transcript`, a `TranscriptSource`: `roots` (use `underHome`, and facts for configuration directories), and where needed `accepts` (default: `pathWithin` the roots), `watch` (directories with sub-agent files or new segments), `split` (default `splitLines`) and `ident` (default `recordDigest`).
   - `screen`, a `ScreenSource`: a rule set version and a parser that turns a `ScreenSnapshot` into a `ScreenState` (the dialog with option ids from `optionId`, their keys, kinds and `persists`; the input box; busy; a blocking startup screen; what the status line shows).
   - `osc: { answerProbe }`, when the agent reports status with OSC 7501.

   Also fill in `launch` (a `LaunchSpec`: program, arguments, environment with `ABP_SESSION_ID`, working directory; never anything that writes the user's global configuration) and `terminal` (the terminal queries the product's emulator must never answer); and, when the agent has them, `history`, `commands`, `trust` and `rewindPlan`.

6. **Write the decoder**: `decoder: (ctx) => Decoder` with a `version`, `decode(record)`, and `tick` when it has timers (the bridge and the tests run it the same way, with `DecoderRunner`). It must be deterministic: the same records give the same events with the same ids. Keep turns with `TurnTracker` (every item belongs to a turn; a turn is `completed` only with evidence, else `unknown`), match the bridge's inputs to the user messages the agent records with `InputLedger`, use `Deadline` for time-based rules (`wake_at`), and hold a `DecoderCore` for the output of each call, the items and interactions emitted and the session's activity. Output can also carry transient status, streamed text, a rewind, files to follow, facts and diagnostics. Bump the decoder version whenever its output changes. For Claude Code, also [regenerate the fork journal](../tools/README.md#fixture-and-client-case-generators) to update the embedded `decoder_version`.

7. **Build the step machines** (`input`, one optional factory per [`InputKind`](../packages/adapter/src/define.ts)) from the helpers in [`steps.ts`](../packages/adapter/src/steps.ts): `pasteAndSubmit`, `answerDialog`, `answerDialogByOption`, `answerViaHook`, `clearInput`, `interruptSafely`, `awaitDelivery`, `sendKeys`, `doOnce`, `sequence`, `refuse` and `strategy` (with `toPresses` for keys); `rpcRequest` and `sendMessage` for structured forms. Answer dialogs by option id or kind, never by position. Leave out a kind the agent cannot do: every capability that requires `input:<kind>` is then withheld.

8. **Declare capabilities with their requirements.** Each entry is `"<id>@<major>": { requires, params?, versions?, when? }`. `requires` is a list (all of them), `{ any: [[…], […]] }` (any one group), or one of those per form. Requirements are `terminal.read`, `terminal.write`, `screen`, `osc`, `transcript`, `agent.link`, `agent.launch`, `hook:<event>`, `hook_hold:<event>` and `input:<kind>`; `defineAgent` refuses unknown ones and hooks the facet does not list. Declare a capability only when the scenarios its card names are recorded and pass. Capabilities left out are listed in `Session.withheld` as `not_supported_by_agent`.

9. **Write the expected results** for every scenario: `expected.items.jsonl`, `expected.state.json` and `expected.writes.jsonl`, from your notes and the recording, not by copying what the decoder happens to produce.

10. **Run the checks**: `bun run typecheck`, `bun test` (the conformance tests discover the new adapter in `adapters/`, replay its fixtures and check its hook files), `bun run build`.

11. **In the product**, add the adapter to the `adapters: [...]` list. That is the only product-side change.

### Acceptance rule

Adding an agent changes only `adapters/<agent>/` and `fixtures/<agent>/`, plus new capability cards in `spec/capabilities/` if the agent brings a capability no card describes yet (and the lockfile update `bun install` makes). If an agent needs a change anywhere else (the bridge, the contract, another package), the contract is missing something: stop and raise it separately, with the agent's notes as evidence.

Echo can exercise a native queue by declaring recall scope in the queue card. Its test terminal shows one `queued: ` line per input and uses Tab to enqueue.

Claude Code queues on Enter. Its send-now chord is read from the queue footer. Up recalls the whole batch.

Codex uses Tab for a follow-up and Enter to steer. The edit key restores the most recent follow-up.

agy selects Enter or Alt+M from its queue preference. A single recorded message can deliver a batch of follow-ups.

Use the fixture generator with explicit scenarios to refresh the keystrokes expected from a changed input strategy.

Decoder upgrades preserve the open inputs in the new epoch so a live terminal can deliver them under their original IDs. Terminal queue observations carry a local origin through delivery. A matching ledger ID alone does not imply that a client typed the message.
