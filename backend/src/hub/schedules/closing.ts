// Closing the session of a run that succeeded (docs/architecture/schedules.md §3). It is looked at every minute, so a
// hub that stopped in between goes on where it was.
import type { JsonObject, SessionSummary } from "@agent-bridge/protocol";

import type { SqlDatabase } from "../../platform/db.js";
import type { Clock } from "../../shared/clock.js";
import { TASK_CLOSE_AFTER_MS } from "../../shared/constants.js";
import { errorCodeForLog, type Logger } from "../../shared/log.js";
import { type SessionUse, sessionUse } from "../db/repos/task-facts.js";
import * as runs from "../db/repos/task-runs.js";
import type { Principal } from "../gateway/policy/index.js";
import { jsonObject } from "../handlers/context.js";
import { sessionSummary } from "../sessions/model.js";
import type { Answer } from "./launch.js";

export interface ClosePorts {
  readonly db: SqlDatabase;
  readonly clock: Clock;
  readonly log: Logger;
  /** ABP `session/close`. */
  readonly close: (as: Principal, params: JsonObject) => Promise<Answer>;
}

/** Nothing is left to close, or somebody else goes on with the session. */
const OVER: ReadonlySet<string> = new Set(["archived", "not_live", "not_found", "unknown_session"]);

/** Whether a finished run's session is closed now, later, or not at all. Pure. */
export function closable(session: SessionSummary | undefined, use: SessionUse): "now" | "later" | "never" {
  if (session === undefined || session.state.presence === "exited" || use.archived || use.taken) return "never";
  const { activity, background } = session.state;
  const working = activity !== "idle" || (background?.count ?? background?.tasks?.length ?? 0) > 0;
  return working || session.pending_inputs > 0 || session.pending_interactions > 0 || use.awaited ? "later" : "now";
}

export class Closer {
  readonly #ports: ClosePorts;
  readonly #busy = new Set<string>();

  constructor(ports: ClosePorts) {
    this.#ports = ports;
  }

  async sweep(): Promise<void> {
    const { db, clock } = this.#ports;
    const due = await runs.closingRuns(db, new Date(clock.now().getTime() - TASK_CLOSE_AFTER_MS));
    await Promise.all(due.filter((run) => !this.#busy.has(run.id)).map((run) => this.#look(run)));
  }

  async #look(run: runs.RunRow): Promise<void> {
    const { db, log } = this.#ports;
    this.#busy.add(run.id);
    try {
      if (await this.#over(run)) await runs.closed(db, run.id);
    } catch (error) {
      log.error("task_close_failed", { task: run.task_id, run: run.id, code: errorCodeForLog(error) });
    } finally {
      this.#busy.delete(run.id);
    }
  }

  async #over(run: runs.RunRow): Promise<boolean> {
    const { db, close } = this.#ports;
    const { session_id: session } = run;
    if (session === null) return true;
    const when = closable(await sessionSummary(db, session), await sessionUse(db, { ...run, session_id: session }));
    if (when !== "now") return when === "never";
    const as: Principal = { kind: "task", task: run.task_id, run: run.id };
    const answer = await close(as, jsonObject({ session, mode: "terminate", idempotency_key: `${run.id}/close` }));
    // A device out of reach is asked again.
    return answer.ok || OVER.has(answer.error);
  }
}
