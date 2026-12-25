// Scheduled tasks (api.md §1.6 and §3.7).
import { JsonValueSchema, openEnum, TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { CoveActorSchema } from "./actor.js";
import { Id } from "./common.js";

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

export const KnownTaskTriggerSchema = z.discriminatedUnion("kind", [z.object({ kind: z.literal("schedule"), rule: RuleSchema, timezone: Timezone })]);
export type KnownTaskTrigger = z.infer<typeof KnownTaskTriggerSchema>;
export type ScheduleTrigger = Extract<KnownTaskTrigger, { kind: "schedule" }>;

export const UnknownTaskTriggerSchema = z.object({ kind: z.string() }).catchall(JsonValueSchema);

export const TaskTriggerSchema = z.union([KnownTaskTriggerSchema, UnknownTaskTriggerSchema]).describe("What starts a run. Kinds a client does not know are kept.");
export type TaskTrigger = z.infer<typeof TaskTriggerSchema>;

/** The triggers a task is given: one schedule. */
export const TaskTriggersSchema = z.array(KnownTaskTriggerSchema).length(1);

/** The schedule among a task's triggers. */
export function scheduleOf(triggers: readonly TaskTrigger[]): ScheduleTrigger | undefined {
  for (const trigger of triggers) {
    const known = KnownTaskTriggerSchema.safeParse(trigger);
    if (known.success && known.data.kind === "schedule") return known.data;
  }
  return undefined;
}

const TaskAttachment = z.object({ ref: z.string(), as: z.enum(["image", "attachment"]) });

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
    z.object({ kind: z.literal("send"), session: Id, prompt: z.string(), attachments: z.array(TaskAttachment) }),
  ])
  .describe("What a task does: open a session, or send to one.");
export type TaskAction = z.infer<typeof TaskActionSchema>;

export const TaskRunSchema = z
  .object({
    id: Id,
    task: Id,
    planned_at: TimestampSchema,
    trigger: openEnum(["schedule", "manual"], "What started the run."),
    state: openEnum(["running", "ok", "failed", "skipped"], "Where the run is."),
    reason: z.string().optional().describe("Why it failed or was skipped (`previous_running`, `host_unreachable`, `hub_offline`, …)."),
    session: Id.optional(),
    started_at: TimestampSchema.optional(),
    finished_at: TimestampSchema.optional(),
  })
  .describe("One run of a task.");
export type TaskRun = z.infer<typeof TaskRunSchema>;

export const CoveTaskSchema = z
  .object({
    id: Id,
    name: z.string(),
    triggers: z.array(TaskTriggerSchema),
    paused: z.boolean(),
    paused_reason: openEnum(["user", "once_done", "restored"], "Why it is paused.").optional(),
    action: TaskActionSchema,
    created_at: TimestampSchema,
    updated_at: TimestampSchema,
    created_by: CoveActorSchema,
    updated_by: CoveActorSchema,
    next_at: TimestampSchema.optional(),
    last_run: TaskRunSchema.optional(),
    unseen_failure: z.boolean().describe("The latest failure was not looked at yet."),
    version: z.int().min(1),
  })
  .describe("A scheduled task (`Task` in the docs).");
export type CoveTask = z.infer<typeof CoveTaskSchema>;
