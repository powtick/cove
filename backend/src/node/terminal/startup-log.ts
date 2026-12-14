import { errorCodeForLog, type Logger } from "../../shared/log.js";

/** The reconciliation pass and each unfinished session can fail and recover independently. */
export class SessionStartupLog {
  readonly #failures = new Map<string | undefined, string>();

  constructor(private readonly log: Logger) {}

  failed(error: unknown, session?: string): void {
    const event = session === undefined ? "session_startup_reconcile_failed" : "session_startup_close_failed";
    const code = errorCodeForLog(error, event);
    if (this.#failures.get(session) === code) return;
    this.#failures.set(session, code);
    this.log.warn(event, session === undefined ? { code } : { session, code });
  }

  recovered(session?: string): void {
    if (!this.#failures.delete(session)) return;
    if (session === undefined) this.log.info("session_startup_reconcile_recovered");
    else this.log.info("session_startup_close_recovered", { session });
  }
}
