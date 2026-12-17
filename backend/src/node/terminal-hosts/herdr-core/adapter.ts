// The herdr-core (`hc`) terminal host adapter (docs/architecture/terminals.md §3): the user's default
// session, one plain connection for calls, one for events, one framed connection for terminal streams.
// Programs run in hc; the node only watches, writes automatic input and asks for resizes when a Cove client
// takes the terminal face over.
import type { Scheduler, TimerHandle } from "../../../platform/clock.js";
import { type CommandRunner, programBaseName, signalProcess } from "../../../platform/process.js";
import type { ByteStream, ByteStreamDialer } from "../../../platform/socket.js";
import {
  DEFAULT_TERMINAL_DISPLAY,
  HC_PROTOCOL_GENERATION,
  MIN_HC_VERSION,
  TERMINAL_HOST_RECONNECT_INITIAL_MS,
  TERMINAL_HOST_RECONNECT_MAX_MS,
  TERMINAL_HOST_TIMEOUT_MS,
} from "../../../shared/constants.js";
import { errorCodeForLog, type Logger, noopLogger } from "../../../shared/log.js";
import { herdrCoreTerminal } from "../../../shared/terminal-hosts/herdr-core.js";
import { olderThan } from "../../../shared/version.js";
import {
  type AttachHandlers,
  type AttachOptions,
  type EndTerminalResult,
  type StartTerminalCommand,
  TERMINAL_HOST_INCOMPATIBLE,
  TERMINAL_HOST_UNAVAILABLE,
  TERMINAL_SESSION_LABEL,
  type TerminalAttachment,
  type TerminalHost,
  type TerminalHostCapabilities,
  TerminalHostError,
  type TerminalHostEvent,
  type TerminalListFilter,
  type TerminalRecord,
} from "../host.js";
import { HcConnection, type HcHello, type HcJson, HcRpcError } from "./connection.js";
import { diagnoseHc, hcLaunchTarget, hcRegistrationError } from "./doctor.js";
import { HcAttachResultSchema, HcEndDataSchema, type HcEventData, HcEventParamsSchema, HcRemoveResultSchema, type HcTerminal, HcTerminalListSchema, HcTerminalSchema } from "./schema.js";

export interface HerdrCoreHostOptions {
  readonly socketPath: string;
  readonly dialer: ByteStreamDialer;
  readonly scheduler: Scheduler;
  /** Linux uses `hc server start` when the socket is absent. */
  readonly startCommand?: readonly string[];
  /** On macOS the uid selects the GUI job to kickstart and homeDir locates the plist that doctor verifies. */
  readonly launchd?: { readonly uid: number; readonly homeDir: string };
  readonly runner?: CommandRunner;
  readonly signalProcess?: typeof signalProcess;
  readonly minVersion?: string;
  readonly timeoutMs?: number;
  readonly platform?: NodeJS.Platform;
  readonly log?: Logger;
}

/** The labels a Cove session gets in hc: its own, plus the ones herdr-app groups spaces and tabs by. */
function herdrLabels(labels: Readonly<Record<string, string>>, cwd: string | undefined, platform: NodeJS.Platform): Record<string, string> {
  const out: Record<string, string> = { ...labels };
  const session = labels[TERMINAL_SESSION_LABEL] ?? "";
  out["herdr.space"] = cwd !== undefined && cwd.length > 0 ? programBaseName(cwd, platform) : "cove";
  out["herdr.tab"] = session.length > 0 ? `cove-${session.slice(-8)}` : "cove";
  return out;
}

function readTerminal(value: unknown, platform: NodeJS.Platform): TerminalRecord | undefined {
  const parsed = HcTerminalSchema.safeParse(value);
  return parsed.success ? terminalRecord(parsed.data, platform) : undefined;
}

function terminalRecord(terminal: HcTerminal, platform: NodeJS.Platform): TerminalRecord {
  return {
    terminal: terminal.address,
    state: terminal.state,
    labels: terminal.labels ?? {},
    cols: terminal.cols,
    rows: terminal.rows,
    ...(terminal.pid == null ? {} : { pid: terminal.pid }),
    ...(terminal.foreground && {
      foreground: {
        pid: terminal.foreground.pid,
        program: programBaseName(terminal.foreground.argv?.[0] || terminal.foreground.name || "", platform),
        cwd: terminal.foreground.cwd ?? "",
      },
    }),
    ...(terminal.keep === undefined ? {} : { keep: terminal.keep }),
    ...readEnd(terminal),
  };
}

function readTerminals(value: unknown, platform: NodeJS.Platform): TerminalRecord[] {
  const parsed = HcTerminalListSchema.safeParse(value);
  // A malformed reply proves nothing about which programs survived the restart.
  if (!parsed.success) throw new Error("herdr-core terminal.list returned an unexpected result");
  return parsed.data.terminals.map((terminal) => terminalRecord(terminal, platform));
}

function readEvent(message: HcJson): { readonly type: string; readonly terminal: string; readonly data: HcEventData } | undefined {
  if (message.method !== "event") return undefined;
  const parsed = HcEventParamsSchema.safeParse(message.params);
  if (!parsed.success || parsed.data.terminal === undefined) return undefined;
  return { type: parsed.data.type, terminal: parsed.data.terminal, data: parsed.data.data ?? {} };
}

/** The terminal host for herdr-core: one adapter, capabilities declared as data. */
export class HerdrCoreTerminalHost implements TerminalHost {
  readonly capabilities: TerminalHostCapabilities = {
    queryAnswers: "partial",
    writesStartupEnv: true,
    survivesNodeRestart: true,
    survivesHostRestart: true,
    firstScreen: true,
  };

  readonly #options: HerdrCoreHostOptions;
  readonly #log: Logger;
  readonly #minVersion: string;
  readonly #timeoutMs: number;
  readonly #platform: NodeJS.Platform;
  readonly #events = new Set<(event: TerminalHostEvent) => void>();
  // Track sockets before hello so close also reaches unfinished connections and health checks.
  readonly #streams = new Set<ByteStream>();
  #calls: HcConnection | undefined;
  #eventStream: HcConnection | undefined;
  #attachStream: HcConnection | undefined;
  #hello: HcHello | undefined;
  #connecting: Promise<void> | undefined;
  #reconnectTimer: TimerHandle | undefined;
  #reconnectDelayMs = TERMINAL_HOST_RECONNECT_INITIAL_MS;
  #closed = false;
  #canAutoStart = true;
  #replacing = false;
  #hadConnection = false;
  #restartPending = false;

  constructor(options: HerdrCoreHostOptions) {
    this.#options = options;
    this.#log = options.log ?? noopLogger;
    this.#minVersion = options.minVersion ?? MIN_HC_VERSION;
    this.#timeoutMs = options.timeoutMs ?? TERMINAL_HOST_TIMEOUT_MS;
    this.#platform = options.platform ?? process.platform;
  }

  async registrationError() {
    const { launchd, runner } = this.#options;
    if (!launchd || !runner) return undefined;
    const error = await hcRegistrationError({ ...launchd, runner });
    // An unregistered job cannot be kickstarted. Still try its socket for a manually running core.
    if (error) this.#canAutoStart = false;
    return error;
  }

  async diagnose(fix: boolean) {
    const { launchd, runner, socketPath, scheduler } = this.#options;
    if (this.#closed || !launchd || !runner) return undefined;
    return diagnoseHc({ ...launchd, runner, socketPath, dialer: { dial: (path) => this.#dial(path) }, scheduler }, fix);
  }

  async start(command: StartTerminalCommand): Promise<TerminalRecord> {
    await this.#ensure();
    const calls = this.#requireCalls();
    const labels = herdrLabels(command.labels, command.cwd, this.#platform);
    const result = await calls.call("terminal.run", {
      argv: [...command.command],
      ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
      env: { ...command.env },
      labels,
      no_parent: true,
      size: { cols: command.cols, rows: command.rows },
      display: command.display ?? DEFAULT_TERMINAL_DISPLAY,
    });
    const record = readTerminal(result, this.#platform);
    if (record === undefined) throw new Error("herdr-core terminal.run returned an unexpected result");
    this.#log.info("terminal_host_started", { terminal: record.terminal, pid: record.pid ?? 0 });
    return record;
  }

  async list(filter?: TerminalListFilter): Promise<readonly TerminalRecord[]> {
    await this.#ensure();
    const calls = this.#requireCalls();
    const params: HcJson = { all: filter?.all === true };
    if (filter?.labels !== undefined && Object.keys(filter.labels).length > 0) params.labels = { ...filter.labels };
    return readTerminals(await calls.call("terminal.list", params), this.#platform);
  }

  async inspect(terminal: string): Promise<TerminalRecord | undefined> {
    await this.#ensure();
    try {
      const value = await this.#requireCalls().call("terminal.get", { terminal });
      const record = readTerminal(value, this.#platform);
      if (!record) throw new Error("herdr-core terminal.get returned an unexpected result");
      return record.terminal === terminal ? record : undefined;
    } catch (error) {
      if (error instanceof HcRpcError && error.kind === "not_found") return undefined;
      throw error;
    }
  }

  get online(): boolean {
    return this.#calls !== undefined && this.#eventStream !== undefined && this.#attachStream !== undefined;
  }

  signalForeground(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
    (this.#options.signalProcess ?? signalProcess)(pid, signal);
  }

  async attach(terminal: string, options: AttachOptions, handlers: AttachHandlers): Promise<TerminalAttachment> {
    await this.#ensure();
    const connection = this.#requireAttach();
    const reply = HcAttachResultSchema.safeParse(
      await connection.call("terminal.attach", { terminal, cols: options.cols, rows: options.rows, display: options.display ?? DEFAULT_TERMINAL_DISPLAY, resumed: true }),
    );
    if (!reply.success) throw new Error("herdr-core terminal.attach returned an unexpected result");
    const channel = reply.data.channel;
    const automatic = reply.data.automatic_input === true && this.#hello?.features.includes("automatic_input") === true;
    let open = true;
    connection.attachStream(channel, {
      onData: (bytes) => {
        if (open) handlers.onOutput(bytes);
      },
      onClose: (info) => {
        if (!open) return;
        open = false;
        handlers.onClosed(info);
      },
    });
    return {
      write: (bytes) => {
        if (!open || bytes.length === 0) return;
        if (automatic) connection.sendAutomatic(channel, bytes);
        else connection.sendData(channel, bytes);
      },
      display: (display) => {
        if (open) connection.facts(channel, display);
      },
      resize: (cols, rows) => {
        if (open) connection.resize(channel, cols, rows);
      },
      close: () => {
        if (!open) return;
        open = false;
        connection.closeStream(channel);
        connection.detachStream(channel);
      },
    };
  }

  async end(terminal: string): Promise<EndTerminalResult> {
    await this.#ensure();
    const calls = this.#requireCalls();
    try {
      const result = await calls.call("terminal.kill", { terminal });
      const record = readTerminal(result, this.#platform);
      if (record === undefined) return {};
      return {
        ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }),
        ...(record.signal === undefined ? {} : { signal: record.signal }),
        ...(record.reason === undefined ? {} : { reason: record.reason }),
      };
    } catch (error) {
      // Gone already is as ended as it gets.
      if (error instanceof HcRpcError && error.kind === "not_found") return {};
      throw error;
    }
  }

  async removeFinished(terminal: string): Promise<void> {
    await this.#ensure();
    try {
      const result = HcRemoveResultSchema.safeParse(await this.#requireCalls().call("terminal.rm", { terminal }));
      if (!result.success || result.data.removed !== terminal) throw new Error("herdr-core terminal.rm returned an unexpected result");
    } catch (error) {
      if (error instanceof HcRpcError && error.kind === "not_found") return;
      throw error;
    }
  }

  onEvent(listener: (event: TerminalHostEvent) => void): () => void {
    this.#events.add(listener);
    return () => {
      this.#events.delete(listener);
    };
  }

  readonly recognize = (env: Readonly<Record<string, string>>) => herdrCoreTerminal(env, this.#platform);

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#reconnectTimer?.cancel();
    this.#reconnectTimer = undefined;
    this.#calls?.close();
    this.#eventStream?.close();
    this.#attachStream?.close();
    for (const stream of this.#streams) stream.close();
    this.#calls = undefined;
    this.#eventStream = undefined;
    this.#attachStream = undefined;
  }

  // ------------------------------------------------------------------ connections

  #emit(event: TerminalHostEvent): void {
    for (const listener of this.#events) listener(event);
  }

  #assertOpen(lateStream?: ByteStream): void {
    if (!this.#closed) return;
    lateStream?.close();
    throw new TerminalHostError(TERMINAL_HOST_UNAVAILABLE, "the terminal host is closed");
  }

  async #dial(path: string): Promise<ByteStream> {
    this.#assertOpen();
    const stream = await this.#options.dialer.dial(path);
    this.#assertOpen(stream);
    this.#streams.add(stream);
    stream.onClose(() => this.#streams.delete(stream));
    return stream;
  }

  async #ensure(): Promise<void> {
    this.#assertOpen();
    if (this.online) return;
    if (this.#connecting !== undefined) return this.#connecting;
    this.#connecting = this.#connectAll().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  async #connectAll(): Promise<void> {
    try {
      await this.#connectOnce();
    } catch (error) {
      this.#assertOpen();
      const wrapped = asUnavailable(error);
      const { launchd, startCommand } = this.#options;
      const start = launchd ? ["launchctl", "kickstart", hcLaunchTarget(launchd.uid)] : startCommand;
      const runner = this.#options.runner;
      // Start the core only for a first connection that cannot reach it; never in a restart window.
      if (this.#canAutoStart && !this.#hadConnection && start !== undefined && runner !== undefined && isConnectionFailure(wrapped)) {
        this.#canAutoStart = false;
        try {
          if (await this.registrationError()) throw wrapped;
          this.#assertOpen();
          this.#log.info("terminal_host_starting", {});
          await runner.exec(start[0] ?? "hc", start.slice(1));
          await this.#connectOnce();
        } catch (retryError) {
          this.#retryLater();
          throw asUnavailable(retryError);
        }
      } else {
        this.#retryLater();
        throw wrapped;
      }
    }
    this.#assertOpen();
    this.#hadConnection = true;
    this.#reconnectDelayMs = TERMINAL_HOST_RECONNECT_INITIAL_MS;
    // A connection came back (the first one, or after a loss): whoever deferred its terminals may attach now.
    if (this.#restartPending) {
      this.#restartPending = false;
      this.#emit({ type: "restart" });
    }
  }

  #retryLater(): void {
    this.#restartPending = true;
    this.#scheduleReconnect();
  }

  async #connectOnce(): Promise<void> {
    const calls = await this.#open(false, undefined);
    let eventStream: HcConnection | undefined;
    let attachStream: HcConnection | undefined;
    try {
      eventStream = await this.#open(false, (message) => this.#onEventStreamMessage(message));
      await eventStream.call("events.subscribe", {});
      attachStream = await this.#open(true, undefined);
      this.#assertOpen();
      if (calls.closed || eventStream.closed || attachStream.closed) throw new Error("herdr-core closed a connection while connecting");
    } catch (error) {
      calls.close();
      eventStream?.close();
      attachStream?.close();
      throw error;
    }
    const previous = [this.#calls, this.#eventStream, this.#attachStream];
    this.#calls = calls;
    this.#eventStream = eventStream;
    this.#attachStream = attachStream;
    this.#replacing = true;
    for (const connection of previous) connection?.close();
    this.#replacing = false;
  }

  async #open(framed: boolean, onNotification: ((message: HcJson) => void) | undefined): Promise<HcConnection> {
    const { connection, hello } = await HcConnection.open(await this.#dial(this.#options.socketPath), {
      framed,
      generation: HC_PROTOCOL_GENERATION,
      scheduler: this.#options.scheduler,
      timeoutMs: this.#timeoutMs,
      ...(onNotification === undefined ? {} : { onNotification }),
      onClosed: () => this.#onConnectionLost(),
    });
    if (hello.generation !== HC_PROTOCOL_GENERATION) {
      connection.close();
      throw new TerminalHostError(TERMINAL_HOST_INCOMPATIBLE, `protocol generation ${hello.generation}, this Cove speaks ${HC_PROTOCOL_GENERATION}`);
    }
    if (olderThan(hello.version, this.#minVersion)) {
      connection.close();
      throw new TerminalHostError(TERMINAL_HOST_INCOMPATIBLE, `herdr-core ${hello.version}, Cove needs ${this.#minVersion} or newer`);
    }
    this.#hello = hello;
    return connection;
  }

  #onConnectionLost(): void {
    if (this.#closed || this.#replacing) return;
    const had = this.#calls !== undefined || this.#eventStream !== undefined || this.#attachStream !== undefined;
    const connections = [this.#calls, this.#eventStream, this.#attachStream];
    this.#calls = undefined;
    this.#eventStream = undefined;
    this.#attachStream = undefined;
    for (const connection of connections) connection?.close();
    if (!had) return;
    // Tell the node only once the connection is back: a repair now would meet a core that is restarting.
    this.#retryLater();
  }

  #scheduleReconnect(): void {
    if (this.#closed || this.#reconnectTimer !== undefined) return;
    const delay = this.#reconnectDelayMs;
    this.#reconnectDelayMs = Math.min(this.#reconnectDelayMs * 2, TERMINAL_HOST_RECONNECT_MAX_MS);
    this.#reconnectTimer = this.#options.scheduler.scheduleOnce(() => {
      this.#reconnectTimer = undefined;
      this.#ensure().catch((error: unknown) => {
        if (this.#closed) return;
        // The failed connection already scheduled the next attempt.
        this.#log.warn("terminal_host_reconnect_failed", { code: errorCodeForLog(error, TERMINAL_HOST_UNAVAILABLE) });
      });
    }, delay);
  }

  #onEventStreamMessage(message: HcJson): void {
    if (message.method === "missed") {
      // The event subscription fell behind. Terminal streams have their own flow control; nothing to repair.
      this.#log.debug("terminal_host_missed", {});
      return;
    }
    const event = readEvent(message);
    if (event === undefined) return;
    const terminal = event.terminal;
    if (terminal === undefined) return;
    if (event.type === "finished") {
      this.#emit({ type: "exit", terminal, ...readEnd(event.data) });
    } else if (event.type === "lost") {
      this.#emit({ type: "lost", terminal, ...(typeof event.data.reason === "string" ? { reason: event.data.reason } : {}) });
    } else if (event.type === "size") {
      const cols = event.data.cols;
      const rows = event.data.rows;
      if (typeof cols === "number" && typeof rows === "number") this.#emit({ type: "resize", terminal, cols, rows });
    } else if (event.type === "restarted") {
      this.#emit({ type: "restart", terminal });
    }
  }

  #requireCalls(): HcConnection {
    if (this.#calls === undefined) throw new TerminalHostError(TERMINAL_HOST_UNAVAILABLE, "no connection to herdr-core");
    return this.#calls;
  }

  #requireAttach(): HcConnection {
    if (this.#attachStream === undefined) throw new TerminalHostError(TERMINAL_HOST_UNAVAILABLE, "no connection to herdr-core");
    return this.#attachStream;
  }
}

function readEnd(value: unknown): { readonly exitCode?: number; readonly signal?: number | string; readonly reason?: string } {
  const parsed = HcEndDataSchema.safeParse(value);
  if (!parsed.success) return {};
  return {
    ...(parsed.data.exit_code == null ? {} : { exitCode: parsed.data.exit_code }),
    ...(parsed.data.signal == null ? {} : { signal: parsed.data.signal }),
    ...(parsed.data.reason == null ? {} : { reason: parsed.data.reason }),
  };
}

function asUnavailable(error: unknown): TerminalHostError {
  if (error instanceof TerminalHostError) return error;
  return new TerminalHostError(TERMINAL_HOST_UNAVAILABLE, error instanceof Error ? error.message : String(error));
}

function isConnectionFailure(error: unknown): boolean {
  if (error instanceof TerminalHostError) return error.code === TERMINAL_HOST_UNAVAILABLE;
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "";
  return code === "ENOENT" || code === "ECONNREFUSED";
}
