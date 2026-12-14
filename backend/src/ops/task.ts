// Scheduled tasks (docs/architecture/api.md §3.7, M4). Agents in sessions may make and change tasks too, so these
// are not human-only.
import { TimestampSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { TASK_PREVIEW_MAX } from "../shared/constants.js";
import { defineOp } from "./define.js";
import { CoveTaskSchema, Empty, Id, pageParams, RequestId, RuleSchema, TaskActionSchema, TaskRunSchema, Version, watchedPage } from "./types/index.js";

const Timezone = z.string().min(1).describe("IANA time zone.");
const own = { module: "schedules", callers: ["client", "cli"], milestone: "M4", provisional: true } as const;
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
    description: "Makes a task. The target device must be usable and the target session live.",
    params: z.object({ request_id: RequestId, name: z.string().min(1), rule: RuleSchema, timezone: Timezone, action: TaskActionSchema, paused: z.boolean().optional() }),
    result: TaskResult,
    errors: ["invalid_rule", "device_not_usable"],
    ...own,
    audit: true,
  }),
  "task/update": defineOp({
    description: "Changes a task.",
    params: z.object({
      task: Id,
      changes: z.object({ name: z.string().min(1), rule: RuleSchema, timezone: Timezone, action: TaskActionSchema }).partial(),
      version: Version,
    }),
    result: TaskResult,
    errors: ["invalid_rule", "device_not_usable"],
    ...own,
    audit: true,
  }),
  "task/delete": defineOp({
    description: "Deletes a task with its run records.",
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
    description: "Pauses a task at once.",
    params: z.object({ task: Id }),
    result: TaskResult,
    ...own,
    audit: true,
  }),
  "task/resume": defineOp({
    description: "Resumes a paused task. A one-time task that already ran cannot resume.",
    params: z.object({ task: Id }),
    result: TaskResult,
    errors: ["once_done"],
    ...own,
    audit: true,
  }),
  "task/run": defineOp({
    description: "Runs a task now. If the previous run has not finished, this one is recorded as skipped (`previous_running`).",
    params: z.object({ request_id: RequestId, task: Id }),
    result: z.object({ run: TaskRunSchema }),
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
