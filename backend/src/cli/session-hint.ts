// What an agent is told as its session begins, through its own SessionStart hook: that Cove is there, and where to
// read how to use it (docs/architecture/agent-comms.md). One sentence: the skill itself is long, and is read when it
// is needed. Pure.
import { isJsonObject, type JsonObject, parseJson } from "@agent-bridge/protocol";

export const SESSION_HINT =
  "This session runs in Cove. The `cove` skill covers delegating work to sessions on any device or worktree, messaging other sessions and reading their results, and scheduling automations.";

/** A session that is resumed or forked has read it already. After a compaction it may be gone. */
const BEGINNINGS = new Set(["startup", "clear", "compact"]);

const added = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: SESSION_HINT } };

const ANSWERS: Readonly<Record<string, (event: JsonObject) => JsonObject | undefined>> = {
  "claude-code": (event) => (begins(event) ? added : undefined),
  codex: (event) => (begins(event) ? added : undefined),
  // It fires for a new session only. Any other field makes agy drop the whole answer.
  agy: (event) => (event.source === "resume" ? undefined : { injectSteps: [{ systemMessage: { systemMessage: SESSION_HINT } }] }),
};

function begins({ source }: JsonObject): boolean {
  return typeof source === "string" && BEGINNINGS.has(source);
}

/** What the hook answers when the session `event` is about has just begun; `undefined` leaves the agent as it is. */
export function sessionHint(agent: string, event: string, body: string): string | undefined {
  if (event !== "SessionStart") return undefined;
  const parsed = parseJson(body);
  const answer = parsed.ok && isJsonObject(parsed.value) ? ANSWERS[agent]?.(parsed.value) : undefined;
  return answer && JSON.stringify(answer);
}
