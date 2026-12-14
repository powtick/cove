import type { AgentMessageParams, BackgroundStopParams, BackgroundTask, CommandParams, Session } from "@agent-bridge/protocol";

import { abpError } from "./front.js";

/** A sub-agent may have finished and still be addressable. Only an exact id identifies it. */
export function checkAgentMessage(session: Session, id: string): void {
  const agent = session.state.subagents?.find((a) => a.id === id);
  if (!agent) throw abpError("unknown_subagent", "no such sub-agent in this session");
  const params = session.capabilities["session.agent_message@1"] as AgentMessageParams;
  if (agent.status === "running" && params.while_running !== "queue") throw abpError("not_idle", "the sub-agent cannot queue a message");
}

/** Check the exact scope before offering an adapter any opportunity to write. */
export function stopTarget(session: Session, request: CommandParams<"session/background_stop">): { task: BackgroundTask } | { all: true } {
  const params = session.capabilities["session.background_stop@1"] as BackgroundStopParams;
  if (request.all) {
    if (!params.stop_all) throw abpError("capability_missing", "cannot stop all background commands", { capability: "session.background_stop@1" });
    return { all: true };
  }

  const { background, subagents } = session.state;
  const task = background?.tasks?.find((t) => t.id === request.task);
  if (task) {
    if (task.stoppable && params.per_task.some((kind) => kind === task.kind)) return { task };
  } else {
    const agent = subagents?.find((a) => a.id === request.task);
    if (agent?.status === "running" && params.per_task.includes("subagent")) return { task: { id: agent.id, kind: "subagent", status: "running" } };
    if (!agent && !background?.ended?.some((t) => t.id === request.task)) throw abpError("unknown_task", "no such task in this session");
  }
  throw abpError("task_not_stoppable", "the task has ended or cannot be stopped individually");
}
