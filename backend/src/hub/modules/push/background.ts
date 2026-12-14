import { type BackgroundTask, type EventEnvelope, knownEvent, type SessionState, type SubagentInfo } from "@agent-bridge/protocol";
import { taskFailed } from "../../../ops/background.js";
import type { Notice } from "../../db/repos/notification-model.js";
import { backgroundRequest, notificationIdentity } from "./identity.js";
import { noticeOf, preview } from "./policy.js";

type Target = NonNullable<Notice["background"]>;

interface Context {
  state?: SessionState | undefined;
  screenOnly?: boolean;
}

/** Follow ABP ids only. Incomplete or cyclic ancestry never assigns an unrelated root. */
function targetOf(agents: Map<string, SubagentInfo>, task: Target, parent?: string): Target {
  let root = task.kind === "subagent" ? task.task : parent;
  const visited = new Set<string>();
  while (root) {
    if (visited.has(root)) return task;
    visited.add(root);
    const agent = agents.get(root);
    const next = agent?.parent ?? (root === task.task ? parent : undefined);
    if (!next) return agent && (agent.depth ?? 1) === 1 ? { ...task, root_agent: root } : task;
    root = next;
  }
  return task;
}

function title(task: BackgroundTask, agent: SubagentInfo | undefined) {
  if (task.kind === "subagent") return agent?.name || agent?.type || task.label || "Agent";
  if (task.kind === "schedule") return task.label || task.prompt?.split("\n", 1)[0] || "Schedule";
  return task.label || task.description || task.command || (task.kind === "monitor" ? "Monitor" : "Task");
}

function collectFailures(domain: string, session: string, state: SessionState, notices: Map<string, Notice>) {
  const failed = new Map<string, BackgroundTask>();
  for (const task of state.background?.ended ?? []) {
    if (taskFailed(task)) failed.set(task.id, task);
  }
  for (const agent of state.subagents ?? []) {
    if (agent.status === "failed" && !failed.has(agent.id)) failed.set(agent.id, { id: agent.id, kind: "subagent" });
  }
  if (!failed.size) return;
  const agents = new Map(state.subagents?.map((a) => [a.id, a]));
  for (const task of failed.values()) {
    const agent = task.kind === "subagent" ? agents.get(task.id) : undefined;
    const request = backgroundRequest(task.id, agent?.started_at ?? task.started_at ?? agent?.ended_at ?? task.ended_at);
    if (notices.has(request)) continue;
    const location = { domain, session, request, occurrence: "failed" };
    notices.set(request, {
      ...location,
      ...notificationIdentity(location, "error"),
      kind: "error",
      background: targetOf(agents, { task: task.id, kind: task.kind }, task.parent),
      event_at: agent?.ended_at ?? task.ended_at ?? agent?.last_activity_at ?? state.since,
      revision: 1,
      closed: false,
      preview: preview(title(task, agent)),
    });
  }
}

/** One state event can close several tasks. Each failure keeps a single identity across later snapshots. */
export function pageNotices(domain: string, events: readonly EventEnvelope[], initial: Context = {}): Notice[] {
  let { state, screenOnly } = initial;
  const notices: Notice[] = [];
  const failures = new Map<string, Notice>();
  for (const env of events) {
    if (env.event.type === "session_updated") {
      const e = knownEvent(env.event);
      if (e?.type !== "session_updated") continue;
      if (e.patch.capabilities !== undefined) screenOnly = e.patch.capabilities?.["interaction.permission@1"]?.subagent_source === "screen_only";
      if (e.patch.state) {
        state = e.patch.state;
        collectFailures(domain, env.session, state, failures);
      }
      continue;
    }
    const n = noticeOf(domain, env, notificationIdentity);
    if (!n) continue;
    if (n.background) {
      n.background = targetOf(new Map(state?.subagents?.map((a) => [a.id, a])), n.background);
    } else if (!n.closed && n.interaction_kind === "permission" && screenOnly && mayBeChild(state)) {
      // A screen-only permission stays on the main conversation, without guessing who asked.
      continue;
    }
    notices.push(n);
  }
  return [...notices, ...failures.values()];
}

function mayBeChild(state: SessionState | undefined) {
  return state?.subagents?.some((a) => a.status === "running") || state?.background?.tasks?.some((t) => t.kind === "subagent");
}
