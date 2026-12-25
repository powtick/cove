// What a run came to (docs/architecture/schedules.md §3), read from its session: how the turn ended, or how the
// session did. Pure.
import type { PendingInput, SessionSummary, Turn } from "@agent-bridge/protocol";

import type { RunResult } from "../db/repos/task-runs.js";
import { preview } from "../sessions/reply.js";

export interface Settled extends RunResult {
  /** The session's own notification tells how this turn ended; anything else the run has to tell itself. */
  readonly told?: boolean;
}

/** How the run's turn ended; `undefined` while it goes on. `superseded`: the agent is on a later turn. */
export function turnResult(turn: Turn, superseded: boolean): Settled | undefined {
  if (turn.status === "completed") return { state: "ok", told: true };
  if (turn.stop_reason === "cancelled") return { state: "stopped", reason: "interrupted" };
  if (turn.status === "failed" || (turn.status === "interrupted" && (turn.error || turn.stop_reason === "error"))) {
    return { state: "failed", reason: "session_error", summary: preview(turn.error?.message), told: true };
  }
  if (turn.status === "interrupted") return { state: "stopped", reason: "interrupted" };
  // Nothing says how it ended. An interrupt, or the agent taking up something else, says that it did.
  if (turn.ended_at !== undefined && (turn.interrupt || superseded)) return { state: "stopped", reason: "interrupted" };
  return undefined;
}

/** How the session's end ends the run; `undefined` while the session goes on. */
export function exitResult(session: Pick<SessionSummary, "state" | "close" | "exit">, command: boolean): Settled | undefined {
  if (session.state.presence !== "exited") return undefined;
  const { code, last_line } = session.exit ?? {};
  const shown = { summary: preview(last_line), exit_code: code };
  if (command && code === 0) return { state: "ok", ...shown };
  if (session.close) return { state: "stopped", reason: "session_closed" };
  return command ? { state: "failed", reason: "command_failed", ...shown } : { state: "failed", reason: "session_closed" };
}

/** A message that never reached the agent ends its run; `undefined` while it still can. */
export function inputResult(input: PendingInput): Settled | undefined {
  if (input.state === "failed") return { state: "failed", reason: "session_error", summary: preview(input.error?.message) };
  if (input.state === "cancelled") return { state: "stopped", reason: "cancelled" };
  return undefined;
}
