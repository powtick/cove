// SessionStart refreshes the hint after a clear or compaction. A newly designated main
// conversation learns its role on its next prompt, without modifying its transcript.
import { isJsonObject, parseJson } from "@agent-bridge/protocol";
import type { ControlLink } from "../hub-link/control.js";

export class TopicHints {
  readonly #sent = new Map<string, string>();
  constructor(private readonly control: Pick<ControlLink, "requestCliCall">) {}
  async forHook(session: string, event: string, body: string) {
    if (!["PostCompact", "SessionStart", "UserPromptSubmit", "PreInvocation"].includes(event)) return undefined;
    const parsed = parseJson(body);
    if (!parsed.ok || !isJsonObject(parsed.value) || parsed.value.role === "subagent" || parsed.value.agent_id) return undefined;
    if (event === "PostCompact") {
      this.#sent.delete(session);
      return undefined;
    }
    if (event === "PreInvocation" && parsed.value.invocationNum !== 0) return undefined;
    const result = await this.control.requestCliCall({ identity: { kind: "session", session }, op: "topic/hint", params: {} }).catch(() => undefined);
    if (!isJsonObject(result)) return undefined;
    const hint = result.hint;
    if (typeof hint !== "string") {
      this.#sent.delete(session);
      return undefined;
    }
    if (event !== "SessionStart" && this.#sent.get(session) === hint) return undefined;
    this.#sent.set(session, hint);
    return hint;
  }
}
