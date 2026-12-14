// Startup recovery decisions, independent of the host, outbox and Bridge I/O.
import type { SessionSummary } from "@agent-bridge/protocol";

/** Only a successful full listing (including an empty one) can confirm a terminal was lost. */
export function startupDecision(summary: SessionSummary, inventory: ReadonlySet<string>, opened: boolean): "keep" | "close" {
  if (opened || summary.archived_at != null || summary.source !== "terminal") return "keep";
  if (summary.state.presence !== "live" && summary.state.presence !== "starting") return "keep";
  return inventory.has(summary.id) ? "keep" : "close";
}
