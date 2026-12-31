# Upgrading an agent to a new version

How to take an adapter from a tested agent version to a new one that is installed: record the new version, compare the recording with the fixture baseline, and either add the version to `tested` or change the adapter. Run every command from the ABP package root.

The same steps work for `claude-code`, `codex` and `agy`. Only `adapters/<agent>/`, `fixtures/<agent>/` and `adapters/<agent>/verified.jsonl` change.

## When to upgrade

```sh
<agent> --version                 # the version installed on this machine
bun run record --doctor <agent>   # what this machine can record
```

The adapter's tested versions are `TESTED_VERSIONS` in `adapters/<agent>/src/index.ts`. Run this process when the installed version is inside the adapter's `manifest.supported` range but not in that list.

Stop and ask the project owner first when the first number changes (`2.x` → `3.x`, `0.x` → `1.x`): the support range, the adapter's promises and often the record format change. A version outside `supported` is also a person's decision, not a recording's.

## Prerequisites

- Bun 1.4 and the package's dependencies installed (`bun install` once in the workspace).
- **Linux:** bubblewrap (`bwrap`) on `PATH`. Recordings run inside it with a private `/tmp`. Ubuntu 24.04 stops it with `setting up uid map: Permission denied` until an AppArmor profile for `/usr/bin/bwrap` allows `userns`.
- **macOS:** `/usr/bin/sandbox-exec` (part of macOS). The sandbox hides `$TMPDIR`, `/private/tmp`, `/private/var/folders` and the keychain from the agent. An agent signed in through the login keychain (agy) gets a read-only copy of its keychain item in the lab, made by its recording profile; the recorder never writes the keychain, and the copy is deleted afterwards.
- The agent installed and signed in. Credential files are copied into the lab (and deleted afterwards) by the agent's recording profile. Variables an agent needs that the shell does not export go into the local agent environment file `.abp-dev/agent-env.json` at the repository root (see `tools/dev/README.md`); pass `--env-file <path>` when it is elsewhere. Never commit that file.
- When the agent's model service needs a proxy, export `HTTPS_PROXY`/`HTTP_PROXY` (and the lowercase forms) in the shell that runs `bun run record`; the recorder passes them through.
- `bun run record --doctor <agent>` prints PASS for every check: the sandbox tool, the agent and its version, where the sign-in and the model setting come from, and each sandbox guarantee tested by a probe. Fix a FAIL before recording; a recording made without them is not trustworthy.

## 1. Prepare

- The **baseline** is `fixtures/<agent>/<version>/` — one set per agent (see [Keeping recordings](#keeping-recordings)). Read its `prompt-and-answer/meta.json`; its `model` is the model to record with.
- The model is set in the agent's recording profile, `adapters/<agent>/test/record.ts`:
  - Codex and agy: change `model()` and its `label` there.
  - Claude Code: the model comes from the environment file's model variables (the gateway decides what is served); change them and keep the profile's `label` in step.
  If the baseline's model is no longer offered, use the next model in the same tier (the cheap, fast one the recordings use) and put the reason in the profile's `label`, as the agy 1.5.21 recording did (`gemini-4-neon-low (the next model up: gemini-3.8-flash-low was no longer offered)`). For a `clean` upgrade, where no fixture is committed, write the same reason in `verified.jsonl`'s `notes`. `bun run record --doctor` says where the model setting comes from.
- Read `adapters/<agent>/test/record.ts` and the adapter's `NOTES.md` if it exists. They say how the agent is launched, what the sandbox hides, and how the scenarios talk to it.

## 2. Smoke first

```sh
bun run record <agent> prompt-and-answer --out /tmp/abp-upgrade/<agent>
```

If it does not produce `✓ prompt-and-answer`, stop. Read:

- `/tmp/abp-lab/step3/runs/<agent>/prompt-and-answer/recorder.log` — what the recorder did and what the bridge saw;
- `problems.txt` — the recorder's own checks (the replay must reproduce the recording, nothing of the machine may be left, no global instruction line may reach it);
- `error.txt` — the failure, with the screen the agent showed.

Fix the recording (profile, launch, sign-in, sandbox) before going on. The upgrade check never runs a real agent; this smoke is the only place a broken recording is explained.

## 3. Record the full set

```sh
bun run record <agent> --out /tmp/abp-upgrade/<agent> --keep-going
```

- **Never record straight into `fixtures/`.** Keep the new recording in the temporary directory until the comparison and the review below are done; only a recording that becomes the new baseline is copied into `fixtures/<agent>/<version>/` (or committed there directly, in the same commit as everything else).
- The recorder writes `record.json` (platform, date, model, every scenario's outcome, the skips) and `help.txt` (the agent's `--help` output) at the version level; both are scrubbed and leak-checked like the scenarios. Do not edit them by hand, and do not edit any other file in the recording.
- To retry named scenarios, use the same version, platform, recording model and `--out` directory. The recorder updates their outcomes in `record.json` and keeps the other results. Running the full set starts a fresh manifest.
- Scenarios the profile skips (`bun run record <agent> --list`) are not recorded again; their reason stays in the profile.
- A recording of a version inside `supported` runs with `allow_untested_writes`, so the write path is recorded before the version is listed as tested. The `untested-version` scenario keeps the default and records the read-only policy.

## 4. Compare

```sh
bun run upgrade-check <agent> --recorded /tmp/abp-upgrade/<agent>
```

Exit code **0** means `clean`, **1** `needs_review`, **2** `blocked`. The command writes `upgrade-report.json` (machine-readable) and `upgrade-report.md` (for people) outside the recording (by default an `upgrade-reports/<agent>-<version>/` directory next to it; `--out` overrides it), and prints the verdict and both paths. Read the Markdown.

### What the script decides without judgment

- The version is inside `manifest.supported`; whether it is already in `TESTED_VERSIONS`; whether the major version changed (blocks).
- Decoder excerpts (only `meta.json`, `raw.jsonl` and `expected.items.jsonl`) must replay. They do not require a matching recorder scenario. When replacing the baseline, capture the corresponding cases on the new version and review their expectations before deleting the previous set.
- Which baseline scenarios were recorded, which failed (the failure from `record.json`), and which the profile skips. `prompt-and-answer` must be there (blocks). A version not yet tested must have been recorded writable (blocks otherwise).
- Every recorded scenario replays to exactly what it stored (`bridge.jsonl` → `raw.jsonl`, `expected.writes.jsonl`, `term.cast`).
- The current decoder's diagnostics on the new `raw.jsonl` (`decode_failed`, `screen_rule_miss`, …).
- The normalized shape of the final state: turns and their statuses; items by kind, native tool name, tool kind and status, and content kinds; interactions by kind, state and options (ids, kinds, `requires_text`); pending inputs; every field path; the session's capabilities and withheld reasons; presence and activity.
- The keys and text written to the agent's terminal.
- The native record types and fields (top level and `payload.*`), hook events and payload fields that appeared or disappeared, with `raw.jsonl` line numbers.
- What the screen parser makes of every recorded screen snapshot: whether it is recognized at all; a dialog's kind, rule, option ids and kinds, question count; input readiness, busy, blocker.
- For a complete recording, the capability cases compare the proposed tested release with `adapters/<agent>/test/cases.json`. The runner adds just that release to an in-memory copy of the terminal manifest. All other versions retain their normal policy, including the read-only and strict-mode negative cases. Replay and the supported-range checks still use the installed adapter.
- The `--help` options, when both recordings have `help.txt`. A baseline without one leaves this check unavailable; the new recording's `help.txt` gives the next baseline its copy.

The comparison omits ids, timestamps, durations, token counts, model free text and scrubbed paths. It also omits the version's support status and the `version_unknown` and `untested_version` reasons. It still compares the withheld capabilities and all other reasons, including `unsupported_version`.

### What only the agent can judge

- Where the recording stopped and why: changed screen text, a new startup dialog, different keys.
- Whether a shape difference is a behavior change or this run's model choice. **Re-record that one scenario once**, compare again, and write the result in the report. At most once — a difference that comes back is the agent's behavior.
- Whether changed interaction option text needs the screen rules or step machines updated.
- Whether a new native record type or field should be decoded, or is noise to leave alone (say so in the commit).
- Whether a capability must be declared for a version range (`versions`), whether the decoder's `version` must be bumped (it must whenever its output changes), and whether `supported.min` must rise.
- The expected results of the new fixtures, once the version becomes the baseline: `bun tools/fixtures/expected.ts <agent> [scenario…]` writes `expected.items.jsonl` and `expected.state.json`; read them against the screens and notes, fix the decoder where they disagree, and commit them.

When you bump the Claude Code decoder version, also run `bun tools/fixtures/expected.ts claude-code --raw fork` before replaying the fixtures. The `fork_history` records in `fork/raw.jsonl` embed the parent items' `decoder_version`.

### What to do with each kind of difference

| check | what it means | what to do |
| --- | --- | --- |
| `recording_failed`, `recording_missing` | a scenario did not record or is absent | read the recorder log for that scenario; fix the profile or script, record it again; if the agent can no longer show that situation, say so for a person |
| `replay` | the recording does not replay to itself | the fixture is inconsistent; record the scenario again (the product's boundary is wrong, not the agent) |
| `decode_diagnostic` | the decoder could not make sense of a record | read the record and the diagnostic; add a rule or a version range to the decoder |
| `state_shape` | turns, items, interactions, inputs, capabilities or field paths differ | decide behavior change vs model choice (re-record once); update the decoder or adapter if it is the agent |
| `agent_keys` | different keys or text were typed into the agent | update the step machine or screen rules; check that the terminal still shows the expected dialog |
| `native_record_type`, `native_record_field` | the agent writes something new (or stopped writing something) | decide whether it carries behavior; decode it, or note why it is ignored |
| `hook_event`, `hook_field` | a hook event or payload field appeared or disappeared | update the hook source/identify rules; record the scenario again |
| `screen_shape`, `screen_unrecognized` | the screen rules see a different dialog or no longer recognize one | update the screen rules (match by option text/kind, never by position); record the scenario again |
| `case_failed`, `case_skipped` | a capability case passes no longer | the capability changed; fix the adapter or, if the contract is missing something, stop and raise it separately |
| `help_option_added`, `help_option_removed` | the agent's CLI changed | check the adapter's launch arguments and step machines; add/remove what the adapter relies on |
| `model_changed` | the recording used another model than the baseline | record again with the baseline's model, or write down why another model was used |

## 5. Follow the verdict

### `clean`

1. Do not commit the recording.
2. Add the version to `TESTED_VERSIONS` in `adapters/<agent>/src/index.ts`.
3. Append one line to `adapters/<agent>/verified.jsonl` (never rewrite the file):

   ```json
   {"version":"2.1.336","date":"2026-12-11","platform":"linux-x64","model":"deepseek-v4.1-flash-1m","scenarios_passed":52,"scenarios_skipped":1,"verdict":"clean"}
   ```

   Take `platform` and `model` from the recording's `record.json`; `scenarios_passed` counts the scenario directories in the recording, `scenarios_skipped` the profile's skips for this agent. `notes` is optional; put a model substitution's reason there when no fixture is committed to carry it.
4. Commit as below.

### `needs_review`

1. Work through every difference in the report. Use its scenario, file, line and snapshot name. Where the cause may be the model's choice, re-record that scenario once and compare again (above).
2. For changes in the agent, update the decoder, screen rules, step machines, launch arguments, `versions` ranges and decoder `version` as needed. Update the expected results for any affected fixtures you keep. If you bump the Claude Code decoder version, [regenerate the fork journal](../fixtures/README.md#regenerating-decoder-fixtures) before replaying the baseline.
3. Prove the old baseline still works with the changed adapter *before* replacing it: `bun test` replays every fixture and runs every capability case. Fix what fails, or decide the old behavior cannot be kept and raise `supported.min` past it (say so in the commit, which then also deletes the old recording set).
4. Record the affected scenarios again. If the version is to become the new baseline, record the full set again into `fixtures/<agent>/<version>/`; once step 3 passes, delete the old version's directory in the same commit.

   When replacing the Claude Code baseline, also capture these decoder excerpts. Recheck the paste thresholds and id format on the new release. At 100×30, 2.1.336 wrapped four-line and 801-character ASCII pastes with matching four-digit lowercase hexadecimal ids. On 2.1.348 even the 20-line and 4,001-character samples stayed plain, 2.1.353 kept the four-line, two five-line around an image, 21-line and 4,021-character samples plain, and so did 2.1.358 on Linux, along with single lines of 800 and 801 characters.

   - `pasted-input` — a multiline bracketed paste reported by both `UserPromptSubmit` and the transcript. Compare the message and fallback with the typed text and check that the raw records keep any delimiters the agent supplied.
   - `pasted-image` — two pasted blocks around a staged image. Check the ids, whitespace, image marker and attachment reference.
   - `prompt-and-steer` — a prompt and a steer written before either user line, with the steer queued for the next turn. Check both input ids and delivery routes.

5. The final comparison must be `clean` before the version is added, unless the remaining differences are judged behavior changes and the new recording becomes the baseline. In that case commit the recording, the decoder/screen changes and the verification line together.
6. Add the version and the verification line as under `clean`, with `verdict` set to the final comparison's verdict (and a `notes` line when it was not `clean`).

### `blocked`

Nothing was compared, or the recording cannot be used. Do not add the version. The report names the blocking check; usually one of:

- the smoke scenario is missing or the recording is read-only → fix the recording (sections 2–3);
- the version is outside `supported` or the major version changed → a person decides; ask before changing the manifest;
- the baseline does not replay → the repository's fixtures are broken; fix that first (`bun test`).

Write for the person who asked for the upgrade: the blocking check, the recorder log path, what the agent showed, and what you tried. Leave the repository in a state that passes the checks in [AGENTS.md](../AGENTS.md).

## Keeping recordings

- **One recording set per agent.** It is the newest set that needed recordings: the set recorded when an adapter or decoder changed and the fixtures must show the new behavior, or the set recorded when a comparison found a shape difference judged to be the agent's new behavior. `fixtures/<agent>/` holds one version directory.
- **A clean upgrade commits no fixtures.** The version list and the verification line are the evidence; the recording stays in `/tmp`. Each set is about 10 MB, and every upgrade would otherwise grow the repository by that much.
- **Replacing the baseline:** add `fixtures/<agent>/<version>/`, delete the previous version's directory in the same commit. `bun tools/fixtures/expected.ts <agent> [--raw] [scenario…]` and every test use the newest version directory. With no scenario names the command processes every scenario. Add `--raw` to regenerate the selected bridge journals from their recorded inputs.
- `adapters/<agent>/verified.jsonl` is the running proof: one line per version checked with the recorded scenarios, appended, never rewritten.

## Commit

One commit per agent, following [AGENTS.md](../AGENTS.md#commits). The message says:

- the versions (from → to) and the comparison verdict;
- what changed: fixtures replaced (or none), decoder/screen rules/step machines, `versions`, `supported.min`, `TESTED_VERSIONS`, the verification line.

Then run the checks in [AGENTS.md](../AGENTS.md#tests-are-offline-and-deterministic) "Before committing" — `bun run format`, `bun run lint`, `bun run check:packages`, `bun run typecheck`, `bun test`, `bun run build`, `bun run schema --check`, `bun run codegen --check`, `bun run smoke:node` and `bun run test:node-sqlite`, plus the Swift checks when `swift/`, `schema/`, `spec/client-cases/` or `tools/codegen/` changed. `bun test` replays every fixture and runs the capability cases. `git status` must show only the intended files.

## Running on Linux and macOS

| | Linux | macOS |
| --- | --- | --- |
| sandbox | bubblewrap (`bwrap` on `PATH`) | `/usr/bin/sandbox-exec` (part of macOS) |
| hidden from the agent | global configuration directories emptied, `/tmp` private, `~/.local` read-only | global configuration directories denied, `$TMPDIR`/`/private/tmp`/`/private/var/folders` denied except the lab, keychain item services denied (TLS still works), `HOME`/`TMPDIR` in the lab |
| sign-in | credential files copied into the lab; variables from the local agent environment file | same; an agent signed in through the login keychain (agy) gets a read-only copy of its keychain item in the lab, made by the recorder (no keychain entry is written) |
| check the machine | `bun run record --doctor <agent>` | same |

Recordings made on either platform are valid fixtures; the recording's `record.json` and the verification line say which platform made them. On macOS, if the model service needs a proxy, export it before recording (the wrapper scripts some agents ship with are not used: the recorder launches the real executable).
