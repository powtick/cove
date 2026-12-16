# `bun run dev`

Runs an agent in your terminal with the ABP bridge behind it. The agent behaves exactly as if you had started it yourself; meanwhile the dev tool acts as the product around the bridge: it owns the PTY, receives hooks, tails session records, answers OSC 7501 probes, keeps a headless copy of the screen, stores everything in a run directory, and lets ABP clients connect over WebSocket.

It is a private workspace package and is never published. Unlike the packages, it does I/O.

**Which agents call a model.** `bun run dev claude`, `bun run dev codex` and `bun run dev agy` start the real agents, with your accounts: they call their model services and can change files in the working directory, like running them by hand. `bun run dev echo` starts a fake agent (`src/echo-agent.ts`) that calls nothing.

The same package records fixtures of the real agents with nobody at the terminal: see [Recording fixtures](#recording-fixtures-bun-run-record).

## Running

```sh
bun run dev <agent> [options] [-- <agent arguments>]

bun run dev echo
bun run dev claude --cwd /path/to/repo
bun run dev codex --cwd /path/to/repo -- --no-alt-screen
```

| Agent | Adapter | Hooks |
| --- | --- | --- |
| `echo` | `@agent-bridge/adapter-echo` | Passed at launch (`--hooks`). Fake agent: Enter submits; `sleep <seconds>` keeps a turn running; `tool <name>` and `ask <tool>` run a fake tool, the second after a permission prompt; Escape interrupts; Ctrl-D exits. Its home, with its records, is under the run directory. |
| `claude-code` (alias `claude`) | `@agent-bridge/adapter-claude-code` | Command handlers in the isolated home’s Claude settings, with `ABP_SESSION_ID` from the launch. |
| `codex` | `@agent-bridge/adapter-codex` | Installed into `$CODEX_HOME/hooks.json`, and only when `CODEX_HOME` is a directory of its own (see [Codex hooks](#codex-hooks)). Otherwise none: the terminal is bridged without hooks or a session record. |
| `agy` | `@agent-bridge/adapter-agy` | Installed into `$HOME/.gemini/config/hooks.json` (ABP's own hook set, merged with the entries there), and only when `HOME` for agy, set in the local agent environment file, is a directory other than yours. Otherwise none. |

| Option | Default | |
| --- | --- | --- |
| `--cwd <dir>` | the directory you ran the command in | Working directory of the agent. |
| `--port <n>` | `47501` | Port of the client WebSocket; `0` picks a free one. |
| `--host <address>` | `127.0.0.1` | Address to listen on. Anything other than a loopback address requires a token (see [Security](#security)). |
| `--env-file <path>` | `.abp-dev/agent-env.json` | Local agent environment file. |
| `--runs <dir>` | `.abp-dev/runs` | Where run directories go. |

Arguments after `--` go to the agent unchanged, after the ones the adapter adds. The dev tool adds no permission flags of its own: to run without permission prompts, pass the agent's flag yourself (for example `-- --dangerously-skip-permissions` for Claude Code, `-- --dangerously-bypass-approvals-and-sandbox` for Codex).

When it starts, the dev tool runs the agent with `--version` and passes the version to the bridge, prints the agent and version, the ABP session id, the client address and the run directory, then hands the terminal to the agent (raw mode: Ctrl-C and every other key go to the agent). When the agent exits, every session of the run is closed and the dev tool exits with the agent's exit code.

## The agent's executable and environment

The executable is the adapter's program (`claude`, `codex`, `agy`) found on `PATH`, unless an override variable names another one: `ABP_DEV_CLAUDE_BIN` (or `ABP_DEV_CLAUDE_CODE_BIN`), `ABP_DEV_CODEX_BIN`, `ABP_DEV_AGY_BIN`, `ABP_DEV_ECHO_BIN`. Shell aliases are not used: the dev tool runs the executable itself.

The agent inherits the dev tool's environment, plus `ABP_SESSION_ID`, `ABP_HOOK_URL` and `ABP_HOOK_TOKEN` (forwarding hook commands read them). Variables it needs that your shell does not export (for example ones a shell alias sets: a model service address and its key) go in the **local agent environment file**, one object per agent, keyed by agent name or alias:

```json
{
  "claude-code": { "ANTHROPIC_BASE_URL": "https://example.com", "ANTHROPIC_AUTH_TOKEN": "…" },
  "codex": { "CODEX_HOME": "/path/to/codex-home" }
}
```

- It lives in `.abp-dev/`, which git ignores. Keep it `chmod 600`; the dev tool warns when others can read it.
- Its values are given to the agent and are not written to the run directory, the store, logs or the terminal; the banner only says how many variables were loaded. `CODEX_HOME` is the exception: it also says where Codex's hooks and record files are.
- A different `HOME` changes where the bridge looks for session records too: the bridge's home is the agent's `HOME`.

## Codex hooks

Codex runs only command hooks from `$CODEX_HOME/hooks.json`, and only after you trusted them once inside Codex. The dev tool never edits `~/.codex`: it installs hooks only when `CODEX_HOME` (from your environment or the local agent environment file) names another directory. Then it applies the adapter's install plan to `$CODEX_HOME/hooks.json` (your own entries there are kept) and writes the hook endpoint (URL and token) to `$CODEX_HOME/abp-hook-endpoint`, readable only by you. The forwarding commands are the same on every run, so Codex asks to trust them only once. The session's facts carry `codex_home` for the adapter's record file rules, so the hooks that name Codex's record file under that directory are accepted and the record file is read (see [Limitations](#limitations)).

## What the dev tool does as the product

| Piece | How |
| --- | --- |
| PTY | `Bun.spawn` with a terminal, sized like yours and resized with it. Your keys go to the agent unchanged; its output goes to your terminal and to the bridge. |
| Hooks | An HTTP endpoint on `127.0.0.1` (random port, random hook token). Delivered through the adapter's launch arguments when the adapter has a launch target (Claude Code, echo), or installed for Codex as above. Every request goes to `bridge.onHookHttp` unchanged. |
| Agent version | `<agent> --version`, passed as `agent_version`; it decides whether the version is tested. |
| Session records | The bridge asks for reads (`read_file`, `stat_file`, `list_dir`); the dev tool reads the bytes, watches the file's directory and reports changes, and the bridge also polls every second. The dev tool refuses the bridge's requests to write agent files. |
| OSC 7501 | The bridge answers probes when the adapter asks it to (`sources.osc.answerProbe`) by writing to the PTY. The probe is then kept from your terminal, so the agent gets one answer, not two. |
| Screen | A headless terminal emulator (a dependency of this package only) follows the output and feeds screen snapshots to `bridge.onScreen`. It only watches: its own answers to terminal queries are dropped, since your terminal already answers them. |
| Clock, ids and tick | `Date.now`; UUIDv7 session ids; `bridge.tick()` every 250 ms. |
| Size | Your terminal's size is reported with `onTerminalViewResized`: the local window decides the size. When a client with control resizes, the PTY follows until you type again. |
| Local input | Every key you type is reported to the bridge (`onLocalInput`): for a moment remote terminal input is dropped and step machines wait, so remote and local typing never interleave. |
| Backpressure | A client WebSocket whose send buffer is full makes the send wait for its drain; the bridge then skips terminal output for that client and redraws its screen once it catches up. |

Sessions the hooks report that the dev tool did not open (another process using the same hooks) are bridged read-only, as external sessions.

## Run directory

One per run, `.abp-dev/runs/<YYYYMMDD-HHMMSS>-<agent>/`:

```text
meta.json              agent, version, session id, program and arguments (hook token redacted), working directory, how hooks were delivered, start time
notices.jsonl          bridge notices: sessions opened and closed, diagnostics, errors
store.sqlite           the store: raw records, events per epoch, terminal log, cursors, the projection and the summary table
echo-home/             the fake echo agent's home (echo only)
```

The store is the dev tool's own, on SQLite: [`src/store/`](src/store/) (ABP leaves the store to the product; this one is a reference for a product writing its own). `src/store/open.ts` opens it on `bun:sqlite`, with write-ahead logging: every append is in the file before it is acknowledged, and a store opened on the file later (another run, a script, any SQLite client) reads back what the run wrote. Its tables are `abp_…`; `exportSession` of `@agent-bridge/bridge` turns a session into `raw.jsonl` and `term.cast`.

## Connecting a client

Clients connect to `ws://127.0.0.1:47501/abp` and exchange ABP frames as binary WebSocket messages, exactly as with a product. Subscribe to the session id the banner printed (also in `meta.json`), or find it with `sessions/list`:

```ts
import { ClientEngine } from "@agent-bridge/client";

const engine = new ClientEngine();
engine.tick(Date.now());
const ws = new WebSocket("ws://127.0.0.1:47501/abp");
ws.binaryType = "arraybuffer";
const handle = (outputs) => { for (const o of outputs) if (o.type === "send") ws.send(o.bytes); };
ws.onmessage = (e) => handle(engine.onBytes(new Uint8Array(e.data)));
ws.onopen = () => {
  handle(engine.initialize({ name: "me" }));
  handle(engine.command({ method: "session/subscribe", params: { session: "<session id>", terminal: true } }));
};
```

## Several bridges as one: `bun run dev aggregate`

```sh
bun run dev echo                          # in one terminal: ws://127.0.0.1:47501/abp
bun run dev claude --port 47502           # in another:     ws://127.0.0.1:47502/abp
bun run dev aggregate ws://127.0.0.1:47501/abp ws://127.0.0.1:47502/abp [--mirror .abp-dev/mirror.sqlite]
```

Runs an aggregator ([`@agent-bridge/aggregator`](../../packages/aggregator/)) in front of the bridges at these addresses (with `?token=` when a bridge wants one), on a client WebSocket of its own (`ws://127.0.0.1:47601/abp` by default; `--port`, `--host` and the token rules as above). Clients connect to it exactly as to one bridge: `sessions/list` shows every bridge's sessions, session methods reach the right bridge, terminals attach on the client's own channels, and `hosts/list` shows each bridge's state.

- Each dev run is a host of its own (`host.id` is `dev-<session id>`). The aggregator asks each address who it is (`initialize`) before it starts; a bridge that does not say, or cannot be reached yet, is named by its address and connected to as soon as it answers.
- A bridge that goes away (its run ended) shows its sessions as unknown; the aggregator connects again on its own, waiting up to 30 s between attempts.
- `--mirror <file>` keeps a copy of every bridge's sessions in that SQLite file: while a bridge is away, its sessions stay listed and can be subscribed to and paged from the copy; after a restart of the aggregator they are listed from the file at once.
- The aggregator itself prints the bridges coming and going and its errors; it stops on Ctrl-C.

## Security

- The client WebSocket listens on `127.0.0.1` by default. There, a request must name a loopback host (which defeats DNS rebinding), and a browser may connect only from a page on a loopback origin.
- With `--host` set to any other address (`0.0.0.0` to reach it from another machine), the dev tool generates a random token and prints the address with `?token=`; requests without the right token are refused. Anyone with the address can type into the agent, so treat it like a password, and prefer an SSH tunnel to a loopback port where you can.
- The hook endpoint listens on `127.0.0.1` and checks the token received from the forwarding command.
- The dev tool connects to nothing but loopback; the agents connect to their own services as usual.
- File hooks and endpoint files are installed in isolated agent homes.

## Limitations

- **Record file paths.** The bridge checks the record file a hook names with the facts of the session the hook belongs to, so Codex with a `CODEX_HOME` of its own (passed as the `codex_home` fact) has its record file read. A hook from a session the bridge does not know is checked against the adapter's default directories (`$HOME/.claude/projects`, `$HOME/.codex/sessions`); one naming a record file elsewhere is refused with HTTP 403 and not recorded (`transcript_path_rejected` in `notices.jsonl`). The dev tool does not pass `claude_config_dir`: for Claude Code, set `HOME` so that `CLAUDE_CONFIG_DIR` is `$HOME/.claude`.
- The [tested versions](../../adapters/README.md) support terminal writes. Other supported versions start read-only by default.

## Recording fixtures: `bun run record`

```sh
bun run record <agent> [scenario…] [--lab <dir>] [--out <dir>] [--keep-going]
bun run record claude prompt-and-answer tool-call
bun run record agy attach-file attach-image  # a staged file by path and a native image
bun run record codex apply-patch          # multi-file edit and a separate binary-file attempt
bun run record codex --keep-going        # every scenario in the profile
bun run record agy --list                # what each agent records or skips, and why
bun run record --doctor [agent]          # what this machine can record, and whether the sandbox holds
```

`src/record/` records the [standard scenarios](../../spec/conformance.md#standard-scenarios) of the real agents into `fixtures/<agent>/<version>/<scenario>/`, as a product would record them, with nobody at the terminal. The recorder knows no agent: every adapter directory with a `test/record.ts` is an agent it can record (Claude Code, Codex and agy so far). That file's default export takes the recorder's kit and returns the agent's profile (`src/record/profile.ts`): how to set up its isolated home and launch it, which global configuration the sandbox hides, the record lines that carry its own prompts, and its dialect, which is how the scenarios talk to it wherever agents differ (the keys that allow, deny, steer and queue, plan mode, the rewind view, the trust dialog, how a dialog's choices show and how a multi-select or an amended approval is submitted, how to leave, the environment switches a scenario's launch needs (to-do tools, prompt suggestions), which scenarios it skips and why). Adding an agent touches only `adapters/<agent>/` and `fixtures/<agent>/`. Recording a new version of an existing agent, and comparing it with the baseline, is [`adapters/UPGRADING.md`](../../adapters/UPGRADING.md).

Every scenario starts with the recording profile’s model. Codex uses `gpt-6-luna` at low effort for both ordinary and plan turns, including the sub-agent scenario. Its profile checks the plan status line before prompting.

The `set-model` and `set-effort` scenarios send their prompt on the recording profile's model and effort. They capture the screen after switching and check the isolated configuration without requesting another reply at the new setting.

A profile can supply `question.atTerminal` when the client cannot answer. Codex records the asynchronous prompt and the nested tool’s numbered dialog in the same Plan session. Its model check uses the adapter’s screen parser so it can read Plan mode below a wrapped title.

The terminal rewind scenario waits for the rewind view to close before capturing the result. A transcript can stop changing while the agent reopens the thread.

The Codex `apply-patch` scenario checks the actual files in the scratch workspace before continuing to the binary attempt. A `FileChange` record alone can describe a failed write. Use a lab that supports workspace writes under isolation. On macOS a nested sandbox can block the inner patch helper. A profile can request `macosLabOnly` to deny reads of the real home and restrict regular file writes to the resolved lab in a temporary directory. The recorder passes this policy directly to `sandbox-exec` and signals `labOnly` to the profile only for that launch. The executable must be accessible outside the real home.

Exact workspace and home replacements run before profile patterns. The recorder then replaces any remaining `/home/` fragments from wrapped lab paths.

Profiles can add named scenarios or supply their own version of a standard one in `scenarios`. The same list drives `--list`, a named recording and a full run. The background scenarios use `mkfifo` in the disposable workspace. The recorder waits for a tool, hook or picker to show that work is active before releasing each reader. In `background-multiple`, the snapshot after the first foreground turn shows two live commands. The transcript then records both results. A profile may also exercise cancellation from the native picker, with the selected row checked before a key is sent.

| Piece | How |
| --- | --- |
| Lab | Each agent gets a home of its own under the lab (default `/tmp/abp-lab/step3/<agent>/home`) holding copies of its credentials (deleted when the run ends) and a minimal configuration; each scenario gets a new, empty git repository (`ws/<scenario>/repo`) by a neutral author. Claude Code uses the model from the local agent environment file, omitting a fixed `CLAUDE_CODE_EFFORT_LEVEL` so the session-only effort choice can take effect. |
| Sandbox | Each agent runs in a sandbox with the same guarantees on Linux (bubblewrap) and macOS (`sandbox-exec`): the global configuration every profile names (`~/.claude`, `~/.codex`, `~/.gemini`, …), `~/.config`, `~/.gitconfig` and the files with credentials the recorder reads (and `*.env` next to the lab) are empty or unreachable, `~/.local` and those paths cannot be written, and the host's `/tmp` (on macOS `/private/tmp`, `$TMPDIR` and `/private/var/folders`) holds only the lab, so no global instructions, memories, hooks, plugins or skills reach a recording and an agent that searches the file system finds none of the host's other work. On macOS `HOME` and `TMPDIR` point into the lab and the keychain item services are denied; an agent signed in through the keychain (agy) gets a read-only copy of that item in the lab, made by the recorder, and the sandbox cannot change the real keychain. Each agent process runs in a process group of its own and is ended as one; a child that starts a process group of its own is not covered. |
| Terminal | A PTY per agent, and a headless emulator that keeps the screen and answers the agent's terminal queries (DA1, DA2, cursor position, DECRQM, XTVERSION, colors) like a terminal would, except those the adapter's `TerminalQuirks` say never to answer; the bridge answers the OSC 7501 probe. Keys are sent the legacy way (the emulator does not support the Kitty keyboard protocol). Animations are off where the agent has a setting for it (Claude Code's `prefersReducedMotion`, Codex's `tui.animations`), except in `prompt-and-answer` and `tool-call`, which keep the default look; the fixture's `notes` say so. |
| Bridge | A `BridgeEngine` built with the same options a bridge replay uses (`replayEngineOptions` of `@agent-bridge/conformance`, plus the scenario's settings, written to `meta.json` as `config`), a `MemoryStore`, hooks on a loopback endpoint with the token `fixture-token`, file reads, and a tick every second. Every scenario records with `allow_untested_writes`, so a version inside the adapter's supported range can be recorded before it is in the tested list; `untested-version` keeps the default and records the read-only policy. Terminal output goes to the bridge in windows of 200 ms, at once when it holds a terminal query or OSC 7501, and before anything else the product hands the bridge (typed keys, hooks, client bytes), so the order stays as it came. A screen snapshot is fed once the screen has been still for 300 ms, or every 5 s while it keeps changing, and only when it differs from the last one. The product watches the files the bridge follows and reports changes (notices closer than 100 ms become one), so the bridge does not poll them (`transcript_poll_ms: 0`). |
| Scrubbing | A fixture must not depend on the machine it was recorded on, so the bridge sees only scrubbed data: hook bodies, the bytes of record files (served as scrubbed views of complete lines, so offsets and sizes are those of the scrubbed bytes), terminal output (held back where a match may continue in the next chunk) and screens. Lab paths become `/path/to/user` and `/path/to/repo`, the user name, host name, kernel release, the host's time zone name (some agents name it whatever `TZ` says), macOS per-user cache paths in tool errors (including paths split across terminal chunks), gateway address and account details become placeholders, email addresses become `user@example.com`, OSC 7501 messages are decoded and scrubbed. Writes to the agent get the paths back. Record lines that carry the agent's own prompts and tool definitions keep their shape without the text (`<omitted: …>`). |
| Scripts | `src/record/scenarios.ts`: one script per scenario, acting as the local user (keys, pastes) or as an ABP client, and waiting for conditions (screen text, OSC 7501 reports, hooks, quiet files), never for a fixed time; where agents differ it asks the profile's dialect. What a client does goes through the bridge (`r.client`, `r.clientAsk`) wherever the session offers the capability, so the adapter's step machines type it; for an agent without them it is done at the terminal, and the fixture's `notes` say so. A client's uploads (`r.uploads`) are staged into the workspace's `.uploads/` when the bridge asks (`stage_attachment`). A scenario may have the product report another agent version (`reportVersion`: `untested-version`). The recorder's log shows what the bridge typed (`bridge writes …`). |
| Checks | Before a fixture is written: the bridge replay of its `bridge.jsonl` must give exactly its `raw.jsonl`, `term.cast` and `expected.writes.jsonl`; nothing of the machine may be left in it (`src/record/leftovers.ts`: home directory paths, local network addresses, email addresses, token shapes), base64 included; no line of the user's global instruction files may appear in what the agent recorded in the lab or in the fixture, nor the host's time zone name. |

A fixture gets `meta.json` (with `config`, `restarts`, `model`, `permissions` and `notes`), `bridge.jsonl`, `raw.jsonl`, `term.cast`, `expected.writes.jsonl`, `inputs.json` (what the local user typed: action, keys or text, the scrubbed bytes, and when) and `screens/` (scrubbed snapshots with styles at the points the script marks). The version directory also gets `record.json` (the platform, date, model, every scenario's outcome and the skips) and `help.txt` (the agent's `--help` output), which `bun run upgrade-check` reads to tell a failed scenario from a missing one and to compare the CLI options. A full run replaces the manifest. A run with scenario names updates just the outcomes it reached, keeps the other results in order and records the latest date and the profile’s skip reasons. Use a separate output directory when changing platform or model. Both version files go through the same scrubbing and leak checks as the scenarios, because a recording that becomes the baseline is committed. The recorder's own log, unscrubbed screens and the staged fixture of every run stay in the lab (`runs/<agent>/<scenario>/`). Scenarios an agent cannot record are skipped with the reason (`--list`).

## Checking the machine: `bun run record --doctor`

`bun run record --doctor [agent]` (every agent when none is named) prints PASS or FAIL for each check:

- the platform's sandbox tool (`bwrap` on Linux, `/usr/bin/sandbox-exec` on macOS);
- the agent's program, and the version `agent --version` reports inside the sandbox (with its support status);
- where its sign-in can come from: the credential files its profile copies into the lab (for agy on macOS, its login keychain item), or the variables the local agent environment file gives it (names only, never values);
- where its model setting comes from: the profile's label and launch arguments, and whether the environment file is used;
- the sandbox's guarantees, through a plain shell probe (not the agent) run inside the same sandbox: the hidden configuration is unreadable and unwritable, the host's temporary directories are invisible and only the lab's `TMPDIR` is writable, the credential copies are readable in the lab and deleted afterwards, a child the probe starts ends with its parent, and on macOS the login keychain is not readable from inside the sandbox.

The probe runs only in this command, never in CI. On macOS the doctor reads agy's keychain item into the lab once (read-only, like the credential files; the copy is deleted with them) and says whether the sandbox can still reach the real keychain.

## Tests

`bun test tools/dev` runs, without a network and without fixed ports or sleeps:

- `echo.test.ts`: the fake echo agent in a real PTY with the bridge wired as above, and a real `ClientEngine` over the WebSocket: a prompt answered, an interruption, the terminal plane, the store, and no local environment values in the run directory;
- `aggregate.test.ts`: two runs of the fake echo agent behind `bun run dev aggregate` (with a mirror file), and a `ClientEngine` connected to the aggregator only: both sessions listed, a prompt to either answered, a terminal attached on the client's own channel;
- `store.test.ts`: the conformance store suite on the run's database file, and a store opened on the file later;
- `sqlite.test.ts`: what is particular to the SQLite store: its schema and migrations, a database file opened again (by another connection, after a process was killed while it appended), a full database, damaged rows, and the bridge restarting on a database file;
- `sqlite-cases.test.ts`: every capability case of echo with the bridge on the SQLite store, and the aggregator's cases with its mirrors there;
- `access.test.ts`: loopback and token rules of the WebSocket, and the OSC 7501 probe filter;
- `env-file.test.ts`: the local agent environment file;
- `record-profiles.test.ts`: every agent's recording profile is found and names only standard scenarios and hook events its sessions have;
- `record.test.ts`: the recorder's scrubbing (streams split anywhere, record file views, OSC 7501 messages), the emulator's answers to terminal queries, and a recording of the fake echo agent in a real PTY that replays to exactly what it stored;
- `leftovers.test.ts`: the recorder's last check that nothing of the machine is left in a fixture, base64 included.

`bun run test:node-sqlite` (after `bun run build`) runs `test/node-sqlite.mjs` on Node: the SQLite store from its sources on `node:sqlite`, with the store suite, the capability cases of echo, the restart cases on a database file and the aggregator's cases.
