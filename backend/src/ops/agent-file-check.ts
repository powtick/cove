import type { AgentFileStatus } from "../shared/schemas/device.js";

/** The same rows appear in human-readable and JSON doctor output. */
export function agentFileCheck(file: AgentFileStatus) {
  return { scope: "node", name: file.kind + "/" + file.agent, ok: ["ok", "repaired", "skipped"].includes(file.state), reason: [file.state, file.reason].filter(Boolean).join(" • ") };
}
