import { type EventEnvelope, knownEvent, type SessionState, type SubagentInfo } from "@agent-bridge/protocol";
import type { Notice } from "../db/repos/notification-model.js";
import { inputRequest, notificationIdentity } from "./identity.js";
import { noticeOf } from "./notice.js";

type Target = NonNullable<Notice["background"]>;

interface Context {
  state?: SessionState | undefined;
  screenOnly?: boolean;
}

/** Follow ABP ids only. Incomplete or cyclic ancestry never assigns an unrelated root. */
function targetOf(agents: Map<string, SubagentInfo>, task: Target): Target {
  let root: string | undefined = task.task;
  const visited = new Set<string>();
  while (root) {
    if (visited.has(root)) return task;
    visited.add(root);
    const agent = agents.get(root);
    const next = agent?.parent;
    if (!next) return agent && (agent.depth ?? 1) === 1 ? { ...task, root_agent: root } : task;
    root = next;
  }
  return task;
}

/** Task outcomes stay on their own rows. Session state supplies ancestry for pending requests. */
export function pageNotices(domain: string, events: readonly EventEnvelope[], initial: Context = {}): Notice[] {
  return [...noticesInOrder(domain, events, initial)].map(({ notice }) => notice);
}

/** The same, each with the event it is from. */
export function* noticesInOrder(domain: string, events: readonly EventEnvelope[], initial: Context = {}): Generator<{ readonly seq: number; readonly notice: Notice }> {
  let { state, screenOnly } = initial;
  for (const env of events) {
    if (env.event.type === "session_updated") {
      const e = knownEvent(env.event);
      if (e?.type !== "session_updated") continue;
      if (e.patch.capabilities !== undefined) screenOnly = e.patch.capabilities?.["interaction.permission@1"]?.subagent_source === "screen_only";
      if (e.patch.state) state = e.patch.state;
      continue;
    }
    const n = noticeOf(domain, env, notificationIdentity, inputRequest);
    if (!n) continue;
    if (n.background) {
      n.background = targetOf(new Map(state?.subagents?.map((a) => [a.id, a])), n.background);
    } else if (!n.closed && n.interaction_kind === "permission" && screenOnly && mayBeChild(state)) {
      // A screen-only permission stays on the main conversation, without guessing who asked.
      continue;
    }
    yield { seq: env.seq, notice: n };
  }
}

function mayBeChild(state: SessionState | undefined) {
  return state?.subagents?.some((a) => a.status === "running") || state?.background?.tasks?.some((t) => t.kind === "subagent");
}
