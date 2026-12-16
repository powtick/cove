// An in-memory terminal host: the node-side tests' stand-in for hc. A daemon keeps terminals and their
// output across host instances, so a restarted node reattaches exactly as it does over hc.
import { concatBytes, utf8Encode } from "@agent-bridge/protocol";

import type {
  AttachHandlers,
  AttachOptions,
  EndTerminalResult,
  StartTerminalCommand,
  TerminalAttachment,
  TerminalHost,
  TerminalHostCapabilities,
  TerminalHostEvent,
  TerminalListFilter,
  TerminalRecord,
} from "../../../src/node/terminal-hosts/host.js";

export const FAKE_TERMINAL_ENV = "FAKE_TERMINAL_ID";
const REPLAY_LIMIT = 1024 * 1024;

interface FakeAttachment {
  readonly handlers: AttachHandlers;
}

export interface FakeInput {
  readonly bytes: Uint8Array;
  readonly automatic: boolean;
}

/** The program a terminal runs, as a test drives it: it writes output, exits, and sees input signals. */
export interface FakeProgramExit {
  readonly exitCode?: number;
  readonly signal?: string;
}

export interface FakeProgram {
  write(bytes: Uint8Array): void;
  resize(cols: number, rows: number): void;
  kill(signal: "SIGHUP" | "SIGTERM" | "SIGKILL"): void;
  onData(listener: (bytes: Uint8Array) => void): () => void;
  onExit(listener: (exit: FakeProgramExit) => void): () => void;
  close(): void;
}

/** What a fake program is started with: the launcher's command, resolved to session and argv. */
export interface FakeStartRequest {
  readonly session: string | undefined;
  readonly program: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
  readonly cols: number;
  readonly rows: number;
}

export interface FakeTerminalDaemonOptions {
  /** Creates the program a started terminal runs; without it, terminals record input and tests write output. */
  readonly spawn?: (request: FakeStartRequest) => FakeProgram | Promise<FakeProgram>;
}

export class FakeTerminal {
  readonly address: string;
  readonly command: readonly string[];
  readonly cwd: string | undefined;
  readonly env: Readonly<Record<string, string>>;
  readonly labels: Readonly<Record<string, string>>;
  pid: number;
  keep: boolean | undefined;
  state: "live" | "finished" = "live";
  cols: number;
  rows: number;
  exitCode: number | undefined;
  signal: number | string | undefined;
  reason: string | undefined;
  readonly output: Uint8Array[] = [];
  readonly inputs: FakeInput[] = [];
  readonly signals: string[] = [];
  readonly attachments = new Set<FakeAttachment>();
  program: FakeProgram | undefined;

  constructor(address: string, command: StartTerminalCommand, pid: number, program?: FakeProgram) {
    this.address = address;
    this.program = program;
    this.command = command.command;
    this.cwd = command.cwd;
    this.env = command.env;
    this.labels = command.labels;
    this.cols = command.cols;
    this.rows = command.rows;
    this.pid = pid;
  }

  /** The bytes a fresh attach gets first: what the program has written so far, up to the replay limit. */
  replay(): Uint8Array {
    const joined = concatBytes(...this.output);
    return joined.slice(Math.max(0, joined.length - REPLAY_LIMIT));
  }

  record(): TerminalRecord {
    return {
      terminal: this.address,
      state: this.state,
      labels: this.labels,
      cols: this.cols,
      rows: this.rows,
      pid: this.pid,
      ...(this.keep === undefined ? {} : { keep: this.keep }),
      ...(this.exitCode === undefined ? {} : { exitCode: this.exitCode }),
      ...(this.signal === undefined ? {} : { signal: this.signal }),
      ...(this.reason === undefined ? {} : { reason: this.reason }),
    };
  }
}

/** The programs and their output; survives host instances, like the terminal manager does. */
export class FakeTerminalDaemon {
  readonly terminals = new Map<string, FakeTerminal>();
  readonly #events = new Set<(event: TerminalHostEvent) => void>();
  readonly #spawn: ((request: FakeStartRequest) => FakeProgram | Promise<FakeProgram>) | undefined;
  #next = 0;

  constructor(options: FakeTerminalDaemonOptions = {}) {
    this.#spawn = options.spawn;
  }

  async start(command: StartTerminalCommand): Promise<TerminalRecord> {
    const address = `t${++this.#next}`;
    const session = command.labels["cove.session"];
    const terminal = new FakeTerminal(address, command, 7000 + this.#next);
    this.terminals.set(address, terminal);
    let program: FakeProgram | undefined;
    try {
      const spawned = this.#spawn?.({
        session,
        program: command.command[0] ?? "",
        args: command.command.slice(1),
        ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
        env: command.env,
        labels: command.labels,
        cols: command.cols,
        rows: command.rows,
      });
      // Wire a program created synchronously before yielding, so its startup output and exit are seen.
      program = spawned instanceof Promise ? await spawned : spawned;
    } catch (error) {
      this.terminals.delete(address);
      throw error;
    }
    if (program !== undefined) {
      terminal.program = program;
      program.onData((bytes) => this.output(address, bytes));
      program.onExit((exit) => {
        if (exit.signal !== undefined) this.finishWithSignal(address, exit.signal);
        else this.exit(address, exit.exitCode ?? 0);
      });
    }
    // Let an exit that happens at startup (a failed program) reach the record, as a host's handshake would.
    await Promise.resolve();
    return terminal.record();
  }

  /** The terminal a session started (the only one with its `cove.session` label). */
  addressOf(session: string): string {
    for (const terminal of this.terminals.values()) {
      if (terminal.labels["cove.session"] === session) return terminal.address;
    }
    throw new Error(`no fake terminal for session ${session}`);
  }

  onEvent(listener: (event: TerminalHostEvent) => void): () => void {
    this.#events.add(listener);
    return () => {
      this.#events.delete(listener);
    };
  }

  emit(event: TerminalHostEvent): void {
    for (const listener of this.#events) listener(event);
  }

  output(address: string, bytes: Uint8Array): void {
    const terminal = this.terminal(address);
    terminal.output.push(new Uint8Array(bytes));
    for (const attachment of terminal.attachments) attachment.handlers.onOutput(new Uint8Array(bytes));
  }

  exit(address: string, exitCode = 0): void {
    const terminal = this.terminal(address);
    if (terminal.state === "finished") return;
    terminal.state = "finished";
    terminal.reason = "exited";
    terminal.exitCode = exitCode;
    for (const attachment of [...terminal.attachments]) {
      terminal.attachments.delete(attachment);
      attachment.handlers.onClosed({ reason: "exited", exitCode });
    }
    this.emit({ type: "exit", terminal: address, exitCode, reason: "exited" });
  }

  /** Closes every attach stream but leaves the programs running, as a dropped host connection does. */
  dropStreams(): void {
    for (const terminal of this.terminals.values()) {
      for (const attachment of [...terminal.attachments]) {
        terminal.attachments.delete(attachment);
        attachment.handlers.onClosed({ reason: "connection_closed" });
      }
    }
  }

  /** The program ended: the event arrives first, then its last bytes, then the stream's close. */
  exitInParts(address: string, exitCode: number, lateOutput?: string): void {
    const terminal = this.terminal(address);
    if (terminal.state === "finished") return;
    terminal.state = "finished";
    terminal.exitCode = exitCode;
    terminal.reason = "exited";
    this.emit({ type: "exit", terminal: address, exitCode, reason: "exited" });
    if (lateOutput !== undefined) this.output(address, utf8Encode(lateOutput));
    for (const attachment of [...terminal.attachments]) {
      terminal.attachments.delete(attachment);
      attachment.handlers.onClosed({ reason: "exited", exitCode });
    }
  }

  /**
   * The program was lost and the host recovered the terminal in place with a shell (herdr-app enables
   * keep): same address and labels, a new pid, still live.
   */
  replaceWithRecoveryShell(address: string): void {
    const terminal = this.terminal(address);
    terminal.pid += 1000;
    terminal.keep = true;
    terminal.reason = undefined;
    terminal.program = undefined;
    for (const attachment of [...terminal.attachments]) {
      terminal.attachments.delete(attachment);
      attachment.handlers.onClosed({ reason: "connection_closed" });
    }
    this.emit({ type: "restart", terminal: address });
  }

  lose(address: string): void {
    const terminal = this.terminal(address);
    terminal.reason = "lost";
    for (const attachment of [...terminal.attachments]) {
      terminal.attachments.delete(attachment);
      attachment.handlers.onClosed({ reason: "lost" });
    }
    this.emit({ type: "lost", terminal: address, reason: "lost" });
  }

  resize(address: string, cols: number, rows: number): void {
    const terminal = this.terminal(address);
    terminal.cols = cols;
    terminal.rows = rows;
    terminal.program?.resize(cols, rows);
    this.emit({ type: "resize", terminal: address, cols, rows });
  }

  finishWithSignal(address: string, signal: number | string): void {
    const terminal = this.terminal(address);
    if (terminal.state === "finished") return;
    terminal.state = "finished";
    terminal.signal = signal;
    terminal.reason = "killed";
    for (const attachment of [...terminal.attachments]) {
      terminal.attachments.delete(attachment);
      attachment.handlers.onClosed({ reason: "killed", signal });
    }
    this.emit({ type: "exit", terminal: address, signal, reason: "killed" });
  }

  terminal(address: string): FakeTerminal {
    const terminal = this.terminals.get(address);
    if (terminal === undefined) throw new Error(`no fake terminal ${address}`);
    return terminal;
  }

  list(filter?: TerminalListFilter): readonly TerminalRecord[] {
    const out: TerminalRecord[] = [];
    for (const terminal of this.terminals.values()) {
      if (filter?.all !== true && terminal.state !== "live") continue;
      const wanted = filter?.labels ?? {};
      if (Object.entries(wanted).every(([key, value]) => terminal.labels[key] === value)) out.push(terminal.record());
    }
    return out;
  }
}

export interface FakeHostOptions {
  readonly capabilities?: Partial<TerminalHostCapabilities>;
}

/** One node's view of the fake terminal manager; closing it detaches without ending programs. */
export class FakeTerminalHost implements TerminalHost {
  readonly capabilities: TerminalHostCapabilities;
  readonly daemon: FakeTerminalDaemon;
  #closed = false;

  constructor(daemon = new FakeTerminalDaemon(), options: FakeHostOptions = {}) {
    this.daemon = daemon;
    this.capabilities = {
      queryAnswers: "none",
      writesStartupEnv: false,
      survivesNodeRestart: true,
      survivesHostRestart: true,
      firstScreen: true,
      ...options.capabilities,
    };
  }

  get online(): boolean {
    return !this.#closed;
  }

  async start(command: StartTerminalCommand): Promise<TerminalRecord> {
    this.#assertOpen();
    return this.daemon.start(command);
  }

  async list(filter?: TerminalListFilter): Promise<readonly TerminalRecord[]> {
    this.#assertOpen();
    return this.daemon.list(filter);
  }

  async attach(terminal: string, options: AttachOptions, handlers: AttachHandlers): Promise<TerminalAttachment> {
    this.#assertOpen();
    const record = this.daemon.terminal(terminal);
    if (record.state !== "live") {
      handlers.onOutput(record.replay());
      handlers.onClosed({ reason: record.reason ?? "exited", ...(record.exitCode === undefined ? {} : { exitCode: record.exitCode }) });
      return { write: () => undefined, resize: () => undefined, close: () => undefined };
    }
    record.cols = options.cols;
    record.rows = options.rows;
    const attachment: FakeAttachment = { handlers };
    record.attachments.add(attachment);
    const replay = record.replay();
    if (replay.length > 0) handlers.onOutput(replay);
    let open = true;
    return {
      write: (bytes) => {
        if (!open) return;
        record.inputs.push({ bytes: new Uint8Array(bytes), automatic: true });
        record.program?.write(bytes);
      },
      resize: (cols, rows) => {
        if (!open) return;
        this.daemon.resize(terminal, cols, rows);
      },
      close: () => {
        if (!open) return;
        open = false;
        record.attachments.delete(attachment);
      },
    };
  }

  async end(terminal: string): Promise<EndTerminalResult> {
    this.#assertOpen();
    const record = this.daemon.terminal(terminal);
    if (record.state !== "live") return {};
    record.signals.push("SIGHUP", "SIGTERM", "SIGKILL");
    record.program?.kill("SIGHUP");
    record.program?.kill("SIGTERM");
    record.program?.kill("SIGKILL");
    this.daemon.finishWithSignal(terminal, "SIGKILL");
    return { signal: "SIGKILL", reason: "killed" };
  }

  async removeFinished(terminal: string): Promise<void> {
    this.#assertOpen();
    if (this.daemon.terminals.get(terminal)?.state === "live") throw new Error("terminal still live");
    this.daemon.terminals.delete(terminal);
  }

  onEvent(listener: (event: TerminalHostEvent) => void): () => void {
    return this.daemon.onEvent(listener);
  }

  recognize(env: Readonly<Record<string, string>>): string | undefined {
    const terminal = env[FAKE_TERMINAL_ENV];
    return terminal !== undefined && terminal.length > 0 ? terminal : undefined;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const terminal of this.daemon.terminals.values()) {
      for (const attachment of [...terminal.attachments]) {
        terminal.attachments.delete(attachment);
        attachment.handlers.onClosed({ reason: "detached" });
      }
    }
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error("the fake terminal host is closed");
  }
}
