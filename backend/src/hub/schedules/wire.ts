// Scheduled tasks connected to the running hub: runs go out through the gateway like everyone else's requests, and what
// changed goes to the watchers and the notifications.
import { isJsonObject, type JsonObject, LifecycleParamsSchema } from "@agent-bridge/protocol";

import { TERMINAL_AGENT } from "../../ops/index.js";
import type { Scheduler } from "../../platform/clock.js";
import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { errorCodeForLog, type Logger } from "../../shared/log.js";
import type { Gateway } from "../gateway/gateway.js";
import type { Principal } from "../gateway/policy/index.js";
import { jsonObject } from "../handlers/context.js";
import type { Inbox, RunEnd } from "../modules/inbox/service.js";
import type { PushCoordinator } from "../modules/push/coordinator.js";
import type { Answer } from "./launch.js";
import { type RunNotice, Schedules } from "./service.js";

export interface ScheduleWiring {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly scheduler: Scheduler;
  readonly newId: () => string;
  readonly gateway: () => Gateway;
  readonly push: PushCoordinator | undefined;
  readonly inbox: Inbox | undefined;
  /** What the node on a device can do, as its bridge says; absent while it is offline. */
  readonly capabilities: (device: string) => JsonObject | undefined;
  readonly wake: () => void;
  readonly log: Logger;
}

export function wireSchedules(on: ScheduleWiring): Schedules {
  const { db, clock, scheduler, newId, gateway, push, inbox, capabilities, wake, log } = on;
  return new Schedules({
    db,
    clock,
    scheduler,
    newId,
    wake,
    log,
    create: (as, params) => opened(gateway(), as, "session/create", params),
    resume: (as, params) => opened(gateway(), as, "session/resume", params),
    prompt: (as, params) => abp(gateway(), as, "session/prompt", params, String(params.input_id)),
    close: (as, params) => abp(gateway(), as, "session/close", params, String(params.idempotency_key)),
    takesCommand: (device) => {
      const lifecycle = LifecycleParamsSchema.safeParse(capabilities(device)?.["bridge.lifecycle@1"]);
      return lifecycle.success ? lifecycle.data.agents.some((agent) => agent.id === TERMINAL_AGENT && agent.command === true) : undefined;
    },
    publish: (tasks, runs) => gateway().applyEffects({ tasks, task_runs: runs }),
    notify: async (notice) => {
      const end = endOf(notice);
      // Neither waits for the other: one that fails leaves the other its own.
      const told = await Promise.allSettled([push?.taskRun(end), inbox?.taskRun(end)]);
      for (const result of told) if (result.status === "rejected") log.error("task_end_not_told", { task: end.task, code: errorCodeForLog(result.reason) });
    },
  });
}

async function opened(gateway: Gateway, as: Principal, op: "session/create" | "session/resume", params: object): Promise<Answer> {
  const { outcome, effects } = await gateway.calls.call(as, op, jsonObject(params));
  await gateway.applyEffects(effects);
  if (!outcome.ok) return { ok: false, error: outcome.error };
  const session = isJsonObject(outcome.value) && isJsonObject(outcome.value.session) ? outcome.value.session.id : undefined;
  return typeof session === "string" ? { ok: true, session } : { ok: false, error: "internal" };
}

async function abp(gateway: Gateway, as: Principal, method: string, params: JsonObject, requestId: string): Promise<Answer> {
  const { reply, effects } = await gateway.callCli(as, method, params, () => true, requestId);
  await gateway.applyEffects(effects);
  if (reply.ok) return { ok: true, session: String(params.session) };
  return { ok: false, error: typeof reply.error.name === "string" ? reply.error.name : "internal" };
}

function endOf({ task, run }: RunNotice): RunEnd {
  return {
    task,
    run: run.id,
    session: run.session_id ?? undefined,
    ok: run.state === "ok",
    reason: run.reason ?? undefined,
    preview: run.summary ?? undefined,
    at: run.finished_at ?? run.created_at,
  };
}
