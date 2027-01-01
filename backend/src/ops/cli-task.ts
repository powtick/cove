// `cove task`: what the CLI may leave to the node and the hub when it says what a task does, and the commands' guide.
import * as z from "zod";
import type { CommandGuide } from "./cli-commands.js";
import { CliCreateParamsSchema } from "./cli-create.js";
import { APPROVAL_HELP } from "./cli-plugin.js";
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
export const CliTaskUpdateParamsSchema = update.extend({
  sources: z.array(z.string().min(1)).min(1).optional(),
  topic: z.string().min(1).optional(),
  changes: update.shape.changes.extend({ action: CliTaskActionSchema.optional() }),
});

const WHEN =
  '(--daily HH:MM | --weekdays HH:MM | --weekly mon,fri@HH:MM | --every 30m|2h | --once YYYY-MM-DDTHH:MM | --cron "m h dom mon dow") [--tz zone] | --event plugin:type[,type] [--account name-or-id] [--source name-or-id]...';
const WHERE = "[--agent claude|codex|agy] [--on device] [--cwd dir] [--worktree name] [--new-worktree] [--mode mode] [--service provider] [--model model] [--effort level]";
export const TASK_CREATE_USAGE = `cove task create "task" --name name ${WHEN} (${WHERE} | --terminal | --session session | --topic name-or-id) [--max-running N] [--when-full queue|skip] [--close-session on|off] [--same-session on|off] [--report on|off] [--paused] [--request-id id]`;
export const TASK_EDIT_USAGE = `cove task edit <task> --version N [--name name] [${WHEN}] ["task" with the flags of cove task create] [--max-running N] [--when-full queue|skip] [--close-session on|off] [--same-session on|off] [--report on|off] [--request-id id]`;

export const TASK_COMMANDS: readonly CommandGuide[] = [
  {
    usage: "cove task ls [--limit N] [--after cursor]",
    summary: "List tasks with their time or plugin event trigger and last run.",
    output: "Page of tasks. JSON carries each task's latest runs and the version that edits need.",
    errors: ["module_disabled", "invalid_params"],
  },
  {
    usage: "cove task get <task>",
    summary: "Inspect the trigger, action and upcoming times.",
    output: "Task object with next_runs.",
    errors: ["not_found"],
  },
  {
    usage: TASK_CREATE_USAGE,
    summary:
      "Run on a schedule or on matching plugin events. Use --source for a source name or ID. Events require a messaging agent and exclude --terminal and time flags. Send to --session or the current lead of --topic, or start a session. --same-session on reuses the first. Time defaults to the local zone. Choose concurrency with --max-running and queue or skip with --when-full. --report off suppresses success notices. " +
      APPROVAL_HELP,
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
    usage: "cove task run <task> [--event id] [--request-id id]",
    summary: "Run now. An event task uses the latest match or the specified event ID. If it may not start next to a running one, it is queued.",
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
