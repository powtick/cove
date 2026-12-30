// A terminal has one host stream, emulator and input queue. Both session IDs address that
// terminal while an agent occupies a managed shell, but only the foreground receives input.

import type { TerminalDisplay } from "@agent-bridge/protocol";
import type { TerminalRecord } from "../terminal-hosts/host.js";
import { activeRecord, type LiveTerminal } from "./attachment.js";
import type { TerminalRecords, TerminalSessionRecord } from "./records.js";
import { type ReattachedTerminal, sameProgram, type TerminalExit, type TerminalSessionCallbacks } from "./session-types.js";

function sameDisplay(a: TerminalDisplay | undefined, b: TerminalDisplay): boolean {
  return a?.fg === b.fg && a.bg === b.bg && a.cursor === b.cursor && a.cell[0] === b.cell[0] && a.cell[1] === b.cell[1];
}

export class TerminalBindings {
  readonly sessions = new Map<string, LiveTerminal>();
  readonly terminals = new Map<string, LiveTerminal>();
  readonly agents = new Map<string, LiveTerminal>();
  readonly #records: TerminalRecords;
  readonly #callbacks: TerminalSessionCallbacks;

  constructor(records: TerminalRecords, callbacks: TerminalSessionCallbacks) {
    this.#records = records;
    this.#callbacks = callbacks;
  }

  track(live: LiveTerminal): void {
    this.sessions.set(live.session, live);
    this.terminals.set(live.record.terminal, live);
    if (live.record.foreground_pid !== undefined) this.agents.set(live.session, live);
  }

  untrack(live: LiveTerminal): void {
    this.sessions.delete(live.session);
    if (this.terminals.get(live.record.terminal) === live) this.terminals.delete(live.record.terminal);
    this.agents.delete(live.session);
  }

  record(session: string): TerminalSessionRecord | undefined {
    const live = this.sessions.get(session);
    if (!live?.alive) return;
    return live.session === session ? live.record : live.foreground;
  }

  /** Shell and foreground agent share one display. Unclaimed terminals follow the node fallback. */
  display(session: string, display: TerminalDisplay): Promise<void> | undefined {
    const live = this.sessions.get(session);
    if (!live?.alive || activeRecord(live).session !== session) return;
    const changed = !sameDisplay(this.#records.lastDisplay, display);
    if (!changed && sameDisplay(live.record.display, display)) return;
    const updated = { ...live.record, display };
    live.record = updated;
    const saved = this.#records.rememberDisplay(updated);
    this.#applyDisplay(live, display);
    if (changed) {
      for (const other of this.terminals.values()) {
        if (other.alive && !other.record.display) this.#applyDisplay(other, display);
      }
    }
    return saved;
  }

  #applyDisplay(live: LiveTerminal, display: TerminalDisplay): void {
    if (sameDisplay(live.display, display)) return;
    live.display = display;
    live.screen.setDisplay(display);
    live.attachment?.display?.(display);
  }

  async bindNative(session: string, native: string): Promise<void> {
    const live = this.sessions.get(session);
    const record = this.record(session);
    if (!live || !record || record.native_id === native) return;
    const updated = { ...record, native_id: native };
    if (live.session === session) live.record = updated;
    else live.foreground = updated;
    await this.#records.upsert(updated);
  }

  share(record: TerminalSessionRecord, host: TerminalRecord): ReattachedTerminal | undefined {
    const live = this.terminals.get(record.terminal);
    if (!live?.alive || live.foreground || live.session !== record.shell_session || live.record.setup || !sameProgram(live.record, host)) return;
    const { screen } = live;
    live.pendingInput.length = 0;
    live.foreground = record;
    this.sessions.set(record.session, live);
    this.agents.set(record.session, live);
    return { session: record.session, record, cols: screen.cols, rows: screen.rows, alive: true, firstScreen: new Uint8Array(), snapshot: screen.frame() };
  }

  /** `tail` replaces the screen's own last lines when the screen missed some. */
  async finish(live: LiveTerminal, tail: TerminalExit["tail"] = (lines) => live.screen.tail(lines)): Promise<void> {
    await live.screen.settled();
    this.untrack(live);
    const closed = this.#callbacks.onExited?.(live.session, { ...(live.record.run === undefined ? {} : { run: live.record.run }), ...live.exit, ...(live.record.command && { command: true }), tail });
    live.exited.resolve(Promise.all([closed, this.releaseForeground(live)]).then(() => undefined));
    await this.#records.remove(live.session);
    live.screen.dispose();
  }

  /** A failed attach can leave both an owner and a foreground record without a stream. */
  async finishUnattached(terminal: string): Promise<void> {
    for (const record of this.#records.list()) {
      if (record.terminal === terminal) await this.#records.remove(record.session);
    }
  }

  async releaseForeground(live: LiveTerminal): Promise<void> {
    const agent = live.foreground;
    if (!agent) return;
    delete live.foreground;
    this.sessions.delete(agent.session);
    this.agents.delete(agent.session);
    live.pendingInput.length = 0;
    if (live.alive) this.#callbacks.onModes?.(live.session, live.screen.modeBytes("existing"));
    const ended = this.#callbacks.onExited?.(agent.session, { ...(agent.run && { run: agent.run }), ...(live.alive && { shellSession: live.session }) });
    await this.#records.remove(agent.session);
    await ended;
    if (!live.alive || live.foreground) return;
    const { screen } = live;
    this.#callbacks.onResized?.(live.session, screen.cols, screen.rows);
    screen.publishFrame();
  }

  detachAll(): void {
    for (const live of this.terminals.values()) {
      live.attachment?.close();
      live.attachment = undefined;
      live.screen.dispose();
    }
    this.sessions.clear();
    this.terminals.clear();
    this.agents.clear();
  }
}
