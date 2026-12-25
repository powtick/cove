# Scheduled tasks

Scheduled tasks are the built-in hub module `automations`, not an extension: they can be switched off in the hub configuration, and while off `task/*` returns `module_disabled` and clients do not show the scheduled tasks page (see [extensions.md](extensions.md#9-built-in-hub-modules)).

- When due, the hub opens a new session per the task's settings, or sends a message to an existing session.
- It goes through the same operation set the app and the command line use.

The UI is the "Scheduled tasks" module page in the design rules ([design/README.md](../../design/README.md)).

## 1. Model

A **task** is stored in the hub's Postgres, table `tasks`, with these fields:

- **Basic**: name, owning domain.
- **Triggers**: a list, so that other kinds can join later. For now a task has exactly one, a schedule: a time rule and its time zone.
- **Time rule**, six kinds:
  - daily;
  - weekdays;
  - weekly (choose days of the week);
  - every N minutes or N hours;
  - once (date plus time);
  - cron (5 fields).
- **Time zone**: IANA name, defaulting to the time zone of the client that created the task.
- **What to do**, two kinds:
  - **Open a new session**: device, agent (or terminal), directory (or "new worktree each time"), permission mode, service (subscription if not chosen, see [models.md](models.md)), model, first message, attachments. A terminal has no permission mode, service or model, and the first message becomes the command to run. The model stores the real model id plus service id, not levels such as "default / fast / deep"; the agent dropdown filters by the selected device, listing only installed ones, all selectable, without showing whether logged in.
  - **Send to an existing session**: session, message.
- **State**: enabled or paused.
- **Who created it, who changed it**: which client, which session's agent, or an extension (see [extensions.md](extensions.md#3-permissions)). Used only for display and bookkeeping: a domain has one user, and all tasks are visible and editable on every client.
- **`version`**: used as an optimistic lock, see [database.md](database.md#3-writing-performance-transactions-deadlocks).

**Run records** are stored in a separate table `task_runs`, deleted along with the task. Each record has:

- planned time, actual start and end times;
- the result, four kinds: running, succeeded, failed (with reason), skipped (with reason);
- the session it opened.

Each task keeps its most recent 500 run records; older ones are regularly cleaned up by the hub.

## 2. Scheduling

- **Scheduling is a pure state machine**:
  - inputs: the task list, the state of the last run, the current time. Time is passed in from outside.
  - outputs: "what should run now" and "the earliest next time".
  - "the earliest next time" is written into the hub's to-do table, and a background program wakes it when due (see [storage.md](storage.md#hub-to-do-table)). Any task change triggers recomputation.
  - a domain has one hub, so no distributed lock is needed.
- **Computing times**:
  - the time rule computation, including time zones and daylight saving, is written only once on the hub;
  - the "next three times" clients must display is computed by the hub via `task/preview`; neither client writes its own copy.
  - rule text on the list and task pages is written in product language (such as "every Saturday 18:00") and computed by the hub as well; cron source text appears only on the edit page, and the time zone is not shown when it matches the local one.
- **After the due time**:
  1. first write a "running" run record.
  2. then call `session/create` or `send` as "scheduled task "name"", the same path as the app and the command line.
  3. the message's source is recorded in ABP's `ext` (`_cove.origin = task:<task-id>`), and clients write the source in the title bar and above that message accordingly.
- **How the result is computed**:
  - **Success**: the session's turn completes normally.
  - **Failure**: an error, launch failure, device offline.
  - the result is based on the session's state events, and the hub writes it back to the run record on receipt.
  - notifications are the usual three kinds (pending, completed, error), triggered by the session itself, with no extra kind added.

## 3. Edge cases

- **The previous run has not finished**: this one is skipped, recorded as "skipped: previous run not finished".
  - for tasks that open a new session: "not finished" means the session opened last time has not ended this turn.
  - for tasks that send to an existing session: the previous message is still queued or running.
- **Node offline**: when the target device is offline at the due time, this run records "failed: device offline" (`host_unreachable`); the hub does not queue for it, wait for the device to return, or rerun it (see [boundary.md](boundary.md#where-the-gateway-sits-what-it-does)).
- **Times missed while the hub is down**: not rerun. After the hub starts, each missed task gets only one "skipped: hub offline" record.
- **Paused**: no runs, no records. After resuming, it starts from the next time.
- **Run now**: ignores the time rule, runs once immediately, and likewise obeys "skip if the previous run has not finished".
- **One-time tasks**: automatically become paused after running, kept for convenience to run again.

## 4. Operations and CLI

- **Operations**: add these operations in `ops/`, each corresponding to one permission (see [extensions.md](extensions.md#3-permissions)):
  - `task/list`, `task/get`;
  - `task/create`, `task/update`, `task/delete`, `task/duplicate`;
  - `task/pause`, `task/resume`, `task/run`;
  - `task/runs`;
  - `task/preview`, `task/mark_seen` (item by item in [api.md](api.md#37-scheduled-tasks-_covetask-m4)).
- **Command line**: `cove task …` is generated from the same operation definitions. Agents in sessions can also create and change tasks, with no extra restriction at the product layer, as with the other operations in [Between agents](agent-comms.md).
- **Code location**:
  - the hub's `hub/schedules/`: model, scheduling state machine, execution;
  - the time rule computation lives in one of its pure modules, tested with daylight saving and cron cases.
