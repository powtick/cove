# Communication and operations between agents

Sessions in a domain are peers. Agents can operate every session in the domain. The user decides how agents collaborate, summarize results and answer cards.

UI presentation rules: see [design/components.md](../../design/components.md#6-messages) and [design/flows.md](../../design/flows.md#10-between-agents-creating-mail-operating-sessions).

## Command-line interface

The `cove` command-line tool is forwarded by the local node to the hub for execution, and can operate across devices within the domain. It outputs JSON when piped and tables on an interactive terminal; `--on <device>` selects the device in the domain that runs the session (the value is a device name, and that device must carry the node role).

Sending letters, answering cards, renaming, interrupting and closing go through `cli_call` into the same gateway as the app; the method whitelist is in [API §3.1](api.md#31-abp-native-methods-gateway-authenticates-then-hands-to-the-aggregator).

```sh
cove create "task" [--event plugin:id]... [--agent claude|codex|agy] [--on device] [--cwd dir] [--worktree name] [--new-worktree [--branch existing | --new-branch new] [--base ref]] [--name name] [--title title] [--mode mode] [--service provider] [--model model] [--effort level] [--report on|off] [--wait]
cove ls [--all] [--by <session>|me]
cove get [session]
cove rename <session> <title> [--request-id <id>]
cove read <session> [--turns N] [--screen]
cove send (<session>|--topic name-or-id) "…" [--event plugin:id]... [--file path]... [--now] [--report on|off] [--wait]
cove send --cancel <letter>
cove wait <session>... [--any] [--timeout seconds]
cove agent send <session> <agent-id> "message" [--request-id <id>]
cove bg stop <session> (<task-id>|--all) [--request-id <id>]
cove bg output <session> <task-id> [--limit N] [--after cursor]
cove bg events <session> <monitor-id> [--limit N] [--after cursor]
cove interrupt <session>
cove close <session>...
cove resume <session> [prompt] [--location main|new_branch] [--service provider|none] [--model model] [--effort level] [--mode mode]
cove worktree ls [--device <id>] [--limit N] [--after cursor]
cove worktree create [--name name] [--branch existing | --new-branch new] [--base ref] [--cwd dir] [--on device] [--request-id <id>]
cove worktree rm <name-or-id> [--cwd dir] [--on device] [--force]
cove repo move <workspace> [--before <workspace>]
cove repo remove <workspace>
cove repo branches [--query text] [--cwd dir] [--on device] [--limit N] [--after cursor]
cove answer <session> <request> [<option>...] [--text "…"] [--reason "…"] [--persist]
cove keys <session> <key>...
cove events [session]...
cove --skill
```

- **Session attribution** is given by `ABP_SESSION_ID`. Commands routed through the node and hooks use `cli.sock` (0600). [Local hub administration](overview.md#one-set-of-operations-many-entry-points) runs under the same system account through a separate socket. The node checks the session number against running local terminals, and the hub then checks the device the session belongs to. If the session number is unknown, has ended, or belongs to another device, the node returns `invalid_credentials`. In that case, check the current terminal's session number and the device the session is on.
- Takeover does not change the process environment. Ordinary commands inherit the Cove ordinary shell session number and run as that shell session; in an external terminal without a session number they run as the device itself. Only hooks are routed by the terminal's foreground process to the [adopted agent session](sessions.md#how-hooks-attach-and-agents-started-by-hand). The session ID provides attribution, audit identity and context defaults. Agents in sessions and the device owner have identical CLI permissions. See [Identity and entry points](overview.md#one-set-of-operations-many-entry-points).
- **Use `cove send`, not `hc send`**: to message a Cove session and read replies, always use `cove send`, `cove read`, etc., which record an audit and stamp the source through the hub; the terminal manager's own `hc send` types straight into the terminal and bypasses these. This is stated in `cove --skill`.
- **`--agent` names**: ABP agent ids are `claude-code`, `codex`, `agy`, `shell`; display names are reported by the ABP capability `bridge.lifecycle@1` with the agent list. The command line and UI use display names and aliases, mapped in a data table (exported with `ops/`); code does not branch on names, and adding an agent only adds one row:

  | ABP agent id | Display name (reported by ABP) | CLI alias |
  |---|---|---|
  | `claude-code` | Claude Code | `claude`, `claude-code` |
  | `codex` | Codex | `codex` |
  | `agy` | agy | `agy` |
  | `shell` | Shell | `shell` |
- **Session addressing**: accepts a session id (such as `s7`) or a name given by `--name` (unique among active sessions in the domain, 1–32 of `a-z 0-9 - _`). A malformed value returns `invalid_params`; a duplicate name returns `name_taken`. Archiving releases the name. On resume, if the original name is free it is kept; if taken, the session continues under its original id, the old session's name is removed, and the response's `dropped_name` returns the original name. Lookup goes by id first, then active sessions; when only archived matches exist, a single match can be operated by name, multiple matches return `conflict`, and an id can be used to specify one. `get` without a session refers to itself; `ls --all` includes archived sessions.

## Core subcommand semantics
`cove send --topic` addresses the current lead. Both `send` and `create` accept repeated `--event plugin:id`. The CLI uses `plugin/forward` with the authenticated caller, queues a busy target and leaves the owner’s Inbox unchanged. Read the full record with `cove plugin events mail --event id`.
### Changing a session title (`rename`)

People and agents can use `cove rename` on any session in the domain, including archived sessions. The CLI joins words with spaces and trims the ends. A blank title returns `invalid_params`. Use `--` before a title that looks like an option.

The command sends only the new display title, session ID and idempotency key to `session/set_meta`. The [user title](sessions.md#session-titles) takes precedence over agent titles. The address set by `--name` and the agent's native session name stay unchanged. The hub audits the actor, session and request ID.

### Creation and peer relationships (`create`)

- By default it creates on the local device, in the command line's current directory, using the calling session's agent; outside a session, `--agent` is required, and a missing one returns `invalid_params`. For session and task creation, branch lookup and worktree commands, selecting a topic home by directory requires an explicit `--cwd` (use `--cwd .` to stay there). The hub picks the nearest root among the directories and worktrees registered for the target device, and the relative path within that root becomes `subdir`. When the directory is not in a registered project, the node registers the Git main checkout or the current ordinary directory. Without `--service`, create uses the agent's own login on the target device. Cove never inherits the calling session's service. If `cove device get` shows login `required` or `expired`, use `cove provider ls --agent <id>` and pass `--service`, or sign in through the App. `--terminal` selects the terminal form, and `--request-id` specifies an idempotent request number. The original task text is delivered as the first letter.
- `--name` gives the session an address. `--title` sets a [user title](sessions.md#session-titles) at creation, even when an agent runs the command. It must be nonempty after trimming. Quote a multiword title. Without `--title`, the hub takes the initial automatic title for a peer from the task body before adding the envelope.
- **Which worktree to open in** depends on the current directory or `--cwd`. `--worktree` selects an existing checkout in that project by ID or name and opens the session at its root. A missing worktree returns `not_found`. If several share the name, both `create --worktree` and `worktree rm` return `conflict` with a `message` asking for the worktree ID. An ordinary directory has no branches or worktrees, so `--worktree`, `--new-worktree`, `worktree create` and `repo branches` return `not_a_repo` with the reason. Cove does not run `git init` there.
- **Create a worktree and open a session in one step**: add `--new-worktree` to create a new worktree in the project and open the session in it; this is the same `session/create` (worktree creation rules are in `worktree create` below). Here `--worktree` names the new worktree, and `--branch`, `--new-branch`, `--base` choose its branch; without `--new-worktree` these three return `invalid_params`. If the worktree is created but the session does not start: if the worktree was not touched, delete it (along with the branch created this time), return the session's own error, leave nothing behind, and just resend; if it was touched, keep it, return `worktree_created_session_failed` with this worktree, and retrying with the same request number will reuse it rather than create another.
- Record `created_by` and the optional `name` in `ext._cove` (not in ABP's `Session.parent`, which is reserved for native subagents). What a session of a [topic](topics.md) creates is in that topic too, and `cove topic ls` and `cove topic get [topic]` show it. Use `cove topic repo add <path> [--on device] [--note text] [--topic topic]` to import and list a project, or `cove topic repo rm <name, path or workspace id> [--topic topic]` to drop the entry. A session defaults to its own topic. Import takes effect independently of saving the list. `cove ls --by me` queries sessions created by the current session, and outside a session returns `invalid_params`. `--by <session>` uses the given session as the creator, and the hub filters before pagination.
- For create and resume, `--service` matches a provider ID first, then matches a still-registered full name by the target agent (resume uses the archived session's agent), case-sensitively. Names are unique within an agent.
- When the command line omits `--mode`, the gateway does not fill in `config.mode`. New sessions use, via the hub's `sessionCreate`, all permission modes the adapter marks as allowed; resume keeps the session's setting. When creating or resuming with an explicit `--mode bypass`, the gateway resolves the alias by target agent. Claude Code uses `bypassPermissions`, Codex uses `full-access`, and agy uses `bypass`. Other `--mode` values are passed to the adapter as is. `--model` accepts a raw model name in the group, and `--effort` selects its thinking level. With a third-party provider, omitting the level uses the model's registered default. Resume defaults to the session's saved choice. `--service none` switches back to the subscription. On create and resume, the first input shares one request number with the outer operation. Auto-generated numbers can also be resent with `--request-id`.
- An agent creating a session without a first input receives `report: false`. Its reporting preference still applies to subsequent letters. By default it returns the new session id immediately; `--wait` waits for the first turn to end and prints the reply (the same wait as `cove wait`, returning a stage status after 100 seconds by default). A created session follows the same push rules as ordinary sessions. An agent creating a session defaults to `--report on`. Sending to a session it created uses the creation preference. Other sends default to off. A send override applies to one input. Terminal callers have no return address. JSON includes `report`.

In a registered project directory, running the following commands in sequence from a managed session:

```sh
peer="review-$$"
cove create "Read the README in the current directory and summarize what the project is for." --name "$peer"
cove send "$peer" "Please write the summary as one sentence." --wait
cove read "$peer"
```

### Projects, worktrees and branches (`worktree ls`, `worktree create`, `repo branches`)

- **`worktree ls`**: lists the projects registered on each device and all their worktrees, one worktree per line: project, worktree name (directory name), branch, path; `--device` restricts to a single device.
- `cove repo move <workspace> [--before <workspace>]` moves a project before the given item on the same device. Without `--before` it moves to the end. Project ids can be read from `worktree ls`.
- `cove repo remove <workspace>` removes the given project from its device's project list, keeping the disk directory, all checkouts and archived sessions. If the main directory or any checkout has unarchived sessions, it returns `repo_has_sessions` and those sessions must be closed first. If the device is offline it returns `host_unreachable`. A re-import appends to the end.
- **`worktree create`**: creates a worktree in the project of the current directory (or `--cwd`); `--on` specifies the device.
  - The name comes from `--name` (1–64 of `a-z 0-9 - _`, starting with a letter or digit); if omitted, the hub picks two English words by request number (such as `stormy-owl`), and retrying with the same request number yields the same name. The directory is "the device's worktree root directory/project directory name/name", and an existing one returns `file_exists`.
  - `--branch existing-branch` checks out an existing branch: a local branch is checked out directly, and if it is already checked out by another worktree, returns `branch_checked_out` with that worktree; a remote branch is written as `<remote>/<branch>`, creating a local branch of the same name tracking it, and if that local branch already exists returns `branch_exists`; if neither exists returns `not_found`.
  - Without `--branch` it creates a new branch: the name is `--new-branch`, or the worktree's name if omitted, and an existing one returns `branch_exists`; it is based on `--base`, or on the branch of the current directory if omitted (when the current directory is not on a branch, on the repository's current branch).
  - An ordinary directory returns `not_a_repo`.
- **`worktree rm`** removes a linked checkout and keeps the branch. An exact ID works from any directory. The hub resolves names in the repository containing the current directory or `--cwd` on the selected device (`--on`).
  - An unknown device, an ID on a different device than `--on`, an unregistered directory during name lookup or a missing worktree returns `not_found`. Looking up a name in a registered plain directory returns `not_a_repo`. For `conflict`, run `cove worktree ls --json`, match the checkout path and copy its `items[].worktrees[].id`.
  - An offline node or lost connection returns `host_unreachable`. The node refuses to remove the main checkout (`is_main_worktree`) or one with live sessions (`worktree_has_sessions`). For `uncommitted_changes`, save the changes first or pass `--force` to discard them. If Git cannot remove the checkout, `git_failed` carries its message.
- **`repo branches`**: lists the branches of the project of the current directory (or `--cwd`): local branches first, then remote branches, each sorted by name; a remote branch is written as `<remote>/<branch>`, and when a local branch of the same name exists only the local one is listed; a branch checked out by some worktree carries that worktree's id. `--query` filters by name, `--on` specifies the device, and paging uses `--limit` and `--after`. Not being in a registered project returns `not_found`; an ordinary directory returns `not_a_repo`.

Example: dispatch an agent in a new worktree (the same passage appears in `cove --skill` and `cove --help`). In a registered Git project, list branches, create a branch and worktree with a free name, open a session in it, and wait for this turn to end:

```sh
cove repo branches --limit 5
cove worktree create --name fix-login --new-branch fix-login
cove create "Fix the redirect after login" --worktree fix-login --name login
cove wait login
```

You can also create the worktree and open the session in one step:

```sh
cove create "Fix the redirect after login" --new-worktree --worktree login-review --new-branch login-review --name review-login
```

### Letter delivery, queueing and cancellation (`send`)

- Under the hood it uses `session/prompt`, with `ext` marked as a letter (`_cove.from`); the first task delivered to an agent and later letters are both wrapped in `<cove from="s1" name="…">…</cove>`. Only attribute values are escaped; the recipient sees the body verbatim, including any `</cove>` and `&lt;` in it. The matched `user_message` item carries `Item.ext._cove.from` and `body.input_id`. Clients can import `letterText` from `@cove/backend/ops` to strip the outermost envelope by source and display the body directly. Any two sessions in the same domain can message each other; cross-domain is not allowed. For each turn the hub combines letters from the same delegator and reports separately to every delegator. Each receives a letter for each distinct wait for input and another on completion, interruption or error. The letter identifies the session, quotes up to 2,000 characters of its last answer and counts unfinished delegations and background tasks. A background wake inherits the immediately preceding turn’s return paths. An intervening user turn without delegations ends that chain. Use `cove read` for more. Each letter starts another agent turn and consumes usage. A continuation inherits all earlier return paths, dropping one hop on delivery. A busy or offline recipient waits, a replaced main redirects to its successor and a closed recipient stays closed. User turns and automation reporting keep their own rules.
- Busy recipients queue on the agent. Cards, startup, typing, a draft or earlier held work can temporarily keep the letter at the bridge. The receipt carries a letter ID and a state. A queued receipt reports `queue_reason` when visible, including `native` for agent ownership. `--now` sends a single prompt with `when_busy: "steer"`. Idle agents take an ordinary prompt. A blocked steer stays queued with `now_refused`. `--wait` follows the letter ID through its delivered item to the receiving turn, even if the letter joins a running turn or the agent has since begun another one. It prints that turn's replies, a cancellation or return, or progress at the wait deadline. While the letter is pending, the wait also ends with `waiting` when the recipient needs a card answered, `exited` when its process stops, or `archived` when the session is archived. The receipt retains the letter’s actual state.
- **Offline, archived and draft handling**:
  - Target node offline: it does not send and fails immediately (`host_unreachable`); the hub does not queue for it or redeliver, and the letter is sent again after the device returns (see [boundary.md](boundary.md#where-the-gateway-sits-what-it-does)).
  - Target archived: it fails directly (`archived`), does not auto-resume, and requires `cove resume` first. A former main session of a [topic](topics.md#2-another-main-session) answers `session_replaced` with the one that took over, open or archived.
  - The user is typing in the terminal: ABP pauses remote input; if the composer holds an unsent draft it refuses (`input_draft`), and the letter stays queued until the draft is cleared.
- **Attachments and cancellation**: `--file` (repeatable) resolves paths from the caller's current directory; the caller's node reads the files after path policy checks, uploads them to the hub, and sends content references with the letter. The letter is only sent if all files upload successfully; the target node downloads and stages them by reference. File names and image types are kept with the letter. It reuses the attachment upload and node staging channel (see [sessions.md](sessions.md#attachment-transfer)); `--cancel <letter>` uses `input/cancel` to withdraw a queued letter, and fails with `input_not_editable` if native recall would also withdraw another letter or the target is no longer editable.

### Reading, waiting and control (`read` / `wait` / `interrupt` / `close` / `resume`)

- **`read`**: on a terminal, in a pipe and with `--json`, it reads the most recent turn with a text reply and takes the last reply, preferring `phase: final` when present. `--turns N` returns the input and all text replies of the last N turns, and `--turns 1` reads the complete latest turn. Both read from the hub's hosted storage (readable even when the node is offline); `--screen` asks the session's node for the terminal-visible screen (returns `host_unreachable` if the node is offline, `no_terminal` if there is no terminal).
- **`wait`**: waits for the target session's current turn to end (completed, pending, errored and exited all count) and prints the state and the text produced by that turn. If the turn only has tool calls, it prints only the state and JSON omits `reply`. `create --wait` uses the first turn. With multiple sessions it waits for all by default; `--any` waits for the first. It returns a stage status every **100 seconds** by default, avoiding truncation by the 2-minute default command timeout of common CLI tools. Agent waits renew a 12-second lease every four seconds, including while a report is pending delivery to an offline recipient. Waiting on any one of several letters from the same sender holds the combined report. Acknowledging a printed question suppresses only that waiting report. A printed final answer suppresses the final report. An interrupted or expired wait leaves delivery pending.
- When a card is cancelled, reading `resolution.cancel_reason` distinguishes `interrupted`, `session_closed`, `host_removed` and `turn_ended`. `resolution.by.route` still indicates the answer channel.
- `cove get`'s `session.state.subagents` and `session.state.background` give the ids of subagents and background items. Use `agent send` to send raw text to a subagent, with a result of `queued` or `delivered`. As with `cove send`, a whole piece of text such as `"-- note"` can be passed directly; when an option name alone is to be the body, prefix it with `--`. Use `bg stop` to stop one item, and `--all` stops only background commands. For both write operations, `--request-id` maps to ABP's `idempotency_key`. Both reads return a JSON page with output lines or events in newest-to-oldest order and a `next` to continue, see [Background in a session](sessions.md#background-in-a-session).
- **`interrupt` / `close` / `resume`**: send exactly the same `session/interrupt`, `session/close`, `_cove/session/resume` requests as the app, and can operate any session in the domain (not only one's own). `cove --skill` does not add the restriction "only operate sessions you created".
- An interrupt lists any inputs the agent returned. Both `cove interrupt B` and `cove close B` have the hub write `{ kind: "agent", session: A, via: "cli" }` into `ext._cove.by` of the request. B's turn keeps this source in `interrupt.ext`, and the session and archive summary keep it in `close.ext`. Other devices can read it back from snapshots and history. `status: "unknown"` together with `interrupt` means an interrupt was requested and the outcome is unconfirmed.
- After `cove close` succeeds, the process may still be exiting. Wait until the session has `archived_at` in `cove ls --all` before resuming, whether keeping or changing the service. Resuming early returns `already_live`; after archiving, start the resume with a new request number (the CLI generates one automatically by default). Resending with the same request number and parameters returns the previous result.
- **Repeated close**: when an authorized caller closes a session that is still in the hub list but the node no longer recognizes, the hub adds the archive and returns success. Closing an already archived session also succeeds, and network or permission errors do not trigger the extra archiving.

### Answering, keys and the event stream (`answer` / `keys` / `events`)

- **`answer`**: answers question cards and permission cards via `interaction/respond`, equivalent to clicking in the app, first answer wins. `cove get` and `cove wait` print the pending request's number (including `occurrence`; the old number is void after a card refresh), type, question/command and option ids; for questions, pass option ids in question order (multiple-choice may give several ids, and free text uses `--text` per question). The `request` printed by `get` and `wait` can be passed straight to `answer`, with id and occurrence URL-encoded respectively. Permission/plan cards use a single option id, a denial of either can carry `--reason`, and persisting the grant requires an explicit `--persist`. The product layer does not intercept `person_only` or permission modes; `ext` records `{session, via: "cli"}` as the receipt source.
- **`keys`**: sends keys through ABP's terminal plane (such as `enter`, `esc`, `up`, `ctrl+c` or text), for unrecognized interactive prompts (such as a trust-directory question). Each call attaches to and releases the terminal independently, supports `--request-id`, and resending with the same number and parameters writes only once. The CLI returns after the target terminal responds, and returns `conflict` with the reason (such as `local_input`) when rejected. The receipt only indicates the terminal's acceptance result.
- **`events`**: continuously streams state, letters, card and lifecycle changes of the domain or specified sessions (same source as the app subscription), one JSON object per line, with the first line `ready` carrying the starting cursor. `session_changed` / `session_removed` come from session list changes, and `session_event.envelope` is the raw ABP timeline event. On hub restart or cursor expiry it outputs `reset`, and scripts can use `get` to catch up on the current state.

## Basic guarantees

- **Retries do not duplicate**: every write operation has a unique request number generated by `cove`, and network failures are retried with the same number; the hub maps it as is to ABP's `idempotency_key` / `input_id`, avoiding duplicate session creation or letter delivery. A connection that drops before sending returns `host_unreachable`; a numbered write that was sent but whose reply was lost returns `result_unknown` with the original number. Confirm with `cove get <session>` first; Cove operations can also be looked up in the ledger with `cove request get <request-number>`. For a lost create, check the ledger for the session ID once its live summary reaches the hub.
- **Machine-readable errors**: a failure exits with a nonzero code. For known errors the terminal shows a `hint:` line. With `--json` or piped output, `hint` appears alongside `error`. The `agent_unavailable` error includes `agent`, `device` and `reasons`. For `not_installed`, install the agent in the App.
- **Operation audit records** identify who performed a write, when it happened, the target session and the action. `cove audit --json` shows the full `actor` field, including the calling session, device, App client or scheduled task. `cove audit --session` filters by target session. A successful creation's audit row targets the new session ID. The creator's timeline can get the creation rows' target sessions with `session/list {by: creator-id, include_archived: true}`. Because ABP's `close / interrupt / resume` carry no `ext`, the UI reads this audit table directly to show the operation source.

## Explicitly out of scope and deferred

- **Not doing**: on the CLI, `attach`, `exec`, standalone `file`, templates, labels; creation count limits; parent/child relationships (`--child`, parent reminders, cascading close); round-trip/wake-up count limits and limits on creating new sessions.
- **Deferred (product capabilities iterating slowly)**: in-app `@` references to sessions; rendering `cove` command tool lines as natural language in origin sessions, with jump support.

The native start hook names the `cove` skill. All text Cove adds for agents, through hooks or in the files it generates, is English whatever the user's language. Main sessions also receive the topic name, home device and location and the other projects with notes. Sessions working elsewhere are pointed to the home's AGENTS.md. The hub checks the authenticated device and current main session, including launches in flight. [Claude Code](https://code.claude.com/docs/en/hooks) and [Codex](https://developers.openai.com/codex/hooks) use `SessionStart` and `UserPromptSubmit` additional context. [Antigravity](https://antigravity.google/docs/hooks) uses `injectSteps` on `SessionStart` and the first `PreInvocation` of a turn. The node sends changed context on the next prompt and refreshes it on a fresh start or clear. Claude Code refreshes it at compaction. Codex invalidates cached context on `PostCompact` and refreshes it on the next `UserPromptSubmit`. Antigravity has no separate compaction event. A missing hook or offline node leaves the submitted input unchanged. The `cove` skill installed for the three agents, `cove --skill` and `cove --help` are all generated from the command table, the operation schemas and the fixed error-handling table. Each entry explains when to use the command, its parameters, output and troubleshooting. Commands with side effects also describe their impact. The operation table marks App-only operations as App.
