import type { Bridge, SessionSpec } from "@agent-bridge/bridge";
import type { SessionTerminals } from "./sessions.js";

/**
 * openSession registers the terminal synchronously, then loads history. Queue its current modes
 * in that same turn, before any live output or screen can overtake them during the load.
 */
export async function openTerminalSession(bridge: Bridge, terminals: SessionTerminals, spec: SessionSpec): Promise<void> {
  const opening = bridge.openSession(spec);
  const modes = terminals.modeBytes(spec.id);
  if (!modes?.length || !bridge.engine.session(spec.id)) return opening;
  await Promise.all([opening, bridge.onTerminalOutput(spec.id, modes)]);
}
