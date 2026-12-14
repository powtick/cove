// Subscriptions: `_cove/watch`, `_cove/unwatch` and the `_cove/changed` they bring (docs/architecture/api.md §4.1,
// §4.2). Numbered per topic and key; a list's `cursor` is where its subscription starts, so nothing is missed.
import { CursorSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { ResourcesSchema } from "../shared/schemas/device.js";
import { CoveWorkspaceSchema } from "../shared/schemas/workspace.js";
import { type Milestone, TOPIC_NAMES, type Topic } from "./define.js";
import { CoveSessionSchema, CoveTaskSchema, DeviceSchema, DomainSchema, Id, ProviderSchema, TaskRunSchema } from "./types/index.js";

export interface TopicSpec {
  /** Subscribed per object (a task). */
  readonly keyed: boolean;
  /** The list operation whose `cursor` starts the subscription; absent on a topic that does not replay, whose current state is pushed on subscribing. */
  readonly initial?: string;
  /** What `upserts` carry (absent for topics that push a whole `value`). */
  readonly item?: z.ZodType;
  /** What `value` carries. */
  readonly value?: z.ZodType;
  readonly milestone: Milestone;
}

export const TOPICS = {
  sessions: { keyed: false, initial: "session/list", item: CoveSessionSchema, milestone: "M1" },
  devices: { keyed: false, initial: "device/list", item: DeviceSchema, milestone: "M1" },
  device_resources: { keyed: false, value: z.record(z.string(), ResourcesSchema).describe("Only the devices whose sample changed, by device id."), milestone: "M1" },
  domain: { keyed: false, initial: "domain/get", value: DomainSchema, milestone: "M1" },
  worktrees: { keyed: false, initial: "worktree/list", item: CoveWorkspaceSchema, milestone: "M1" },
  services: { keyed: false, initial: "provider/list", item: ProviderSchema, milestone: "M6" },
  tasks: { keyed: false, initial: "task/list", item: CoveTaskSchema, milestone: "M4" },
  task_runs: { keyed: true, initial: "task/runs", item: TaskRunSchema, milestone: "M4" },
} as const satisfies Record<Topic, TopicSpec>;

const TopicSchema = z.enum(TOPIC_NAMES);
const Key = z.string().min(1).describe("The task of a keyed topic.");

export const WatchParamsSchema = z.object({
  subscriptions: z.array(
    z.object({
      topic: TopicSchema,
      key: Key.optional(),
      after: CursorSchema.optional(),
      live: z.boolean().optional().describe("`device_resources`: samples every 5 s instead of every 60 s while the device screen is in view."),
    }),
  ),
});

export const WatchResultSchema = z.object({
  subscriptions: z.array(
    z.object({ topic: TopicSchema, key: Key.optional(), cursor: CursorSchema, reset: z.boolean().describe("Changes since `after` are gone (hub restarted or too old): read the list again.") }),
  ),
});

export const UnwatchParamsSchema = z.object({ subscriptions: z.array(z.object({ topic: TopicSchema, key: Key.optional() })) });

/** `_cove/changed` of one topic: `upserts` and `removes` for lists, `value` for whole objects. */
function changed<T extends Topic>(topic: T, spec: TopicSpec) {
  const base = z.object({ topic: z.literal(topic), cursor: CursorSchema });
  const keyed = spec.keyed ? base.extend({ key: Key }) : base;
  if (spec.value) return keyed.extend({ value: spec.value });
  return keyed.extend({ upserts: z.array(spec.item ?? z.never()).optional(), removes: z.array(Id).optional() });
}

export const ChangedParamsSchema = z
  .discriminatedUnion("topic", [
    changed("sessions", TOPICS.sessions),
    changed("devices", TOPICS.devices),
    changed("device_resources", TOPICS.device_resources),
    changed("domain", TOPICS.domain),
    changed("worktrees", TOPICS.worktrees),
    changed("services", TOPICS.services),
    changed("tasks", TOPICS.tasks),
    changed("task_runs", TOPICS.task_runs),
  ])
  .describe("A change on a subscribed topic. Clients keep topics they do not know as unknown.");
export type ChangedParams = z.infer<typeof ChangedParamsSchema>;
