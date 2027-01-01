// Scheduled tasks (api.md §1.6 and §3.7).
import { JsonValueSchema, openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { TASK_RUNNING_MAX } from "../../shared/constants.js";
import { CoveActorSchema } from "./actor.js";
import { Id } from "./common.js";
import { PluginAccountSchema } from "./plugin-manifest.js";

/** The zone a schedule's clock times are in. */
export const Timezone = z.string().min(1).describe("IANA time zone.");

const Time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .describe("Local time `HH:MM`.");

export const RuleSchema = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("daily"), time: Time }),
    z.object({ kind: z.literal("weekdays"), time: Time }),
    z.object({ kind: z.literal("weekly"), days: z.array(z.int().min(0).max(6)).min(1).describe("0 is Sunday."), time: Time }),
    z.object({ kind: z.literal("every"), minutes: z.int().min(1).describe("Aligned to the hour.") }),
    z.object({
      kind: z.literal("once"),
      at: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
        .describe("Local time `YYYY-MM-DDTHH:MM`."),
    }),
    z.object({ kind: z.literal("cron"), expr: z.string().describe("Five fields.") }),
  ])
  .describe("When a task runs, in its time zone. Clients word it from shared use cases; the hub only computes times.");
export type Rule = z.infer<typeof RuleSchema>;

const EventTriggerSchema = z.object({
  kind: z.literal("event"),
  plugin: Id,
  types: z.array(Id).min(1),
  account: Id.optional(),
  unavailable: z.boolean().optional(),
  sources: z.array(PluginAccountSchema).min(1).optional(),
});
export type EventTrigger = z.infer<typeof EventTriggerSchema>;
export const KnownTaskTriggerSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("schedule"), rule: RuleSchema, timezone: Timezone }), EventTriggerSchema]);
export type KnownTaskTrigger = z.infer<typeof KnownTaskTriggerSchema>;
export type ScheduleTrigger = Extract<KnownTaskTrigger, { kind: "schedule" }>;

export const UnknownTaskTriggerSchema = z.object({ kind: z.string() }).catchall(JsonValueSchema);

export const TaskTriggerSchema = z.union([KnownTaskTriggerSchema, UnknownTaskTriggerSchema]).describe("What starts a run. Kinds a client does not know are kept.");
export type TaskTrigger = z.infer<typeof TaskTriggerSchema>;

/** The triggers a task is given: one schedule or one plugin event filter. */
export const TaskTriggersSchema = z.array(KnownTaskTriggerSchema).length(1);

/** The schedule among a task's triggers. */
export function scheduleOf(triggers: readonly TaskTrigger[]): ScheduleTrigger | undefined {
  for (const trigger of triggers) {
    const known = KnownTaskTriggerSchema.safeParse(trigger);
    if (known.success && known.data.kind === "schedule") return known.data;
  }
  return undefined;
}

export function eventOf(triggers: readonly TaskTrigger[]): EventTrigger | undefined {
  const parsed = EventTriggerSchema.safeParse(triggers[0]);
  return parsed.success ? parsed.data : undefined;
}

const TaskAttachment = z.object({ ref: z.string(), as: z.enum(["image", "attachment"]), name: z.string().optional().describe("The file's name; the hub fills it in.") });

export const TaskActionSchema = z
  .discriminatedUnion("kind", [
    z.object({
      kind: z.literal("create"),
      device: Id,
      agent: z.string(),
      form: z.literal("terminal").optional(),
      workspace: Id,
      worktree: Id.optional(),
      new_worktree: z.boolean(),
      subdir: z.string().optional(),
      service: Id.optional().describe("Absent: the agent's own subscription."),
      config: z.record(z.string(), z.string()).describe("Launch settings with the native model ID and optional effort."),
      prompt: z.string(),
      attachments: z.array(TaskAttachment),
    }),
    z.object({ kind: z.literal("send"), session: Id, topic: Id.optional().describe("Resolve its current main session at launch."), prompt: z.string(), attachments: z.array(TaskAttachment) }),
  ])
  .describe("What a task does: open a session, or send to one.");
export type TaskAction = z.infer<typeof TaskActionSchema>;

/** Why a run did not end well. A launch can also fail with the name of an error (`ops/errors.ts`). */
export const TASK_RUN_REASONS = [
  "topic_gone",
  "event_limit",
  "event_expired",
  "plugin_gone",
  "hub_offline",
  "still_running",
  "hub_restarted",
  "cancelled",
  "interrupted",
  "host_unreachable",
  "device_removed",
  "node_outdated",
  "workspace_gone",
  "service_removed",
  "agent_unavailable",
  "launch_failed",
  "session_closed",
  "session_error",
  "command_failed",
] as const;

export const TaskRunSchema = z
  .object({
    id: Id,
    task: Id,
    planned_at: TimestampSchema,
    event: z.object({ title: z.string(), id: Id, count: z.int().positive() }).optional(),
    trigger: openEnum(["schedule", "manual", "event"], "What started the run."),
    state: openEnum(
      ["queued", "running", "ok", "failed", "stopped", "skipped"],
      "Where the run is: `queued` until an earlier one has finished, `stopped` when the user interrupted it, `skipped` when it never started.",
    ),
    reason: z
      .string()
      .optional()
      .describe(`Why it failed, stopped or was skipped: ${TASK_RUN_REASONS.map((reason) => `\`${reason}\``).join(", ")}, or the name of the error the launch met.`),
    session: Id.optional().describe("The session it opened or wrote to."),
    summary: z.string().optional().describe("The first sentence of the agent's answer, a command's last line, or what went wrong."),
    exit_code: z.int().optional().describe("What a terminal command exited with."),
    started_at: TimestampSchema.optional(),
    finished_at: TimestampSchema.optional(),
  })
  .describe("One run of a task.");
export type TaskRun = z.infer<typeof TaskRunSchema>;

/** How many runs of a task may go on at once; the rest wait their turn. */
export const MaxRunning = z.int().min(1).max(TASK_RUNNING_MAX).describe("Runs that may go on at the same time. With 1, a run waits for the previous one.");

export const CloseSession = z
  .boolean()
  .describe(
    "The hub closes the session a run opened once the run succeeded, its background work is over and the user did not write in it. Only for a task that opens sessions with an agent: a terminal ends with its command.",
  );

export const SameSession = z
  .boolean()
  .describe(
    "Every run works in one session: the first opens it, later ones write to it, and resume it when it is archived. One that cannot be resumed is replaced by a new one, as after a change of what the session is started with. Needs `max_running` 1.",
  );

export const Report = z.boolean().describe("A run that went well is told: a notification, and an entry in the inbox. A run that failed always is. Absent: on.");

/** What becomes of a due time while `max_running` runs go on. */
export const TASK_WHEN_FULL = ["queue", "skip"] as const;
export type TaskWhenFull = (typeof TASK_WHEN_FULL)[number];
export const WhenFull = z
  .enum(TASK_WHEN_FULL)
  .describe("What becomes of a due time while `max_running` runs go on: `queue` starts it once there is room, `skip` leaves it out. A run started by hand is always queued.");

export const CoveTaskSchema = z
  .object({
    id: Id,
    name: z.string(),
    triggers: z.array(TaskTriggerSchema),
    paused: z.boolean(),
    paused_reason: openEnum(["user", "once_done", "restored", "event_limit"], "Why it is paused.").optional(),
    action: TaskActionSchema,
    max_running: MaxRunning,
    when_full: openEnum(TASK_WHEN_FULL, "What becomes of a due time while `max_running` runs go on. Absent: `queue`.").optional(),
    close_session: CloseSession.optional(),
    same_session: SameSession.optional(),
    report: Report.optional(),
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    created_by: CoveActorSchema,
    updated_by: CoveActorSchema,
    next_at: TimestampSchema.optional(),
    last_run: TaskRunSchema.optional().describe("The latest run that started."),
    recent_runs: z.array(TaskRunSchema).describe("The latest runs, newest first, without the queued ones."),
    queued: z.int().nonnegative().describe("Runs waiting for an earlier one to finish."),
    unseen_failure: z.boolean().describe("The latest run that ended failed, and nobody looked at it yet."),
    version: z.int().min(1),
  })
  .describe("A scheduled task (`Task` in the docs).");
export type CoveTask = z.infer<typeof CoveTaskSchema>;
