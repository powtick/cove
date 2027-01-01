# Scheduled tasks

Scheduled tasks are the built-in hub module `automations`, not an extension: they can be switched off in the hub configuration, and while off `task/*` returns `module_disabled` and clients do not show the page (see [extensions.md](extensions.md#1-built-in-hub-modules)).

- When due, the hub opens a new session per the task's settings, goes on in the one an earlier run opened, or sends a message to a session that is there.
- It goes through the same operation set the app and the command line use.

The interface calls them "Automations" (「自动化」) and is specified in [design/modules.md](../../design/modules.md#2-automations).

## 1. Model

A **task** is stored in the hub's Postgres, table `tasks`, with these fields:

- **Name**.
- **Triggers**: exactly one schedule (time rule and IANA time zone) or one event filter (`plugin` installation id, nonempty `types`, optional `sources` matched by id).
- **Time rule**, six kinds: daily; weekdays; weekly (choose days); every N minutes or N hours; once (date plus time); cron (5 fields). Several times a day are written as cron.
- **What to do**, two kinds:
  - **Open a new session**: device, agent (or terminal), directory (or "new worktree each time"), permission mode, service (subscription if not chosen, see [models.md](models.md)), model, first message, attachments. The model stores the real model id plus service id, not levels such as "default / fast / deep". The session's title is the task's name. A new worktree starts from the repository's current branch and gets an automatic name.
  - **Send to an existing session**: session, message, attachments. A topic adds `topic` to `send`. Saving and changing the main session both refresh `session` for older clients. Dispatch resolves the lead again. Losing a topic target or replacing an event filter with a schedule requires `explicit_change` on update.
  - Attachments are uploaded files. The hub keeps each one's own file name with the task, whatever name the client sent.
- **`max_running`**: how many of its runs may go on at once, 1 to 10. With 1, the default, a run waits for the previous one. A task that sends to a session always has 1.
- **`when_full`**: what becomes of a due time while that many go on: `queue`, the default, or `skip`.
- **`close_session`**: whether the hub closes the session a run opened once the run succeeded. Off by default. Only for a task that opens sessions with an agent: a terminal ends with its command.
- **`same_session`**: whether all runs work in one session (§3). `session_id` is the one it goes on in. Needs `max_running` 1 and an agent: a terminal ends with its command.
- **`report`**: whether a run that went well is told. On by default. A run that failed always is.
- **State**: running on its schedule, or paused and why: by the user, a one-time task that is over, or after a restore.
- **Who created it, who changed it**: which client or which session's agent. Used only for display and bookkeeping: a domain has one user, and all tasks are visible and editable on every client.
- **`version`**: an optimistic lock for edits, see [database.md](database.md#3-writing-performance-transactions-deadlocks). The schedule moving on does not change it.

**Plugin events require a message-capable agent.** Desktop, iPhone and the CLI must exclude terminal commands from event triggers. The hub checks the complete action and trigger together on create, duplicate and edit, including edits that supply only a new trigger. Changing a scheduled command to an event trigger returns `invalid_params` and preserves the command, schedule and version. The hub checks the target again before dispatch so a restored task cannot send event data to a shell. Time-based commands retain their normal behavior. The receipt keeps the chosen topic id alongside the actual session. Later cards for the same source and thread resolve that topic again.

A **terminal** task has the agent `shell`: its message is a command. The hub creates the session with the `command` launch setting, the shell runs it and ends, and the session keeps the exit code and the last line ([terminals.md](terminals.md)). The node has to know that setting (`command` in ABP's `bridge.lifecycle@1`); a run on an older node fails with `node_outdated`.

**Runs** are in the table `task_runs`, deleted along with the task. Each has its planned time, start and end, state, reason, the session it opened or wrote to, a one-line summary (the first sentence of the answer, a command's last line, or what went wrong) and, for a command, the exit code. A task keeps its latest 500 finished runs; older ones are regularly cleaned up.

## 2. Scheduling

- **Time computation** lives in one pure module, `hub/schedules/rule.ts`. The next times clients show come from `task/preview` and `task/get`; no client computes its own. A clock time keeps its hour across daylight saving; one the clock skips runs an hour later that day, one that happens twice runs once. An interval goes on through both changes.
- **Waking up**: each task that has a next time has one `task_due` row in the hub's to-do table (see [storage.md](storage.md#hub-to-do-table)). Changing, pausing or resuming a task replaces the row, so a job that is already being handled for the old time does nothing.
- **At the due time**, one transaction holds the task's row, writes the run (`running`, `queued` or `skipped`) and moves the task on to its next time. Then the launch goes out, outside the transaction, as the scheduled task: `session/create`, `session/resume`, or `session/prompt` with `when_busy: queue`, through the gateway like everyone else's requests. The run's id is both the request id and the message id, so asking twice opens one session and sends one message.
- **Following a run**: the hub reads how it ends from the session, not from the launch.
  - A new session's run ends with its first turn; a message's run ends with the turn that message started, whatever else happens in that session. Background work the turn left behind does not hold the run open.
  - A command's run ends with the terminal: exit code 0 is success, anything else is a failure.
  - If the session ends first, the run is stopped when the user closed it, else failed.
  - The answer's last message can be recorded after its turn ended; the summary is filled in then.
- **Nothing is only in memory**: at start and every minute the hub looks at the runs that are going on and at the queues, and takes up what a stopped hub left behind. A launch that was cut off and left no session within two minutes has failed.

## 3. Runs

States: `queued`, `running`, `ok`, `failed`, `stopped` (the user interrupted or closed it: no failure), `skipped` (it never started).

- **The previous run has not finished**: with room under `max_running` the run starts next to it, otherwise it is queued. The queue has no limit and nothing is dropped; runs start in order as earlier ones end. A task with `when_full: skip` leaves the due time out instead, as `skipped` with `still_running`: one record, however many times pass before another run starts. A run started by hand is queued in both cases. A queued run can be cancelled (`task/cancel_run`), and starts with the task as it is by then.
- **The hub was down at the due time**: never run, however short the gap. After the hub starts, a task gets one `skipped` record with `hub_offline`, however many times it missed. The hub's machine having slept counts the same: its clock jumped by more than a minute.
- **The device is offline at the due time**: the run fails at once with `host_unreachable`; the hub does not queue it, wait for the device or run it later (see [boundary.md](boundary.md#where-the-gateway-sits-what-it-does)). Only in the 30 seconds after the hub itself started or woke does it ask again, because its devices are still connecting.
- **Paused**: no runs and no records. Scheduled runs already in the queue wait until the task resumes, which starts from its next time.
- **All paused** (domain setting `automations`): the same for every task, each keeping its own paused state.
- **Run now** works on a paused task too, and does not wait behind a held queue.
- **One-time tasks** are paused (`once_done`) once their time has passed, run or missed. A new time arms them again.
- **Archived targets** resume with the message. Failure to resume an explicit destination fails the run. A dissolved topic fails with `topic_gone`.
- **Plugin events** join a run in the transaction that records each page, including catch-up after downtime. Self-authored events and events received during a pause stay out of the queue. A skip or pause leaves the event eligible for Inbox. Only queued runs for the same installation, source and nonempty key merge. Run Now uses a specified matching event or the latest match and reports `no_matching_event` when empty. It leaves the inbox untouched.
- A run keeps the event title and ids. The hub freezes the input before dispatch and reuses the run id for the request and message after a restart. A failure links to the task with the event title. Exceeding 30 runs (`TASK_EVENT_LIMIT`) of the same automation and key in one hour (`TASK_EVENT_WINDOW_MS`) pauses that automation and reports `event_limit`. Only the failed run appears in Inbox for the event that tripped the limit. Further arrivals during the pause follow the plugin's inbox rule. Uninstalling a plugin leaves its automations in place.

Reasons (`TASK_RUN_REASONS`): `topic_gone`, `event_limit`, `event_expired`, `plugin_gone`, `hub_offline`, `still_running`, `hub_restarted`, `cancelled`, `interrupted`, `host_unreachable`, `device_removed`, `node_outdated`, `workspace_gone`, `service_removed`, `agent_unavailable`, `launch_failed`, `session_closed`, `session_error`, `command_failed`. A launch can also fail with the name of another error from `ops/errors.ts`; clients show those as a failed launch.

**One session for every run** (`same_session`): the first run opens it, later ones send their message there with `when_busy: queue`.
- One in the archive, whoever closed it, is resumed with the message. If it cannot be resumed (`REPLACED` in `launch.ts`: its worktree and branch are gone, its record is lost) the run opens a new one and the task goes on in that. What would stop a new session too, such as a device out of reach, fails the run.
- A changed name, time, message or attachment keeps the session. A change of anything it is started with (device, folder, agent, service, model, permission mode) makes the next run open a new one; so does switching the option off and on, also while a run is just opening one (`task_runs.opens`). A copy of the task starts its own.
- A run that comes while the hub is closing the session waits for the archive, up to `TASK_SESSION_GRACE_MS`.

**Closing the session** (`close_session`): a run that succeeded is marked, and every minute the hub looks at the marked ones (`closing.ts`). It closes the session as `cove close` does, so it goes to the archive, can be resumed and keeps its worktree.
- It waits while the agent is at work or has background tasks, cards or queued messages, while a session it sent out is still working, and while the device is away.
- It leaves the session open for good once the user wrote in it after the run's own message, or a later run did. What other agents write does not count.
- A run that failed or was stopped keeps its session. A command's terminal closes itself.

**Notifications**: every failure is told about, and every success unless `report` is off, not merged, under each client's own switches for completed and error. A success is told about by the task itself, a failed turn by its session's ordinary notification, any other failure by the task. Once the user joined in the run's turn, its session tells how that ended ([push.md](push.md#triggers-and-filtering)). The [inbox](inbox.md) gets the same as an entry of its own; neither it nor the notification waits for the other. Stopped and skipped runs are silent.

**Unseen failure** (`unseen_failure`, the red dot): the last failed run ended after the task was last opened on any client, and no run that ended later succeeded.

## 4. Operations and CLI

- **Operations** (`_cove/task/*`): list, get, create, update, delete, duplicate, pause, resume, run, cancel_run, runs, preview, mark_seen, item by item in [api.md](api.md#37-scheduled-tasks-_covetask).
- **Command line**: `cove task create` and `edit` accept `--event mail:received` in place of a time, repeatable `--source` names or ids and `--topic` by name or id. A topic already determines the session and its environment, so the CLI rejects other target or launch flags alongside it. The CLI resolves names before saving, sends `explicit_change` with edits and gives each edit a request id. To change a command into an event task, first configure an agent action separately. `task run --event id` tests one matching event. Without an id it uses the latest match. Agents in sessions can also create and change tasks, with no extra restriction at the product layer, as with the other operations in [Between agents](agent-comms.md).
- **Code location**, `hub/schedules/`: `rule.ts` (times), `admission.ts` (what may start, since when the hub is awake) and `outcome.ts` (how a run ended) are pure; `service.ts` starts and follows runs; `launch.ts` turns a task into the calls; `closing.ts` closes sessions afterwards; `ops.ts` answers the operations.

A message run can join an existing turn. On recovery the scheduler also resolves the delivered item to its turn, and a recalled message stops its run.

### Account restrictions

A plugin event trigger optionally names a provider `account`. Omission includes every account. Source selections carry their account ID. Queue grouping, rate limits, replay and manual runs use the same identity. A removed last selection leaves an unavailable trigger matching nothing. Keep first-account folder IDs literal for rollback. Encode other accounts and unavailable selections as nonmatching source IDs. Editors that understand accounts send `account_selection: true` to save exactly the new selection. Otherwise, for an edit of the same plugin, the hub restores the account restrictions from the locked task in the write transaction. A rename preserves every source, even repeated IDs. New folders inherit the original single account. Clearing that folder filter keeps the account when several are signed in or when the account was explicitly selected. With a mixed selection only unambiguous existing folders can be reassigned. The hub refuses an ambiguous change and keeps a removed account unavailable until an account-aware edit. Switching plugins or switching to a schedule carries no old account restriction.
