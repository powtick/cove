# Fixtures

Recorded scenarios that the conformance tests replay offline. The scenarios every agent is recorded in, and which capability depends on which, are listed in [`spec/conformance.md`](../spec/conformance.md#standard-scenarios).

## Layout

`@agent-bridge/conformance` reads a scenario directory with `loadFixture` (file names in `LAYOUT`, [`fixture.ts`](../packages/conformance/src/fixture.ts)):

```text
fixtures/<agent>/<version>/
  help.txt                the agent's --help output at recording time (written by the recorder)
  record.json             what the recording ran: platform, date, model, every scenario's outcome and the skips
  <scenario>/
    meta.json             required: agent, agent_version, source; optional cols, rows, description, home, hook_token, config, restarts
    raw.jsonl             required: raw records, one per line, seq strictly increasing
    bridge.jsonl          bridge inputs as the product recorded them (Bridge.onInput), one per line
    term.cast             the terminal plane, asciicast v2
    screens/              screen snapshots, *.json, read in name order
    inputs.json           input script for step machine tests
    expected.items.jsonl  items the decoder must produce, one per line
    expected.state.json   the timeline after replaying bridge.jsonl
    expected.writes.jsonl what replaying bridge.jsonl writes to the agent, one output per line
```

`help.txt` and `record.json` are what the recorder learned about the version as a whole; the upgrade check reads them, and they go through the same scrubbing and leak checks as the scenarios (a failed scenario's reason is scrubbed, and neither file may hold anything of the machine). A recording of a version that is inside the adapter's supported range but not yet in its tested list runs with `allow_untested_writes` (`meta.json` `config`), so the write path is recorded before the version is listed; the `untested-version` scenario keeps the default and records the read-only policy. The upgrade check writes its reports outside the version directory, so a recording copied into `fixtures/` holds only what the recorder wrote.

- `<agent>` is the adapter's agent id (`claude-code`, `codex`, `agy`), `<version>` the agent version the scenario was recorded with, `<scenario>` a name from the scenario list. `meta.json` must name the same agent and version as the directories.
- `home` and `hook_token` in `meta.json` are what the recording used; replays default to `/path/to/user` and `fixture-token`. `config` holds the bridge settings the recording used beyond a replay's defaults (`lifecycle`, `import`, `transcript_poll_ms`, …); a replay uses the same. `restarts` lists positions in `bridge.jsonl` (0-based) before which the product restarted: the replay goes on there with a new engine on the same store. `cols` and `rows` are the size of the terminal the scenario was recorded in; the real agents' scripts open their sessions at that size. Other fields are for people: the recorded fixtures add `model`, `permissions` and `notes` (what the script did at the terminal that a client will do later, and what it saw).
- For a fixture-driven script, scenarios with `bridge.jsonl` must declare the same `cols` and `rows` for that agent version. Decoder excerpts without `bridge.jsonl` can omit the dimensions or give the actual size of their source terminal.
- `inputs.json` of a recorded fixture is `{"actions": [...]}`: what the local user typed, in order, each with `at_ms` (since the recording started), `session`, `action` (`keys`, `paste`, `type`), the `keys` or `text`, and the scrubbed `bytes` (base64).
- `raw.jsonl` and `term.cast` are the export format any store produces (`exportSession`). Bytes in `bridge.jsonl` and `expected.writes.jsonl` (hook bodies, terminal output, file reads, terminal writes) are base64, as in the `BridgeInput` and `BridgeOutput` schemas.
- `screens/` and `inputs.json` are loaded and checked, but no test uses them yet.

Example `meta.json`:

```json
{
  "agent": "claude-code",
  "agent_version": "2.1.0",
  "source": "terminal",
  "description": "Input added while the agent works."
}
```

## Recording

The real agents' scenarios are recorded with `bun run record <agent> [scenario…]` (see [tools/dev/README.md](../tools/dev/README.md#recording-fixtures-bun-run-record)), which does what follows and checks each fixture before writing it. A product running the bridge records a scenario by writing what goes in and what goes to the agent:

```ts
bridge.onInput((input) => inputs.write(`${JSON.stringify(BridgeInputSchema.encode(input))}\n`)); // bridge.jsonl
bridge.onOutput((output) => outputs.push(output)); // later: agentWrites(outputs) → expected.writes.jsonl
```

and exports what it stored with `exportSession(store, session)` (`raw.jsonl`, `term.cast`). The bridge must be built with the options a replay uses (`replayEngineOptions` from `@agent-bridge/conformance`, with the same `config`), or the replay does not reproduce the recording.

### Regenerating decoder fixtures

Use `bun tools/fixtures/expected.ts <agent> [scenario…]` to generate `expected.items.jsonl` and `expected.state.json`. After a decoder change, omit the scenario names to regenerate all expectations. Review `git diff` against the recorded screens and notes and fix the decoder where they disagree.

When the Claude Code decoder version changes, also run `bun tools/fixtures/expected.ts claude-code --raw fork` to [regenerate the journal](../tools/README.md#fixture-and-client-case-generators). The `fork_history` records in `fork/raw.jsonl` embed the parent items' `decoder_version`.

A recording holds what changed, not every frame (DECISIONS D50): terminal output reaches the bridge in short windows, screens when they settle, and the agents run with their animations off where they have a setting for it, except in `prompt-and-answer` and `tool-call`; `meta.json`'s `notes` say when they were off. Recordings are made at 100×30.

## Keeping recordings

Each agent keeps one recording set in `fixtures/<agent>/`: the newest one that needed recordings. A clean upgrade (the comparison finds no difference) commits no fixtures — the version goes into the adapter's `tested` list and a line into `adapters/<agent>/verified.jsonl`. A new set is committed when an adapter or decoder changed and the recordings must show the new behavior, or when the comparison found a shape difference judged to be the agent's new behavior; the previous version's directory is deleted in the same commit. The upgrade process is in [`adapters/UPGRADING.md`](../adapters/UPGRADING.md).

## Machine independence

A fixture must not depend on the machine it was recorded on. User names, home directories, working directories, repository names, host names and tokens are replaced with placeholders (`/path/to/user`, `/path/to/repo`, `example.com`, `fixture-token`), inside base64 too.

Replacing them in a recording afterwards would change the lengths of record files and break the offsets the bridge read them at; the recorder replaces them at the product boundary instead, so the bridge only ever saw the replaced bytes, and checks before writing a fixture that none is left.

## Running

`bun test` runs every scenario here with the adapter whose id matches the directory (adapters are discovered in `adapters/`):

- **decoder golden test** (`runDecoderGolden`): `raw.jsonl` through the decoder gives exactly `expected.items.jsonl`, with the same ids when decoded twice;
- **bridge replay** (`runBridgeReplay`): `bridge.jsonl` through a fresh `BridgeEngine` stores exactly `raw.jsonl`, ends with `expected.state.json`, writes to the agent exactly `expected.writes.jsonl`, and logs a terminal plane that exports to `term.cast`.

A comparison whose expected file is missing is left out (without `bridge.jsonl` or `expected.items.jsonl`, that test is skipped); a scenario that does not load fails. A scenario whose agent has no adapter fails the repository test.

The scenarios under `echo/` are synthetic: echo is a fake agent, and [`tools/fixtures/echo.ts`](../tools/fixtures/echo.ts) writes them by driving a bridge with scripted inputs (`bun tools/fixtures/echo.ts`). The scenarios under `claude-code/`, `codex/` and `agy/` are recordings of the real agents. Claude Code's have `expected.items.jsonl` and `expected.state.json`; until their decoders exist, Codex's and agy's have neither, and only the bridge replay runs on them.

Each real agent also has a capability script driven by these recordings (`adapters/<agent>/test/script.ts`): it plays recorded hooks, record lines, OSC 7501 reports and screens into the conformance `World`, so the capability cases run on real data. Which cases pass, fail or are skipped, and why, is kept in `adapters/<agent>/test/cases.json` (`bun tools/fixtures/agent-cases.ts` writes it).
