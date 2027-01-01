// Scheduled tasks (docs/architecture/api.md §3.7).
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { TASK_PREVIEW_MAX } from "../shared/constants.js";
import { defineOp } from "./define.js";
import {
  CloseSession,
  CoveTaskSchema,
  Empty,
  Id,
  MaxRunning,
  pageParams,
  Report,
  RequestId,
  RuleSchema,
  SameSession,
  TaskActionSchema,
  TaskRunSchema,
  TaskTriggersSchema,
  Timezone,
  Version,
  WhenFull,
  watchedPage,
} from "./types/index.js";

const own = { module: "automations", callers: ["client", "cli"], milestone: "M4" } as const;
const TaskResult = z.object({ task: CoveTaskSchema });

export const TASK_OPS = {
  "task/list": defineOp({
    description: "The domain's tasks.",
    params: z.object({ ...pageParams }),
    result: watchedPage(CoveTaskSchema),
    ...own,
    paged: true,
    topic: "tasks",
    audit: false,
  }),
  "task/get": defineOp({
    description: "One task and its next 3 run times (the hub computes them).",
    params: z.object({ task: Id }),
    result: z.object({ task: CoveTaskSchema, next_runs: z.array(TimestampSchema) }),
    ...own,
    audit: false,
  }),
  "task/create": defineOp({
    description: "Makes a task. The target device must be in the domain. Archived destinations resume with the message. A task that writes to a session has `max_running` 1 and does not close it.",
    params: z.object({
      request_id: RequestId,
      name: z.string().min(1),
      triggers: TaskTriggersSchema,
      action: TaskActionSchema,
      max_running: MaxRunning.optional(),
      when_full: WhenFull.optional(),
      close_session: CloseSession.optional(),
      same_session: SameSession.optional(),
      report: Report.optional(),
      paused: z.boolean().optional(),
    }),
    result: TaskResult,
    errors: ["invalid_rule", "device_not_usable", "attachment_unavailable"],
    ...own,
    audit: true,
  }),
  "task/update": defineOp({
    description: "Changes a task. Queued runs start with the changed task. A new time for a one-time task that already ran arms it again.",
    params: z.object({
      task: Id,
      request_id: RequestId.optional(),
      account_selection: z.boolean().optional().describe("The editor understands account restrictions and intentionally replaces them."),
      explicit_change: z.boolean().optional().describe("Explicitly replace an event trigger or remove a topic destination."),
      changes: z
        .object({
          name: z.string().min(1),
          triggers: TaskTriggersSchema,
          action: TaskActionSchema,
          max_running: MaxRunning,
          when_full: WhenFull,
          close_session: CloseSession,
          same_session: SameSession,
          report: Report,
        })
        .partial(),
      version: Version,
    }),
    result: TaskResult,
    errors: ["invalid_rule", "device_not_usable", "attachment_unavailable"],
    ...own,
    audit: true,
  }),
  "task/delete": defineOp({
    description: "Deletes a task with its run records. Sessions it opened stay, a running one goes on.",
    params: z.object({ task: Id }),
    result: Empty,
    ...own,
    audit: true,
  }),
  "task/duplicate": defineOp({
    description: "Copies a task; the copy is paused.",
    params: z.object({ request_id: RequestId, task: Id }),
    result: TaskResult,
    ...own,
    callers: ["client"],
    audit: true,
  }),
  "task/pause": defineOp({
    description: "Pauses a task at once. Its scheduled runs in the queue wait until it resumes.",
    params: z.object({ task: Id }),
    result: TaskResult,
    ...own,
    audit: true,
  }),
  "task/resume": defineOp({
    description: "Resumes a paused task from its next time. A one-time task whose time has passed cannot resume.",
    params: z.object({ task: Id }),
    result: TaskResult,
    errors: ["once_done"],
    ...own,
    audit: true,
  }),
  "task/run": defineOp({
    description: "Runs a task now. An event task uses the given matching event or its latest match.",
    params: z.object({ request_id: RequestId, task: Id, event: Id.optional() }),
    errors: ["no_matching_event"],
    result: z.object({ run: TaskRunSchema }),
    ...own,
    audit: true,
  }),
  "task/cancel_run": defineOp({
    description: "Takes a queued run out of the queue: it is recorded as skipped (`cancelled`). A run that started cannot be cancelled (`run_started`): interrupt or close its session.",
    params: z.object({ run: Id }),
    result: z.object({ run: TaskRunSchema }),
    errors: ["run_started"],
    ...own,
    audit: true,
  }),
  "task/runs": defineOp({
    description: "Runs of a task, newest first.",
    params: z.object({ task: Id, ...pageParams }),
    result: watchedPage(TaskRunSchema),
    ...own,
    paged: true,
    topic: "task_runs",
    audit: false,
  }),
  "task/preview": defineOp({
    description: "The next run times of a rule (default 3); clients do not compute them.",
    params: z.object({ rule: RuleSchema, timezone: Timezone, count: z.int().min(1).max(TASK_PREVIEW_MAX).optional() }),
    result: z.object({ next: z.array(TimestampSchema) }),
    errors: ["invalid_rule"],
    ...own,
    callers: ["client"],
    audit: false,
  }),
  "task/mark_seen": defineOp({
    description: "Clears the task's unseen-failure mark.",
    params: z.object({ task: Id }),
    result: TaskResult,
    ...own,
    callers: ["client"],
    audit: false,
  }),
} as const;
