// `cove task`: what the CLI may leave to the node and the hub when it says what a task does, and the commands' guide.
import * as z from "zod";

import type { CommandGuide } from "./cli-commands.js";
import { CliCreateParamsSchema } from "./cli-create.js";
import { TASK_OPS } from "./task.js";
import { TaskActionSchema } from "./types/index.js";

const [CreateAction, SendAction] = TaskActionSchema.options;
const launch = CliCreateParamsSchema.shape;

/** The action by the CLI's directory, with the agent and the device left out where the caller's own are meant. */
const CliTaskActionSchema = z.union([
  CreateAction.omit({ workspace: true, worktree: true, new_worktree: true, subdir: true }).extend({ device: launch.device, agent: launch.agent, place: launch.place }),
  SendAction,
  CreateAction,
]);

export type CliTaskAction = z.output<typeof CliTaskActionSchema>;

const create = TASK_OPS["task/create"].params;
const update = TASK_OPS["task/update"].params;
export const CliTaskCreateParamsSchema = create.extend({ action: CliTaskActionSchema });
export const CliTaskUpdateParamsSchema = update.extend({ changes: update.shape.changes.extend({ action: CliTaskActionSchema.optional() }) });

const WHEN = '(--daily HH:MM | --weekdays HH:MM | --weekly mon,fri@HH:MM | --every 30m|2h | --once YYYY-MM-DDTHH:MM | --cron "m h dom mon dow") [--tz zone]';
const WHERE = "[--agent claude|codex|agy] [--on device] [--cwd dir] [--worktree name] [--new-worktree] [--mode mode] [--service provider] [--model model] [--effort level]";
export const TASK_CREATE_USAGE = `cove task create "task" --name name ${WHEN} (${WHERE} | --terminal | --session session) [--max-running N] [--when-full queue|skip] [--close-session on|off] [--same-session on|off] [--report on|off] [--paused] [--request-id id]`;
export const TASK_EDIT_USAGE = `cove task edit <task> --version N [--name name] [${WHEN}] ["task" with the flags of cove task create] [--max-running N] [--when-full queue|skip] [--close-session on|off] [--same-session on|off] [--report on|off]`;

export const TASK_COMMANDS: readonly CommandGuide[] = [
  {
    usage: "cove task ls [--limit N] [--after cursor]",
    summary: "List the domain's scheduled tasks with their next time and last run.",
    output: "Page of tasks. JSON carries each task's latest runs and the version that edits need.",
    errors: ["module_disabled", "invalid_params"],
  },
  {
    usage: "cove task get <task>",
    summary: "Inspect one scheduled task and its next three times.",
    output: "Task object with next_runs.",
    errors: ["not_found"],
  },
  {
    usage: TASK_CREATE_USAGE,
    summary:
      "Schedule work the hub starts by itself, even when no app is open. Each time it opens a session in the current directory or --cwd, runs the text as a command in a terminal with --terminal, or sends it to --session. Times are local to --tz, by default this device's zone. A run waits for the previous one unless --max-running allows more at once; with --when-full skip, times that come meanwhile are left out instead. With --close-session on, a session it opened is closed once its run succeeded. With --same-session on, the first run opens a session and later ones go on in it. The user is told how each run went; with --report off, only of runs that failed.",
    output: "Created task with its next time.",
    errors: TASK_OPS["task/create"].errors,
  },
  {
    usage: TASK_EDIT_USAGE,
    summary: "Change a scheduled task. Take the version from cove task get. Giving the text replaces everything the task does, so repeat the flags that should stay.",
    output: "Updated task.",
    errors: ["not_found", "conflict", ...TASK_OPS["task/update"].errors],
  },
  {
    usage: "cove task pause (<task> | --all)",
    summary: "Stop a task, or every task in the domain, from starting by itself. Running one now still works, and queued runs wait.",
    output: "Paused task. With --all, the domain with its settings.",
    errors: ["not_found"],
  },
  {
    usage: "cove task resume (<task> | --all)",
    summary: "Let a task, or all tasks after pause --all, start again from the next time. A task paused by itself stays paused with --all.",
    output: "Resumed task. With --all, the domain with its settings.",
    errors: ["not_found", ...TASK_OPS["task/resume"].errors],
  },
  {
    usage: "cove task run <task> [--request-id id]",
    summary: "Run a task now, whatever its schedule says. If it may not start next to a running one, it is queued.",
    output: "The run, running or queued.",
    errors: ["not_found"],
  },
  {
    usage: "cove task runs <task> [--limit N] [--after cursor]",
    summary: "See when a task ran, how each run ended and which session it used.",
    output: "Page of runs, newest first, with the reason of a failure.",
    errors: ["not_found", "invalid_params"],
  },
  {
    usage: "cove task cancel <run>",
    summary: "Take a queued run out of the queue. For a run that started, interrupt or close its session instead.",
    output: "The skipped run.",
    errors: ["not_found", ...TASK_OPS["task/cancel_run"].errors],
  },
  {
    usage: "cove task rm <task>",
    summary: "Delete a scheduled task with its run records. Sessions it opened stay.",
    output: "Removal acknowledgement.",
    errors: ["not_found"],
  },
];
