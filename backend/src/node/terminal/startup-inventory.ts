import { PAGE_MAX_LIMIT } from "../../shared/constants.js";
import { TERMINAL_SESSION_LABEL, type TerminalHost, type TerminalRecord } from "../terminal-hosts/host.js";
import type { TerminalSessionRecord } from "./records.js";
import { sameProgram } from "./session-types.js";

/** One full host listing. Only terminals the node started carry their own session label. */
export class StartupInventory {
  readonly live = new Set<string>();
  readonly #labelled = new Map<string, TerminalRecord>();

  constructor(
    private readonly host: TerminalHost,
    records: readonly TerminalSessionRecord[],
    found: ReadonlyMap<string, TerminalRecord>,
  ) {
    const local = new Map(records.map((record) => [record.session, record]));
    for (const [session, terminal] of found) {
      if (terminal.state !== "live") continue;
      this.live.add(session);
      if (terminal.labels[TERMINAL_SESSION_LABEL] !== session) continue;
      // In-place recovery shells keep both the label and the address. Without a recorded pid we
      // cannot establish that a kept terminal is still running the original program.
      const record = local.get(session);
      if (terminal.keep && (record?.pid === undefined || terminal.pid === undefined)) continue;
      if (record && !sameProgram(record, terminal)) continue;
      this.#labelled.set(session, terminal);
    }
  }

  /** The node can share a host with other nodes. Only an explicit archive for this device permits ending a program. */
  async endArchived(lookup: (sessions: string[]) => Promise<string[]>): Promise<void> {
    const sessions = [...this.#labelled.keys()];
    for (let i = 0; i < sessions.length; i += PAGE_MAX_LIMIT) {
      const page = sessions.slice(i, i + PAGE_MAX_LIMIT);
      const archived = new Set(await lookup(page));
      if (archived.size > 0) await this.#endMatching(archived);
      for (const session of page) this.#labelled.delete(session);
    }
  }

  /** A resume or a host restart may have replaced the terminal while the hub was answering. */
  async #endMatching(archived: ReadonlySet<string>): Promise<void> {
    for (const current of await this.host.list()) {
      const session = current.labels[TERMINAL_SESSION_LABEL];
      if (!session || !archived.has(session) || current.state !== "live") continue;
      const original = this.#labelled.get(session);
      if (!original || original.terminal !== current.terminal || original.pid !== current.pid) continue;
      if (current.keep && (current.pid === undefined || current.reason === "signaled" || !original.keep)) continue;
      await this.host.end(current.terminal);
    }
  }
}
