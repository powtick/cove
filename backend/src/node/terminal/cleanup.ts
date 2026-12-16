import { errorCodeForLog, type Logger } from "../../shared/log.js";
import { TERMINAL_SESSION_LABEL, type TerminalHost, type TerminalRecord } from "../terminal-hosts/host.js";
import type { TerminalBindings } from "./bindings.js";
import type { TerminalSessionRecord } from "./records.js";
import { missingKeepPid, pendingKeepRecovery, sameProgram } from "./session-types.js";

/** Ending a program and discarding its finished terminal are separate host operations. */
export class TerminalCleanup {
  constructor(
    private readonly host: TerminalHost,
    private readonly bindings: TerminalBindings,
    private readonly log: Logger,
  ) {}

  async #current(terminal: string): Promise<TerminalRecord | undefined> {
    if (this.host.inspect) return this.host.inspect(terminal);
    return (await this.host.list({ all: true })).find((item) => item.terminal === terminal);
  }

  async end(record: TerminalSessionRecord): Promise<boolean> {
    const { terminal, session } = record;
    try {
      // A close can race the restart event that tells the node about a recovery shell.
      const current = await this.#current(terminal);
      if (!current) return true;
      if (pendingKeepRecovery(current)) return false;
      if (!sameProgram(record, current)) return true;
      if (current.labels[TERMINAL_SESSION_LABEL] !== session || missingKeepPid(current, record.pid)) return false;
      await this.host.end(terminal);
      return true;
    } catch (error) {
      this.log.warn("terminal_end_failed", { terminal, session, code: errorCodeForLog(error, "terminal_end_failed") });
      return false;
    }
  }

  /** The archive check verified the program. Only attached terminals have an exit handler. */
  async endArchived(session: string, current: TerminalRecord): Promise<void> {
    const attached = this.bindings.terminals.has(current.terminal);
    await this.host.end(current.terminal);
    if (attached) return;
    await this.bindings.finishUnattached(current.terminal);
    await this.removeFinished({ session, terminal: current.terminal, ...(current.pid === undefined ? {} : { pid: current.pid }) });
  }

  /** A stream can end on loss or replacement. Only a finished terminal with the original identity can go. */
  async removeFinished(record: TerminalSessionRecord, listed?: TerminalRecord): Promise<void> {
    if (record.foreground_pid !== undefined || record.shell_session) return;
    const { terminal, session, pid } = record;
    try {
      const current = listed ?? (await this.#current(terminal));
      if (current?.state !== "finished" || current.terminal !== terminal || current.labels[TERMINAL_SESSION_LABEL] !== session) return;
      if (pid !== undefined && current.pid !== undefined && current.pid !== pid) return;
      if (pendingKeepRecovery(current)) return;
      await this.host.removeFinished(terminal);
    } catch (error) {
      this.log.warn("terminal_remove_failed", { terminal, session, code: errorCodeForLog(error, "terminal_remove_failed") });
    }
  }

  /** Use the full list: a resumed session can have several finished terminals with the same label. */
  async sweep(listed: readonly TerminalRecord[], live: ReadonlySet<string>, original: readonly TerminalSessionRecord[], remaining: readonly TerminalSessionRecord[]): Promise<void> {
    const tracked = new Set(remaining.map((record) => record.terminal));
    const owners = new Map(original.filter((record) => !record.shell_session).map((record) => [record.terminal, record]));
    for (const current of listed) {
      const session = current.labels[TERMINAL_SESSION_LABEL];
      if (!session || current.state !== "finished" || live.has(session) || this.bindings.sessions.has(session) || tracked.has(current.terminal)) continue;
      // Reattachment may already have removed it. Recheck a saved address against its original identity.
      const owner = owners.get(current.terminal);
      if (owner) await this.removeFinished(owner);
      else await this.removeFinished({ session, terminal: current.terminal }, current);
    }
  }
}
