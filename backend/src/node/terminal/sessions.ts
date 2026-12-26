// The node's terminal layer (docs/architecture/terminals.md §4–§5): one headless xterm.js per terminal,
// fed by the terminal host's stream; the host's queries it already answered never reach us, the rest are
// answered here; input is queued per terminal and written to the host in order. Implements ABP `Terminals`.
import type { TerminalQuirks } from "@agent-bridge/adapter";
import type { Terminals } from "@agent-bridge/bridge";
import type { TerminalDisplay } from "@agent-bridge/protocol";
import type { ScreenSnapshot } from "@agent-bridge/term";

import type { Scheduler } from "../../platform/clock.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../shared/log.js";
import type { TerminalHost, TerminalHostEvent, TerminalRecord } from "../terminal-hosts/host.js";
import { activeRecord, attachAndPaint, type LiveTerminal, liveTerminal, writeInput } from "./attachment.js";
import { TerminalBindings } from "./bindings.js";
import { TerminalCleanup } from "./cleanup.js";
import { NodeTerminal } from "./emulator.js";
import { endForeground } from "./foreground.js";
import type { TerminalRecords, TerminalSessionRecord } from "./records.js";
import {
  beforeAttachExit,
  commandFor,
  deadTerminal,
  type ExitFacts,
  exitInfo,
  isGone,
  mergeExit,
  type ReattachedTerminal,
  recordFor,
  type SessionTerminalsOptions,
  type StartedTerminal,
  type StartTerminalParams,
  sameProgram,
  type TerminalSessionCallbacks,
  terminalsBySession,
} from "./session-types.js";
import { StartupInventory } from "./startup-inventory.js";

// The terminal layer's public shape stays importable from here; the types live in session-types.
export type { ReattachedTerminal, SessionTerminalsOptions, StartedTerminal, StartTerminalParams, TerminalExit, TerminalSessionCallbacks } from "./session-types.js";
export { exitReason, sessionExit } from "./session-types.js";

export class SessionTerminals implements Terminals {
  readonly #records: TerminalRecords;
  readonly #host: TerminalHost;
  readonly #scheduler: Scheduler;
  readonly #ending = new Map<string, Promise<boolean>>();
  readonly #callbacks: TerminalSessionCallbacks;
  readonly #log: Logger;
  readonly #bindings: TerminalBindings;
  readonly #cleanup: TerminalCleanup;
  readonly #orphans = new Set<string>();
  readonly #unsubscribe: () => void;
  #startupInventory: StartupInventory | undefined;
  #inventoryFailure: string | undefined;
  #pending: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(options: SessionTerminalsOptions) {
    this.#records = options.records;
    this.#host = options.host;
    this.#scheduler = options.scheduler;
    this.#callbacks = options.callbacks ?? {};
    this.#bindings = new TerminalBindings(options.records, this.#callbacks);
    this.#log = options.log ?? noopLogger;
    this.#cleanup = new TerminalCleanup(this.#host, this.#bindings, this.#log);
    this.#unsubscribe = options.host.onEvent((event) => this.#onHostEvent(event));
  }

  /** Loads the records of the terminals this node started before a restart. */
  static async open(options: SessionTerminalsOptions): Promise<SessionTerminals> {
    await options.records.load();
    return new SessionTerminals(options);
  }

  get capabilities() {
    return this.#host.capabilities;
  }

  /** The agent in a currently running terminal on this node. */
  liveAgent(session: string): string | undefined {
    return this.record(session)?.agent;
  }

  record(session: string): TerminalSessionRecord | undefined {
    return this.#bindings.record(session);
  }

  /** The sessions whose terminals this node still has a record for. */
  recordedSessions(): string[] {
    return this.#records.list().map((record) => record.session);
  }

  /** The first successful full host listing: live session labels and the labelled terminals the archive check may end. */
  get startupInventory(): StartupInventory | undefined {
    return this.#startupInventory;
  }

  /** Starts a program in a new host terminal and attaches to it. */
  async start(params: StartTerminalParams): Promise<StartedTerminal> {
    const hostRecord = await this.#host.start(commandFor(params, this.#records.lastDisplay));
    const record = recordFor(params, hostRecord);
    if (hostRecord.state !== "live") {
      const left = await this.#cleanup.left(record, hostRecord);
      await this.#cleanup.removeFinished(record, hostRecord);
      return beforeAttachExit(params, hostRecord, left, this.#callbacks.onOutput);
    }
    const live = liveTerminal(record, hostRecord, this.#records.lastDisplay);
    const { screen } = live;
    this.#bindings.track(live);
    try {
      const { firstScreen } = await this.#attachAndPaint(live, screen);
      if (firstScreen.length > 0) this.#callbacks.onOutput?.(params.session, firstScreen, screen.snapshot());
      await this.#records.upsert(live.record);
      return { ...(hostRecord.pid === undefined ? {} : { pid: hostRecord.pid }), cols: screen.cols, rows: screen.rows, alive: true, firstScreen, snapshot: screen.snapshot() };
    } catch (error) {
      this.#bindings.untrack(live);
      screen.dispose();
      if (!isGone(error)) {
        // The program may already be running in the host; do not leave it without an owner.
        if (await this.#cleanup.end(record)) await this.#cleanup.removeFinished(record);
        throw error;
      }
      const left = await this.#cleanup.left(record);
      await this.#cleanup.removeFinished(record);
      return beforeAttachExit(params, hostRecord, { ...live.exit, ...left }, this.#callbacks.onOutput);
    }
  }

  /** Finds the terminals this node started before a restart and attaches to the live ones. */
  async reattachAll(): Promise<ReattachedTerminal[]> {
    const inventory = await this.#inventory("terminal_reattach_deferred");
    if (!inventory) return [];
    const { records, found } = inventory;
    const reattached = await this.#reattachRecords(records, found);
    await this.#noteStartupInventory(records, found, inventory.listed);
    return reattached;
  }

  /** Rechecks the host on the repair lane so a restart event and a node tick cannot both reattach a record. */
  retryStartupInventory(): Promise<void> {
    this.#enqueue("terminal_startup_repair", () => (this.#startupInventory === undefined ? this.#repair() : Promise.resolve()));
    return this.#pending;
  }

  async #noteStartupInventory(records: readonly TerminalSessionRecord[], found: ReadonlyMap<string, TerminalRecord>, listed: readonly TerminalRecord[]): Promise<void> {
    if (this.#startupInventory !== undefined) return;
    this.#startupInventory = new StartupInventory(this.#host, records, found, this.#cleanup);
    this.#callbacks.onStartupInventory?.();
    await this.#cleanup.sweep(listed, this.#startupInventory.live, records, this.#records.list());
  }

  async #reattachRecords(records: readonly TerminalSessionRecord[], found: ReadonlyMap<string, TerminalRecord>): Promise<ReattachedTerminal[]> {
    const out: ReattachedTerminal[] = [];
    // Restore each shell before the agent that shares its stream.
    const owners = records.filter((record) => !record.shell_session);
    const agents = records.filter((record) => record.shell_session);
    for (const record of [...owners, ...agents]) {
      if (this.#bindings.sessions.has(record.session)) continue;
      const match = found.get(record.session);
      if (match === undefined || !sameProgram(record, match)) {
        out.push(deadTerminal(record, match, match && (await this.#cleanup.left(record, match))));
        await this.#records.remove(record.session);
        if (match?.state === "finished") await this.#cleanup.removeFinished(record, match);
        continue;
      }
      if (record.shell_session) {
        const shared = this.#bindings.share(record, match);
        if (shared) out.push(shared);
        continue;
      }
      const live = liveTerminal(record, match, this.#records.lastDisplay);
      const { screen } = live;
      this.#bindings.track(live);
      try {
        const { firstScreen } = await this.#attachAndPaint(live, screen);
        out.push({ session: record.session, record: live.record, cols: screen.cols, rows: screen.rows, alive: true, firstScreen, snapshot: screen.snapshot() });
      } catch (error) {
        this.#bindings.untrack(live);
        screen.dispose();
        if (!isGone(error)) {
          this.#log.warn("terminal_reattach_failed", { session: record.session, code: errorCodeForLog(error, "terminal_reattach_failed") });
          continue;
        }
        out.push(deadTerminal(record, match, { ...live.exit, ...(await this.#cleanup.left(record)) }));
        await this.#records.remove(record.session);
        await this.#cleanup.removeFinished(record);
      }
    }
    return out;
  }

  /** Report changes in host availability once across initial attachment and subsequent repairs. */
  async #inventory(failure: "terminal_reattach_deferred" | "terminal_repair_failed") {
    const listed = await this.#host.list({ all: true }).catch((error: unknown) => {
      const code = errorCodeForLog(error);
      if (this.#inventoryFailure !== code) this.#log.warn(failure, { code });
      this.#inventoryFailure = code;
    });
    if (!listed) return undefined;
    if (this.#inventoryFailure) this.#log.info("terminal_inventory_recovered");
    this.#inventoryFailure = undefined;
    const records = this.#records.list();
    const found = terminalsBySession(listed, records);
    const recorded = new Set(records.map((record) => record.session));
    for (const [session, terminal] of found) {
      if (terminal.state !== "live" || recorded.has(session) || this.#orphans.has(session)) continue;
      this.#orphans.add(session);
      this.#log.warn("terminal_orphaned", { session, terminal: terminal.terminal });
    }
    return { records, found, listed };
  }

  recordAt(terminal: string): TerminalSessionRecord | undefined {
    const live = this.#bindings.terminals.get(terminal);
    return live?.alive ? activeRecord(live) : undefined;
  }

  /** Acquires the foreground program without starting or labelling the user's shell. */
  async takeOver(record: TerminalSessionRecord, host: TerminalRecord): Promise<ReattachedTerminal | undefined> {
    if ((!record.shell_session && this.#bindings.terminals.has(host.terminal)) || !sameProgram(record, host)) return undefined;
    const [result] = await this.#reattachRecords([record], new Map([[record.session, host]]));
    if (!result?.alive) return undefined;
    try {
      await this.#records.upsert(record);
      return result;
    } catch (error) {
      await this.release(record.session);
      throw error;
    }
  }

  bindNative(session: string, native: string): Promise<void> {
    return this.#bindings.bindNative(session, native);
  }

  async release(session: string): Promise<void> {
    const live = this.#bindings.agents.get(session);
    if (!live) return;
    if (live.foreground) return this.#bindings.releaseForeground(live);
    this.#exitLive(live, {}, false);
    await live.exited.promise;
  }

  /** A shell can outlive its agent without any terminal exit event. */
  async checkForegrounds(): Promise<void> {
    if (!this.#bindings.agents.size || !this.#host.online) return;
    const attached = [...this.#bindings.agents.values()].map(activeRecord);
    const listed = await this.#host.list({ all: true }).catch(() => undefined);
    if (!listed) return;
    const found = terminalsBySession(listed, attached);
    for (const record of attached) {
      if (this.record(record.session) !== record) continue;
      const current = found.get(record.session);
      if (!current || !sameProgram(record, current)) await this.release(record.session);
    }
  }

  // ------------------------------------------------------------------ ABP Terminals

  write(session: string, bytes: Uint8Array): Promise<void> | void {
    const live = this.#bindings.sessions.get(session);
    if (!live?.alive || activeRecord(live).session !== session || bytes.length === 0) return;
    return writeInput(this.#host, live, bytes, () => {
      if (live.foreground) this.#enqueue("foreground_exit", () => this.release(session));
      else this.#exitLive(live, {}, false);
    });
  }

  display(session: string, display: TerminalDisplay): void {
    this.#bindings.display(session, display)?.catch((error: unknown) => this.#log.warn("terminal_display_save_failed", { session, code: errorCodeForLog(error, "terminal_display_save_failed") }));
  }

  resize(session: string, cols: number, rows: number): void {
    const live = this.#bindings.sessions.get(session);
    if (!live || activeRecord(live).session !== session) return;
    live.screen.resize(cols, rows);
    live.attachment?.resize(cols, rows);
  }

  // ------------------------------------------------------------------ node use

  snapshot(session: string): ScreenSnapshot | undefined {
    return this.#bindings.sessions.get(session)?.screen.snapshot();
  }

  modeBytes(session: string): Uint8Array | undefined {
    const live = this.#bindings.sessions.get(session);
    return live?.alive && activeRecord(live).session === session ? live.screen.modeBytes("new") : undefined;
  }

  /** What redraws the session's terminal for a client attaching now (ABP `drawTerminal`). */
  picture(session: string): Uint8Array | undefined {
    return this.#bindings.sessions.get(session)?.screen.picture();
  }

  /** Resolves once everything the host sent for the session so far is parsed and handed on. */
  async settled(session: string): Promise<void> {
    await this.#bindings.sessions.get(session)?.screen.settled();
  }

  /** Query replies the emulator queued, minus the kinds the adapter says never to answer. */
  takeReplies(session: string, quirks?: TerminalQuirks): Uint8Array {
    return this.#bindings.sessions.get(session)?.screen.takeReplies(quirks) ?? new Uint8Array();
  }

  /** End the whole terminal when Cove owns it, otherwise only the external foreground. */
  async end(session: string): Promise<void> {
    const live = this.#bindings.sessions.get(session);
    if (live?.alive) await this.#endRecord(live.record);
  }

  /**
   * Ends every program this node has a record for, those not attached yet (the host was out of reach) included;
   * resolves once the exits of the attached ones were handled. A record whose program the host could not end stays.
   */
  async endAll(): Promise<void> {
    const attached = [...this.#bindings.terminals.values()].map(async (live) => {
      if ((await this.#endRecord(live.record)) || !live.alive) await live.exited.promise;
    });
    const missing = this.#records.list().filter((record) => !this.#bindings.sessions.has(record.session));
    const agents = new Map(missing.filter((record) => record.shell_session).map((record) => [record.shell_session, record.session]));
    const unattached = missing
      .filter((record) => !record.shell_session)
      .map(async (record) => {
        if (await this.#endRecord(record)) {
          const agent = agents.get(record.session);
          if (agent) await this.#records.remove(agent);
          await this.#records.remove(record.session);
          await this.#cleanup.removeFinished(record);
        }
      });
    await Promise.all([...attached, ...unattached]);
    await this.idle();
  }

  async #endRecord(record: TerminalSessionRecord): Promise<boolean> {
    const live = this.#bindings.sessions.get(record.session);
    if (record.foreground_pid === undefined) {
      const ended = await this.#cleanup.end(record);
      if (ended && live?.alive && !live.attachment) this.#exitLive(live, {}, false);
      return ended;
    }
    const pending = this.#ending.get(record.session);
    if (pending !== undefined) return pending;
    const ending = endForeground(this.#host, this.#scheduler, record, record.foreground_pid, live?.exited.promise)
      .then(async (ended) => {
        if (ended) await this.release(record.session);
        return ended;
      })
      .catch((error: unknown) => {
        this.#log.warn("terminal_end_failed", { session: record.session, code: errorCodeForLog(error, "terminal_end_failed") });
        return false;
      })
      .finally(() => this.#ending.delete(record.session));
    this.#ending.set(record.session, ending);
    return ending;
  }

  /** Resolves once in-flight record writes and exit cleanups are done. */
  async idle(): Promise<void> {
    // A repair can enqueue an exit when it discovers that the program ended while disconnected.
    let pending: Promise<void>;
    do {
      pending = this.#pending;
      await pending;
    } while (pending !== this.#pending);
    await this.#records.idle();
  }

  /** Closes the streams without ending the programs (a node restart or upgrade). */
  detachAll(): void {
    this.#bindings.detachAll();
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#unsubscribe();
    this.detachAll();
  }

  // ------------------------------------------------------------------ attaching

  async #attachAndPaint(live: LiveTerminal, screen: NodeTerminal) {
    const paint = await attachAndPaint(this.#host, this.#callbacks, (info) => this.#onStreamClosed(live, info), live, screen);
    for (const bytes of live.pendingInput.splice(0)) await this.write(activeRecord(live).session, bytes);
    return paint;
  }

  // ------------------------------------------------------------------ host events

  #onHostEvent(event: TerminalHostEvent): void {
    if (event.type === "restart") {
      this.#enqueue("terminal_repair", () => this.#repair(event.terminal));
      return;
    }
    if (event.type === "resize") {
      const live = this.#bindings.terminals.get(event.terminal);
      if (live === undefined) return;
      live.screen.resize(event.cols, event.rows, () => this.#callbacks.onResized?.(activeRecord(live).session, event.cols, event.rows, live.screen.snapshot()));
      return;
    }
    const live = this.#bindings.terminals.get(event.terminal);
    if (live === undefined) return;
    this.#exitLive(live, event.type === "exit" ? exitInfo(event) : {}, true);
  }

  /**
   * The program ended. The last output and the stream's CLOSE travel on the attach connection, while
   * `finished`/`lost` travel on the events connection; wait for the stream before closing the session so
   * nothing written before the end is lost. While the first attach is still under way, whoever attaches handles the end.
   */
  #exitLive(live: LiveTerminal, ended: ExitFacts, waitForStream: boolean): void {
    live.exit = live.exit === undefined ? exitInfo(ended) : mergeExit(live.exit, ended);
    if (!live.alive) return;
    live.alive = false;
    if (!waitForStream || (live.attachment === undefined && !live.opening)) this.#finishExit(live);
  }

  #onStreamClosed(live: LiveTerminal, info: { readonly reason?: string; readonly exitCode?: number; readonly signal?: number | string }): void {
    // Our own connection loss closes every stream as `connection_closed`; the host reconnects and repairs.
    const ended = info.reason !== "connection_closed" && (info.reason !== undefined || info.exitCode !== undefined || info.signal !== undefined);
    live.complete = ended;
    if (live.exit !== undefined) {
      live.exit = mergeExit(live.exit, info);
      this.#finishExit(live);
      return;
    }
    if (ended && live.alive) this.#exitLive(live, info, false);
  }

  #finishExit(live: LiveTerminal): void {
    if (live.finished) return;
    live.finished = true;
    live.attachment?.close();
    live.attachment = undefined;
    this.#enqueue("terminal_exit", async () => {
      const left = live.complete || live.record.setup === undefined ? {} : await this.#cleanup.left(live.record);
      live.exit = mergeExit(left, live.exit ?? {});
      await this.#bindings.finish(live, left.tail);
      await this.#cleanup.removeFinished(live.record);
    });
  }

  /**
   * After the host came back: attach records that had no stream yet, and replace screens that lost their
   * stream from the host's fresh paint. Sessions still attached are left alone (a `missed` event does not
   * break them). A terminal whose program is no longer the one the record started (a recovered kept
   * terminal's shell) is treated as ended.
   */
  async #repair(terminal?: string): Promise<void> {
    if (this.#closed) return;
    if (this.#startupInventory === undefined) terminal = undefined;
    const inventory = await this.#inventory("terminal_repair_failed");
    if (!inventory) return;
    const { records, found } = inventory;
    await this.#reattachMissing(records, found, terminal);
    for (const live of [...this.#bindings.terminals.values()]) {
      if (!live.alive) continue;
      if (terminal !== undefined && live.record.terminal !== terminal) continue;
      await this.#repairLive(live, found, terminal);
    }
    await this.#noteStartupInventory(records, found, inventory.listed);
  }

  async #reattachMissing(records: readonly TerminalSessionRecord[], found: ReadonlyMap<string, TerminalRecord>, terminal?: string): Promise<void> {
    const missing = records.filter((record) => !this.#bindings.sessions.has(record.session) && (terminal === undefined || record.terminal === terminal));
    if (missing.length === 0) return;
    const reattached = await this.#reattachRecords(missing, found);
    for (const item of reattached) this.#callbacks.onReattached?.(item);
  }

  async #repairLive(live: LiveTerminal, found: ReadonlyMap<string, TerminalRecord>, terminal?: string): Promise<void> {
    const record = found.get(live.session);
    if (record === undefined || !sameProgram(live.record, record)) {
      // It ended (or was replaced by a recovery shell) while no event reached us.
      this.#exitLive(live, record === undefined ? {} : exitInfo(record), false);
      return;
    }
    if (live.foreground && !sameProgram(live.foreground, record)) await this.#bindings.releaseForeground(live);
    if (!live.alive || (terminal === undefined && live.attachment !== undefined)) return;
    try {
      live.attachment?.close();
      live.attachment = undefined;
      await this.#resync(live, record);
    } catch (error) {
      this.#log.warn("terminal_repair_failed", { session: live.session, code: errorCodeForLog(error, "terminal_repair_failed") });
    }
  }

  async #resync(live: LiveTerminal, record: TerminalRecord): Promise<void> {
    const screen = new NodeTerminal(record.cols, record.rows);
    await this.#attachAndPaint(live, screen);
    this.#callbacks.onSnapshot?.(activeRecord(live).session, screen.snapshot());
  }

  #enqueue(name: string, task: () => Promise<void>): void {
    this.#pending = this.#pending.then(task).catch((error: unknown) => this.#log.warn("terminal_layer_failed", { task: name, code: errorCodeForLog(error, "terminal_layer_failed") }));
  }
}
