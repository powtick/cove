import { isDeepStrictEqual } from "node:util";
import type { Bridge, SessionSpec } from "@agent-bridge/bridge";
import type { ReattachedTerminal, SessionTerminals } from "./sessions.js";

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

/** During registration the emulator may have started a new frame or already delivered a complete one. */
export async function sendTerminalFrame(bridge: Bridge, terminals: SessionTerminals, terminal: string | ReattachedTerminal): Promise<void> {
  const session = typeof terminal === "string" ? terminal : terminal.session;
  const snapshot = typeof terminal === "string" || terminal.alive ? terminals.snapshot(session) : terminal.snapshot;
  if (snapshot && !isDeepStrictEqual(snapshot, bridge.engine.lastScreen(session))) await bridge.onScreen(session, snapshot);
}
