// One agent process in a PTY, as the product runs it: output to the bridge
// in windows, screens when they settle, OSC 7501 reports seen, keys and
// bytes written back. The recorder (recorder.ts) owns the processes.
import type { TerminalQuirks } from "@agent-bridge/adapter";
import { concatBytes, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { ModeTracker, OscScanner } from "@agent-bridge/term";

import { Emulator } from "./emulator.js";
import type { Recorder } from "./recorder.js";
import { latin1, type ScrubStream } from "./scrub.js";

/** What starting an agent process takes. */
export interface ProcessSpec {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/** An OSC 7501 report seen in a terminal. */
export interface SeenOsc {
  readonly at: number;
  readonly state: string;
  readonly kind?: string;
}

/**
 * Output that asks the terminal something (DA, DSR, DECRQM, XTVERSION, the
 * Kitty keyboard query, OSC 10/11) or carries OSC 7501: it goes to the bridge
 * at once, so no answer and no status report waits for the output window.
 */
const URGENT = /\x1b\[[>?=]?[\d;]*(?:c|n|\$p|q|u)|\x1b\]1[01];\?|\x1b\]7501;/;
/** Output collected beyond this goes to the bridge without waiting for the window. */
const MAX_PENDING = 32 << 10;

/**
 * One agent process in a PTY, bridged as a session.
 *
 * Its output reaches the bridge in windows (`outputWindowMs`), as a product
 * that batches terminal writes does: a TUI that redraws thirty times a
 * second would otherwise make one input per frame. Anything the product
 * hands the bridge for the same session (typed input, hooks, client bytes)
 * first flushes the window, so the bridge sees the output in the order it
 * came. Screens are fed when the screen has been still for `screenQuietMs`,
 * or every `screenMaxWaitMs` while it keeps changing, and only when they
 * differ from the last one fed.
 */
export class AgentProcess {
  readonly emulator: Emulator;
  readonly modes = new ModeTracker();
  readonly osc = new OscScanner();
  readonly oscSeen: SeenOsc[] = [];
  readonly stream: ScrubStream;
  readonly exited: Promise<number | null>;
  exitCode: number | null | undefined;
  #proc: import("bun").Subprocess;
  #pending: Uint8Array[] = [];
  #pendingBytes = 0;
  #outputTimer: ReturnType<typeof setTimeout> | undefined;
  #screenTimer: ReturnType<typeof setTimeout> | undefined;
  #lastScreen = "";
  /** When the screen changed first and last since the last snapshot was fed. */
  #dirtySince: number | undefined;
  #changedAt = 0;

  /** The session the process belongs to (rebound when the bridge opens an observed one). */
  session: string;
  /** Whether the bridge sees this terminal (not for a session the user started outside the product). */
  readonly bridged: boolean;

  constructor(
    private readonly rec: Recorder,
    session: string,
    spec: ProcessSpec,
    size: { cols: number; rows: number },
    quirks: TerminalQuirks | undefined,
    bridged = true,
  ) {
    this.session = session;
    this.bridged = bridged;
    this.stream = rec.scrubber.stream();
    this.emulator = new Emulator({
      cols: size.cols,
      rows: size.rows,
      ...(quirks ? { quirks } : {}),
      answer: (data) => this.#write(utf8Encode(data)),
      changed: () => this.#screenChanged(),
    });
    this.#proc = Bun.spawn([...spec.argv], {
      cwd: spec.cwd,
      env: { ...spec.env },
      // Its own process group: ending the group ends the agent's own children too.
      detached: true,
      terminal: {
        cols: size.cols,
        rows: size.rows,
        data: (_term, data) => this.#output(data.slice()),
      },
    });
    this.exited = this.#proc.exited.then(async (code) => {
      this.exitCode = code;
      await this.flushOutput(true);
      this.rec.poke();
      return code;
    });
  }

  get alive(): boolean {
    return this.exitCode === undefined;
  }

  /** The process's own id (it leads its own process group). */
  get pid(): number {
    return this.#proc.pid;
  }

  /** The latest OSC 7501 state. */
  get state(): string | undefined {
    return this.oscSeen.at(-1)?.state;
  }

  #output(bytes: Uint8Array): void {
    this.modes.feed(bytes);
    for (const found of this.osc.push(bytes)) {
      const m = found.message;
      if (m.ok && m.value.type === "report") this.oscSeen.push({ at: Date.now(), state: m.value.report.state, ...(m.value.report.kind ? { kind: m.value.report.kind } : {}) });
    }
    if (this.bridged) {
      const clean = this.stream.push(bytes);
      if (clean.length > 0) {
        this.#pending.push(clean);
        this.#pendingBytes += clean.length;
      }
      // The bridge first (it answers the OSC 7501 probe), then the emulator (its answers come after parsing).
      if (this.#pendingBytes >= MAX_PENDING || (bytes.includes(0x1b) && URGENT.test(latin1(bytes)))) void this.flushOutput();
      else this.#armOutput();
    }
    this.emulator.feed(bytes);
    this.rec.poke();
  }

  #armOutput(): void {
    if (this.#outputTimer !== undefined || (this.#pendingBytes === 0 && !this.stream.holding)) return;
    this.#outputTimer = setTimeout(() => {
      this.#outputTimer = undefined;
      void this.flushOutput(true);
    }, this.rec.outputWindowMs);
  }

  /**
   * Hands the output collected so far to the bridge. With `held`, also the
   * bytes the scrubber holds back because they may begin a match (the window
   * ended without more output).
   */
  flushOutput(held = false): Promise<void> {
    if (this.#outputTimer !== undefined) {
      clearTimeout(this.#outputTimer);
      this.#outputTimer = undefined;
    }
    if (held) {
      const rest = this.stream.flush();
      if (rest.length > 0) {
        this.#pending.push(rest);
        this.#pendingBytes += rest.length;
      }
    }
    let sent: Promise<void> = Promise.resolve();
    if (this.#pendingBytes > 0 && this.bridged) sent = this.rec.bridge.onTerminalOutput(this.session, concatBytes(...this.#pending));
    this.#pending = [];
    this.#pendingBytes = 0;
    this.#armOutput();
    return sent;
  }

  #screenChanged(): void {
    this.rec.poke();
    if (!this.bridged || !this.alive) return;
    const now = Date.now();
    this.#changedAt = now;
    this.#dirtySince ??= now;
    if (this.#screenTimer !== undefined) clearTimeout(this.#screenTimer);
    const due = Math.min(this.#changedAt + this.rec.screenQuietMs, this.#dirtySince + this.rec.screenMaxWaitMs);
    this.#screenTimer = setTimeout(
      () => {
        this.#screenTimer = undefined;
        this.flushScreen();
      },
      Math.max(0, due - now),
    );
  }

  /** Feeds the bridge the screen as it is now, if it changed since the last one fed (after the output that drew it). */
  flushScreen(): void {
    if (this.#screenTimer !== undefined) {
      clearTimeout(this.#screenTimer);
      this.#screenTimer = undefined;
    }
    if (this.#dirtySince === undefined) return;
    this.#dirtySince = undefined;
    if (!this.alive || !this.bridged) return;
    void this.flushOutput();
    const snapshot = this.rec.scrubScreen(this.emulator.snapshot());
    const json = JSON.stringify(snapshot);
    if (json === this.#lastScreen) return;
    this.#lastScreen = json;
    void this.rec.bridge.onScreen(this.session, snapshot);
  }

  /** Writes to the PTY without telling the bridge (emulator answers, bridge writes). */
  #write(bytes: Uint8Array): void {
    if (this.alive) this.#proc.terminal?.write(bytes);
  }

  /** Bytes from the bridge (probe answers, step machines, clients). */
  fromBridge(bytes: Uint8Array): void {
    // What the bridge's step machines typed, readable, for the recorder's log.
    const shown = JSON.stringify(utf8Decode(bytes).replace(/\x1b\[20[01]~/g, "")).slice(1, -1);
    this.rec.log(`bridge writes "${shown.length > 120 ? `${shown.slice(0, 117)}...` : shown}"`);
    this.#write(this.rec.scrubber.unscrubBytes(bytes));
  }

  /** Bytes typed by the local user: the bridge is told someone types (after what the screen showed when the key was pressed). */
  type(bytes: Uint8Array): void {
    if (!this.alive) return;
    void this.flushOutput();
    this.flushScreen();
    this.#write(bytes);
    if (this.bridged) void this.rec.bridge.onLocalInput(this.session);
  }

  resize(cols: number, rows: number): void {
    if (!this.alive) return;
    this.#proc.terminal?.resize(cols, rows);
    this.emulator.resize(cols, rows);
  }

  /** Ends the process and everything it started (the whole process group). */
  kill(signal: NodeJS.Signals = "SIGTERM"): void {
    if (!this.alive) return;
    try {
      process.kill(-this.pid, signal);
    } catch {
      try {
        this.#proc.kill(signal);
      } catch {
        // already gone
      }
    }
  }

  close(): void {
    if (this.#screenTimer !== undefined) clearTimeout(this.#screenTimer);
    if (this.#outputTimer !== undefined) clearTimeout(this.#outputTimer);
    this.emulator.close();
    try {
      this.#proc.terminal?.close();
    } catch {
      // already closed
    }
  }
}
