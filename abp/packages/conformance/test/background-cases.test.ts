import { expect, test } from "bun:test";
import { type CapabilityDeclaration, defineAgent } from "@agent-bridge/adapter";
import echo from "@agent-bridge/adapter-echo";
import { type BackgroundTask, EPOCH, type KnownEvent, type KnownItemBody, type SessionState, type SubagentInfo, type Turn } from "@agent-bridge/protocol";

import { type AgentScript, capabilityCases, echoScript } from "../src/index.js";

const turn: Turn = { id: "t", pos: 0, status: "running", started_at: EPOCH, initiator: { kind: "user" } };

function add(id: string, body: KnownItemBody, parent?: string, turnId = turn.id): KnownEvent {
  return {
    type: "item_added",
    item: {
      id,
      body,
      ...(parent && { parent }),
      turn: turnId,
      rev: 1,
      pos: 0,
      created_at: EPOCH,
      final: true,
      actor: { kind: body.type === "background_event" ? "system" : body.type === "user_message" ? "user" : "agent" },
      fallback: id,
      source: { decoder: "test", decoder_version: "1", channel: "hook" },
    },
  };
}

function tool(id: string, subagent?: SubagentInfo, parent?: string) {
  return add(id, { type: "tool_call", call_id: id, name: id, title: id, kind: subagent ? "task" : "shell", input: null, status: "completed", ...(subagent && { subagent }) }, parent);
}

function state(tasks: BackgroundTask[], ended: BackgroundTask[] = [], subagents: SubagentInfo[] = []): KnownEvent {
  const state: SessionState = { presence: "live", since: EPOCH, activity: "idle", fresh: true, background: { tasks, count: tasks.length, ended }, subagents };
  return { type: "session_updated", patch: { state } };
}

const cards = {
  "status.background@1": { requires: ["terminal.read"] },
  "item.subagent@1": { requires: ["terminal.read"] },
  "item.monitor@1": { requires: ["terminal.read"] },
  "item.schedule@1": { requires: ["terminal.read"] },
  "session.background_wake@1": { requires: ["terminal.read"] },
  "session.background_stop@1": { requires: ["input:background_stop"], params: { per_task: ["shell", "subagent", "monitor", "schedule"], stop_all: true } },
  "session.agent_message@1": { requires: ["input:agent_message"], params: { while_running: "queue" } },
} satisfies Record<string, CapabilityDeclaration>;

// Run each declared suite with a synthetic script to exercise its assertions.
function scriptFor(fault?: "wrong task" | "wrong depth" | "wrong parent" | "wrong wake task" | "wrong wake kind" | "extra stop" | "unrelated message"): AgentScript {
  const pending: KnownEvent[] = [];
  let target: string | undefined;
  let text: string | undefined;
  const terminal = echo.forms.terminal!;
  const agent = defineAgent({
    ...echo,
    capabilities: { ...echo.capabilities, ...cards },
    forms: {
      terminal: {
        ...terminal,
        decoder: () => ({ version: "1", decode: () => ({ events: pending.splice(0) }) }),
        input: {
          ...terminal.input,
          agent_message: (_, request) => ({
            step: () => {
              text = request.text;
              target = request.agent;
              return { type: "done", value: { state: "queued" } };
            },
          }),
          background_stop: (_, request) => ({
            step: () => {
              target = "task" in request ? request.task.id : "all";
              return { type: "done" };
            },
          }),
        },
      },
    },
  });
  return {
    agent,
    start: echoScript.start,
    midTurnDelivery: true,
    async background(world, session, scenario, phase, message) {
      const start = phase === "start";
      const a: BackgroundTask = { id: "a", kind: "shell", status: "running", command: "first", tool_call: "tool1", stoppable: true };
      const b: BackgroundTask = { id: "b", kind: "shell", tool_call: "tool2", stoppable: true };
      const outer: SubagentInfo = { id: "outer", name: "same", status: "running" };
      const inner: SubagentInfo = { id: "inner", name: "same", status: "running", parent: fault === "wrong parent" ? "lost" : outer.id, ...(fault === "wrong depth" && { depth: 1 }) };
      if (start) pending.push({ type: "turn_started", turn });
      if (scenario === "background-multiple") {
        if (start) pending.push(tool("tool1"), tool("tool2"), state([a, b]));
        else
          pending.push(
            state(
              [],
              [a, b].map((t) => ({ ...t, status: "completed", exit_code: 0, id: fault === "wrong task" ? "lost" : t.id })),
            ),
          );
      } else if (scenario === "subagent-nested") {
        if (start) pending.push(tool("p", outer), tool("c", inner, "p"), tool("leaf", undefined, "c"), state([], [], [outer, inner]));
        else
          pending.push(
            state(
              [],
              [],
              [outer, inner].map((c) => ({ ...c, status: "completed" })),
            ),
          );
      } else if (scenario === "subagent-message") {
        if (start) pending.push(tool("p", outer), state([], [], [outer]));
        else if (target === outer.id && text && text === message) pending.push(add("message", { type: "user_message", text, origin: "terminal" }, fault === "unrelated message" ? undefined : "p"));
      } else if (scenario.startsWith("background-wake")) {
        if (start) pending.push(state([a]));
        else {
          const wake = { kind: fault === "wrong wake kind" ? "monitor" : "background", ...(fault === "wrong wake task" && { task: "b" }) };
          const idle = scenario === "background-wake";
          if (idle) pending.push({ type: "turn_updated", turn: { ...turn, status: "completed" } }, { type: "turn_started", turn: { ...turn, id: "wake", initiator: { kind: "system" }, wake } });
          pending.push(add("e", { type: "background_event", kind: "background", task: "a", text: "done" }, undefined, idle ? "wake" : turn.id));
        }
      } else if (scenario === "monitor-expire") {
        const monitor: BackgroundTask = { id: "m", kind: "monitor" };
        if (start) pending.push(state([monitor]));
        else {
          for (const seq of [1, 2]) pending.push(add(String(seq), { type: "background_event", kind: "monitor", task: "m", text: String(seq), seq }));
          pending.push(state([], [{ ...monitor, status: "completed", events: 2, last_event_at: EPOCH, last_event_text: "2" }]));
        }
      } else if (scenario === "schedule-timer" || scenario === "schedule-cron") {
        const cron = scenario === "schedule-cron";
        const schedule: BackgroundTask = { id: "s", kind: "schedule", prompt: "scheduled", ...(cron ? { mode: "cron", cron: "* * * * *" } : { mode: "once" }) };
        if (start) pending.push(state([schedule]));
        else {
          if (!cron) pending.push(add("e", { type: "background_event", kind: "schedule", task: "s", text: "scheduled" }));
          pending.push(state([], [{ ...schedule, status: cron ? "cancelled" : "completed" }]));
        }
      } else {
        const kind = scenario.startsWith("background-") ? "shell" : scenario.split("-")[0]!;
        const tasks = [{ ...a, kind }, b];
        if (start) pending.push(state(tasks));
        else {
          const affected = (t: BackgroundTask) => target === "all" || target === t.id || fault === "extra stop";
          pending.push(
            state(
              tasks.filter((t) => !affected(t)),
              tasks.filter(affected).map((t) => ({ ...t, status: "cancelled" })),
            ),
          );
        }
      }
      await world.hook("echo", { event: "SessionStart", session_id: `n-${session}` }, session);
    },
  };
}

for (const c of capabilityCases(scriptFor()).filter((c) => Object.hasOwn(cards, c.card))) {
  test(c.title, async () => {
    expect(c.skip).toBeUndefined();
    await c.run();
  });
}

for (const [card, fault, reason] of [
  ["status.background@1", "wrong task", "no terminal observation"],
  ["item.subagent@1", "wrong depth", "nested child depth"],
  ["item.subagent@1", "wrong parent", "missing the direct parent"],
  ["session.background_wake@1", "wrong wake task", "same originating task"],
  ["session.background_wake@1", "wrong wake kind", "same wake kind"],
  ["session.background_stop@1", "extra stop", "stop widened"],
  ["session.agent_message@1", "unrelated message", "absent from targeted child"],
] as const) {
  test(`${card} detects ${fault}`, async () => {
    const c = capabilityCases(scriptFor(fault)).find((c) => c.card === card)!;
    await expect(c.run()).rejects.toThrow(reason);
  });
}
