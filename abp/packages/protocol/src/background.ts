import * as z from "zod";

import { TimestampSchema } from "./common.js";
import { openEnum } from "./schema.js";

/** Most recent completions retained in one session state, across all task kinds. */
export const MAX_ENDED_TASKS = 32;

export const BACKGROUND_TASK_KINDS = ["shell", "subagent", "task", "monitor", "schedule", "unknown"] as const;
const endedStatuses = ["completed", "failed", "cancelled"] as const;

export const BackgroundTaskSchema = z
  .object({
    id: z.string().describe("Stable within the session. A background sub-agent uses its sub-agent id."),
    kind: openEnum(BACKGROUND_TASK_KINDS, "Background command, sub-agent, generic task, stream monitor or scheduled prompt.", "unknown"),
    status: openEnum(["running", ...endedStatuses], "Defaults to running in tasks. Required in ended. List membership determines liveness for unknown values.").optional(),
    label: z.string().optional().describe("Short display label."),
    command: z.string().optional().describe("The command as recorded."),
    description: z.string().optional().describe("The agent's description of the work."),
    started_at: TimestampSchema.optional(),
    ended_at: TimestampSchema.optional(),
    duration_ms: z.int().nonnegative().optional().describe("Elapsed time reported by the agent."),
    exit_code: z.int().optional().describe("Command exit status when reported."),
    tool_call: z.string().optional().describe("Id of the item that started the work."),
    parent: z.string().optional().describe("Id of the immediate enclosing sub-agent. Absent at the root."),
    last_line: z.string().optional().describe("Last observed line of command output."),
    events: z.int().nonnegative().optional().describe("Monitor event count."),
    last_event_at: TimestampSchema.optional().describe("Time of the latest monitor event."),
    last_event_text: z.string().optional().describe("Latest monitor event text."),
    expires_at: TimestampSchema.optional().describe("When the monitor expires."),
    mode: openEnum(["once", "cron"], "One-shot or recurring schedule. Unknown modes show only the supplied details.").optional(),
    cron: z.string().optional().describe("The recurring schedule's cron expression."),
    next_fire_at: TimestampSchema.optional().describe("Next scheduled delivery when known."),
    prompt: z.string().optional().describe("The prompt the schedule delivers."),
    stoppable: z.boolean().optional().describe("This task can be stopped individually now. Absent means false. Also requires session.background_stop@1 for its kind."),
    incomplete: z.boolean().optional().describe("Only partial evidence is available for this task."),
  })
  .describe("One piece of background work, identified across updates and completion.");
export type BackgroundTask = z.infer<typeof BackgroundTaskSchema>;

export const BackgroundStateSchema = z
  .object({
    count: z.int().nonnegative().optional().describe("Unfinished top-level work, including waits. Count a background sub-agent once."),
    tasks: z
      .array(BackgroundTaskSchema)
      .refine((tasks) => tasks.every((t) => !endedStatuses.some((s) => s === t.status)), "Finished tasks belong in ended.")
      .optional()
      .meta({
        description: "Unfinished work for which details are available.",
        not: { type: "array", contains: { type: "object", required: ["status"], properties: { status: { enum: endedStatuses } } } },
      }),
    ended: z
      .array(BackgroundTaskSchema)
      .max(MAX_ENDED_TASKS)
      .refine((tasks) => tasks.every((t) => t.status !== undefined && t.status !== "running"), "An ended task needs a terminal status.")
      .optional()
      .meta({
        description: "Most recently ended tasks, newest first. Each has a terminal status.",
        allOf: [{ type: "array", items: { type: "object", required: ["status"], properties: { status: { not: { const: "running" } } } } }],
        examples: [[{ id: "job", kind: "shell", status: "completed", exit_code: 0 }]],
      }),
    incomplete: z.boolean().optional().describe("The list is incomplete: tasks not listed may still run."),
    unordered: z.boolean().optional().describe("The native launch order of tasks is unverified. Independent of list completeness. Absent means false."),
  })
  .describe("Background work independent of the foreground turn.");
export type BackgroundState = z.infer<typeof BackgroundStateSchema>;

export const TurnWakeSchema = z
  .object({
    kind: openEnum(["background", "monitor", "schedule", "subagent"], "Source of a notification.", "background"),
    task: z.string().optional().describe("Background task id, when known."),
    agent: z.string().optional().describe("Sub-agent id, when known."),
    event: z.string().optional().describe("Id of the visible background_event item in this turn."),
  })
  .describe("A background notification that started a new system turn while the agent was idle.");
export type TurnWake = z.infer<typeof TurnWakeSchema>;
