// Extra context travels through native hooks and never becomes part of the submitted message.
import { isJsonObject, parseJson } from "@agent-bridge/protocol";

export const SESSION_HINT =
  "This session runs in Cove. The `cove` skill covers delegating work to sessions on any device or worktree, messaging other sessions and reading their results, and scheduling automations.";

const BEGINNINGS = new Set(["startup", "clear", "compact"]);
const context = (event: string, text: string) => ({ hookSpecificOutput: { hookEventName: event, additionalContext: text } });
const steps = (_event: string, text: string) => ({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
const ANSWERS: Readonly<Record<string, { prompt: string; format: typeof context | typeof steps; implicitStart?: boolean }>> = {
  "claude-code": { prompt: "UserPromptSubmit", format: context },
  codex: { prompt: "UserPromptSubmit", format: context },
  agy: { prompt: "PreInvocation", format: steps, implicitStart: true },
};

export function sessionHint(agent: string, event: string, body: string, topic?: string): string | undefined {
  const spec = ANSWERS[agent];
  const parsed = parseJson(body);
  if (!spec || !parsed.ok || !isJsonObject(parsed.value)) return undefined;
  const { source, role, agent_id } = parsed.value;
  if (role === "subagent" || agent_id) return undefined;
  if (event === spec.prompt) return topic ? JSON.stringify(spec.format(event, topic)) : undefined;
  if (event !== "SessionStart") return undefined;
  const begins = spec.implicitStart ? source !== "resume" : typeof source === "string" && BEGINNINGS.has(source);
  const text = begins ? [SESSION_HINT, topic].filter(Boolean).join(" ") : topic;
  return text ? JSON.stringify(spec.format(event, text)) : undefined;
}
