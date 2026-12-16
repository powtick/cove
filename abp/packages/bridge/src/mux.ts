/**
 * The terminal data plane, kept apart from the control plane.
 *
 * {@link TerminalMux} owns what the bridge does with terminal bytes for
 * clients: per-connection channels, fan-out, an initial picture when a
 * client attaches, per-client backpressure, numbering of input frames,
 * arbitration between someone typing at the local terminal and remote
 * input, and who decides the terminal size. It is pure: no clock, no
 * socket; only bytes, times passed in, and the product's report that a
 * client's sends drained.
 */

import { type Controller, concatBytes, type TerminalDisplay, utf8Encode } from "@agent-bridge/protocol";
import { ModeTracker, modeReplay, type ScreenSnapshot, type TerminalModes } from "@agent-bridge/term";
import { encodeFrame, FrameKind } from "@agent-bridge/wire";

/** Settings of a {@link TerminalMux}. */
export interface TerminalMuxOptions {
  /** Largest frame payload; longer output is split. */
  readonly maxFramePayload: number;
  /** Terminal bytes in flight to one client above which it skips output until it drains. Default 1 MiB. */
  readonly highWater?: number;
  /** Recent output kept per session for a picture without a screen snapshot. Default 64 KiB. */
  readonly replayBytes?: number;
  /** How long a local keystroke holds the terminal. Default 1500 ms. */
  readonly localHoldMs?: number;
  /** Who decides the size: the local window first, or the last client that acted. Default `local_first`. */
  readonly resizePolicy?: "local_first" | "controller";
  /**
   * How initial and resync pictures are built:
   * - `"screen"` (default): draw from the latest screen snapshot when available, else replay recent output.
   * - `"replay"`: replay recent raw PTY bytes (preserving ANSI colors, styles and scrollback) whenever output is buffered, falling back to `ScreenSnapshot` only when none is buffered.
   */
  readonly pictureMode?: "screen" | "replay";
  /**
   * The product's own picture of a session's terminal, when it runs a full emulator for it: what
   * redraws the terminal on a freshly reset one (scrollback, both screens, colors, cursor, modes), at
   * the output the mux has been given so far. Used before `pictureMode`; `undefined` falls back to it.
   */
  readonly draw?: (session: string) => Uint8Array | undefined;
}

/** What the mux asks for. */
export type MuxOutput =
  /** A terminal output frame for one client. */
  | { readonly type: "send"; readonly conn: string; readonly session: string; readonly bytes: Uint8Array }
  /** Bytes for the session's terminal. */
  | { readonly type: "write"; readonly session: string; readonly conn: string; readonly bytes: Uint8Array }
  /** A remote input frame that was not written. */
  | {
      readonly type: "dropped";
      readonly session: string;
      readonly conn: string;
      readonly channel: number;
      readonly frame: number;
      readonly reason: "local_input" | "not_writable" | "session_exited";
    }
  /** Resize the session's terminal. */
  | { readonly type: "display"; readonly session: string; readonly display: TerminalDisplay }
  | { readonly type: "resize"; readonly session: string; readonly cols: number; readonly rows: number }
  /** Tell an attached client the size or controller changed. */
  | { readonly type: "state"; readonly session: string; readonly conn: string; readonly channel: number; readonly cols: number; readonly rows: number; readonly controller: Controller };

/** How a session's terminal looks to clients. */
export interface MuxTerminal {
  readonly writable: boolean;
  readonly cols: number;
  readonly rows: number;
  readonly controller: Controller;
}

interface Attachment {
  readonly channel: number;
  /** Input frames received on this channel so far. */
  frames: number;
  /** Terminal bytes sent since the client last drained. */
  inflight: number;
  /** Output was skipped; the client needs a fresh picture once it drains. */
  paused: boolean;
}

/** Output can start before the launcher reports the terminal's size and permissions. */
export class TerminalOutput {
  readonly modes = new ModeTracker();
  readonly recent: Uint8Array[] = [];
  recentBytes = 0;
  trimmed = false;
}

interface Terminal extends TerminalOutput {
  writable: boolean;
  open: boolean;
  cols: number;
  rows: number;
  /** The local window's size, when the product has one. */
  view?: { cols: number; rows: number };
  controller: Controller;
  screen?: ScreenSnapshot;
  localInputMs?: number;
  /** By connection. */
  readonly attached: Map<string, Attachment>;
}

const DEFAULT_HIGH_WATER = 1 << 20;
const DEFAULT_REPLAY_BYTES = 64 << 10;
const DEFAULT_LOCAL_HOLD_MS = 1500;

/** The terminal data plane. */
export class TerminalMux {
  readonly #maxPayload: number;
  readonly #highWater: number;
  readonly #replayBytes: number;
  readonly #localHoldMs: number;
  readonly #policy: "local_first" | "controller";
  readonly #pictureMode: "screen" | "replay";
  readonly #draw: ((session: string) => Uint8Array | undefined) | undefined;
  readonly #terminals = new Map<string, Terminal>();
  /** Next channel per connection; channels are never reused within a connection. */
  readonly #nextChannel = new Map<string, number>();
  /** The session each attached channel belongs to, by connection: input frames find their terminal without a search. */
  readonly #channels = new Map<string, Map<number, string>>();

  constructor(options: TerminalMuxOptions) {
    this.#maxPayload = options.maxFramePayload;
    this.#highWater = options.highWater ?? DEFAULT_HIGH_WATER;
    this.#replayBytes = options.replayBytes ?? DEFAULT_REPLAY_BYTES;
    this.#localHoldMs = options.localHoldMs ?? DEFAULT_LOCAL_HOLD_MS;
    this.#policy = options.resizePolicy ?? "local_first";
    this.#pictureMode = options.pictureMode ?? "screen";
    this.#draw = options.draw;
  }

  /** A new launch brings its own output state. Taking over the same terminal keeps its picture and modes. */
  open(session: string, spec: { writable: boolean; cols: number; rows: number; localView?: boolean }, starting?: TerminalOutput): void {
    const known = this.#terminals.get(session);
    const controller: Controller = spec.localView && this.#policy === "local_first" ? { kind: "local" } : { kind: "none" };
    const view = spec.localView ? { cols: spec.cols, rows: spec.rows } : undefined;
    this.#terminals.set(session, {
      ...(starting ?? known ?? new TerminalOutput()),
      writable: spec.writable,
      open: true,
      cols: spec.cols,
      rows: spec.rows,
      ...(view ? { view } : {}),
      controller,
      attached: known?.attached ?? new Map(),
    });
  }

  /** The process ended: input is refused from now on; attachments stay so clients keep the last picture. */
  exited(session: string): void {
    const t = this.#terminals.get(session);
    if (t) t.open = false;
  }

  /** Stops carrying a session's terminal. */
  close(session: string): void {
    const t = this.#terminals.get(session);
    if (!t) return;
    for (const [conn, a] of t.attached) this.#channels.get(conn)?.delete(a.channel);
    this.#terminals.delete(session);
  }

  has(session: string): boolean {
    return this.#terminals.has(session);
  }

  /** The session's terminal as clients see it. */
  terminal(session: string): MuxTerminal | undefined {
    const t = this.#terminals.get(session);
    return t ? { writable: t.writable && t.open, cols: t.cols, rows: t.rows, controller: t.controller } : undefined;
  }

  /** Terminal modes the program set. */
  modes(session: string): TerminalModes | undefined {
    return this.#terminals.get(session)?.modes.modes;
  }

  /** The channel `conn` reaches the session's terminal on. */
  channelOf(conn: string, session: string): number | undefined {
    return this.#terminals.get(session)?.attached.get(conn)?.channel;
  }

  /** The session a channel of `conn` belongs to. */
  sessionOfChannel(conn: string, channel: number): string | undefined {
    return this.#channels.get(conn)?.get(channel);
  }

  /** The latest screen, used for pictures from now on. */
  screen(session: string, snapshot: ScreenSnapshot): void {
    const t = this.#terminals.get(session);
    if (t) t.screen = snapshot;
  }

  /** Output from the program: tracked for modes, kept for pictures, sent to every attached client that keeps up. */
  output(session: string, bytes: Uint8Array, starting?: TerminalOutput): MuxOutput[] {
    const t = this.#terminals.get(session);
    const output = starting ?? t;
    if (!output || bytes.length === 0) return [];
    output.modes.feed(bytes);
    this.#remember(output, bytes);
    if (!t) return [];
    const out: MuxOutput[] = [];
    for (const [conn, a] of t.attached) {
      if (a.paused || a.inflight + bytes.length > this.#highWater) {
        a.paused = true;
        continue;
      }
      out.push(...this.#frames(conn, session, a, bytes));
    }
    return out;
  }

  /**
   * Attaches a client on a new channel and returns it with the initial
   * picture (sent right after the answer that names the channel).
   */
  attach(conn: string, session: string): { channel: number; picture: MuxOutput[] } | undefined {
    const t = this.#terminals.get(session);
    if (!t) return undefined;
    const channel = this.#nextChannel.get(conn) ?? 1;
    if (channel > 0xffff) return undefined;
    this.#nextChannel.set(conn, channel + 1);
    const a: Attachment = { channel, frames: 0, inflight: 0, paused: false };
    this.#unindex(conn, t);
    t.attached.set(conn, a);
    let channels = this.#channels.get(conn);
    if (!channels) {
      channels = new Map();
      this.#channels.set(conn, channels);
    }
    channels.set(channel, session);
    return { channel, picture: this.#picture(conn, session, t, a) };
  }

  /**
   * Detaches a client from one session's terminal. A client that had control
   * gives it back as when it disconnects: to the local window under
   * `local_first` (its size restored), else to no one; attached clients hear
   * about it.
   */
  detach(conn: string, session: string): MuxOutput[] {
    const t = this.#terminals.get(session);
    if (!t) return [];
    this.#unindex(conn, t);
    t.attached.delete(conn);
    return this.#release(conn, session, t);
  }

  /** A client went away. */
  disconnect(conn: string): MuxOutput[] {
    const out: MuxOutput[] = [];
    for (const [session, t] of this.#terminals) {
      t.attached.delete(conn);
      out.push(...this.#release(conn, session, t));
    }
    this.#nextChannel.delete(conn);
    this.#channels.delete(conn);
    return out;
  }

  /** Forgets the channel `conn` had on this terminal, if any. */
  #unindex(conn: string, t: Terminal): void {
    const a = t.attached.get(conn);
    if (a) this.#channels.get(conn)?.delete(a.channel);
  }

  /** `conn` no longer controls the terminal, if it did. */
  #release(conn: string, session: string, t: Terminal): MuxOutput[] {
    if (t.controller.kind !== "client" || t.controller.conn !== conn) return [];
    t.controller = t.view && this.#policy === "local_first" ? { kind: "local" } : { kind: "none" };
    return [...this.#restoreView(session, t), ...this.#states(session, t)];
  }

  /** Everything sent to `conn` drained; paused attachments get a fresh picture. */
  drained(conn: string): MuxOutput[] {
    const out: MuxOutput[] = [];
    for (const [session, t] of this.#terminals) {
      const a = t.attached.get(conn);
      if (!a) continue;
      a.inflight = 0;
      if (!a.paused) continue;
      a.paused = false;
      out.push(...this.#picture(conn, session, t, a));
    }
    return out;
  }

  /** The local user typed: they hold the floor, and under `local_first` take control back. */
  localInput(session: string, nowMs: number): MuxOutput[] {
    const t = this.#terminals.get(session);
    if (!t) return [];
    t.localInputMs = nowMs;
    if (this.#policy !== "local_first" || !t.view || t.controller.kind === "local") return [];
    t.controller = { kind: "local" };
    return [...this.#restoreView(session, t), ...this.#states(session, t)];
  }

  /** Whether the local user holds the floor. */
  localActive(session: string, nowMs: number): boolean {
    const at = this.#terminals.get(session)?.localInputMs;
    return at !== undefined && nowMs - at < this.#localHoldMs;
  }

  /**
   * An input frame on a channel of `conn`. Frames are numbered per channel
   * from 1; a frame that is not written is reported by its number. Under the
   * `controller` policy, typing makes the client the controller.
   * A session `permitted` refuses (it does not offer remote terminal input)
   * gets the frame dropped as `not_writable`.
   */
  input(conn: string, channel: number, bytes: Uint8Array, nowMs: number, permitted: (session: string) => boolean = () => true): MuxOutput[] {
    const session = this.sessionOfChannel(conn, channel);
    const t = session === undefined ? undefined : this.#terminals.get(session);
    const a = t?.attached.get(conn);
    if (!t || !a || session === undefined) return [];
    const frame = ++a.frames;
    if (!t.open) return [{ type: "dropped", session, conn, channel, frame, reason: "session_exited" }];
    if (!t.writable || !permitted(session)) return [{ type: "dropped", session, conn, channel, frame, reason: "not_writable" }];
    if (this.localActive(session, nowMs)) return [{ type: "dropped", session, conn, channel, frame, reason: "local_input" }];
    const out: MuxOutput[] = [{ type: "write", session, conn, bytes }];
    if (this.#policy === "controller" && !(t.controller.kind === "client" && t.controller.conn === conn)) {
      t.controller = { kind: "client", conn };
      out.push(...this.#states(session, t));
    }
    return out;
  }

  /** The PTY has this size now. */
  ptyResized(session: string, cols: number, rows: number): MuxOutput[] {
    const t = this.#terminals.get(session);
    if (!t || (t.cols === cols && t.rows === rows)) return [];
    t.cols = cols;
    t.rows = rows;
    return this.#states(session, t);
  }

  /** The local window has this size; under `local_first` it is the size while the local side controls. */
  viewResized(session: string, cols: number, rows: number): MuxOutput[] {
    const t = this.#terminals.get(session);
    if (!t) return [];
    t.view = { cols, rows };
    if (this.#policy !== "local_first") return [];
    if (t.controller.kind === "none") t.controller = { kind: "local" };
    return t.controller.kind === "local" ? this.#resizeTo(session, t, cols, rows) : [];
  }

  /** A client takes control of the size. Refused while the local user types. */
  takeControl(conn: string, session: string, size: { cols?: number | undefined; rows?: number | undefined; display?: TerminalDisplay | undefined }, nowMs: number): MuxOutput[] | "not_controller" {
    const t = this.#terminals.get(session);
    if (!t) return [];
    if (this.localActive(session, nowMs)) return "not_controller";
    t.controller = { kind: "client", conn };
    const out = this.#states(session, t);
    if (size.display) out.push({ type: "display", session, display: size.display });
    if (size.cols !== undefined && size.rows !== undefined) out.push(...this.#resizeTo(session, t, size.cols, size.rows));
    return out;
  }

  /** A client resizes. Only the controller may (under `controller`, resizing makes it the controller). */
  clientResize(conn: string, session: string, cols: number, rows: number, nowMs: number, display?: TerminalDisplay): MuxOutput[] | "not_controller" {
    const t = this.#terminals.get(session);
    if (!t) return [];
    const isController = t.controller.kind === "client" && t.controller.conn === conn;
    if (!isController) {
      if (this.#policy !== "controller" || this.localActive(session, nowMs)) return "not_controller";
      t.controller = { kind: "client", conn };
    }
    const out = this.#resizeTo(session, t, cols, rows);
    if (out.length === 0) out.push(...this.#states(session, t));
    if (display) out.unshift({ type: "display", session, display });
    return out;
  }

  #resizeTo(session: string, t: Terminal, cols: number, rows: number): MuxOutput[] {
    if (t.cols === cols && t.rows === rows) return [];
    return [{ type: "resize", session, cols, rows }];
  }

  #restoreView(session: string, t: Terminal): MuxOutput[] {
    return t.view ? this.#resizeTo(session, t, t.view.cols, t.view.rows) : [];
  }

  #states(session: string, t: Terminal): MuxOutput[] {
    return [...t.attached].map(([conn, a]) => ({ type: "state", session, conn, channel: a.channel, cols: t.cols, rows: t.rows, controller: t.controller }));
  }

  #remember(t: TerminalOutput, bytes: Uint8Array): void {
    t.recent.push(bytes);
    t.recentBytes += bytes.length;
    while (t.recent.length > 1 && t.recentBytes - t.recent[0]!.length >= this.#replayBytes) {
      t.recentBytes -= t.recent.shift()!.length;
      t.trimmed = true;
    }
  }

  #frames(conn: string, session: string, a: Attachment, bytes: Uint8Array): MuxOutput[] {
    const out: MuxOutput[] = [];
    for (let at = 0; at < bytes.length; at += this.#maxPayload) {
      out.push({ type: "send", conn, session, bytes: encodeFrame(FrameKind.TerminalOutput, a.channel, bytes.subarray(at, at + this.#maxPayload)) });
    }
    a.inflight += bytes.length;
    return out;
  }

  #picture(conn: string, session: string, t: Terminal, a: Attachment): MuxOutput[] {
    const drawn = this.#draw?.(session);
    if (drawn !== undefined) return this.#frames(conn, session, a, concatBytes(utf8Encode("\x1bc"), modeReplay(t.modes.modes), drawn));
    if (this.#pictureMode === "replay" && t.recentBytes > 0) {
      const raw = concatBytes(...t.recent);
      if (!t.trimmed && raw.length <= this.#replayBytes) {
        // Untrimmed stream from byte 0: full reset + exact raw PTY bytes reproduces colors, modes and scrollback byte for byte.
        return this.#frames(conn, session, a, concatBytes(utf8Encode("\x1bc"), raw));
      }
      const body = replayTail(raw, this.#replayBytes, false);
      return this.#frames(conn, session, a, concatBytes(utf8Encode("\x1bc"), modeReplay(t.modes.modes), body));
    }
    const body = t.screen ? renderScreen(t.screen) : replayTail(concatBytes(...t.recent), this.#replayBytes, !t.trimmed);
    // A full reset first, then the program's modes: the client starts its emulator from scratch.
    const bytes = concatBytes(utf8Encode("\x1bc"), modeReplay(t.modes.modes), body);
    return this.#frames(conn, session, a, bytes);
  }
}

const enc = (text: string) => utf8Encode(text);

/**
 * Draws a screen snapshot from scratch: reset attributes, switch to the
 * alternate screen when the snapshot is on it, clear, write every row at
 * its place, then restore the cursor position, its visibility and the title.
 */
export function renderScreen(screen: ScreenSnapshot): Uint8Array {
  let out = "\x1b[0m";
  out += screen.alt_screen ? "\x1b[?1049h" : "\x1b[?1049l";
  out += "\x1b[H\x1b[2J";
  screen.lines.forEach((line, row) => {
    if (line !== "") out += `\x1b[${row + 1};1H${line}`;
  });
  out += `\x1b[${screen.cursor.row + 1};${screen.cursor.col + 1}H`;
  out += screen.cursor.visible === false ? "\x1b[?25l" : "\x1b[?25h";
  if (screen.title !== undefined) out += `\x1b]0;${screen.title}\x07`;
  return enc(out);
}

/**
 * Recent output as a best-effort picture when there is no screen snapshot:
 * a cleared screen, then at most `limit` bytes of the output, starting after
 * the first line break when it does not reach back to the start.
 */
export function replayTail(output: Uint8Array, limit: number, complete: boolean): Uint8Array {
  let tail = output;
  if (tail.length > limit) {
    tail = tail.subarray(tail.length - limit);
    complete = false;
  }
  if (!complete) tail = tail.subarray(tail.indexOf(0x0a) + 1);
  return concatBytes(enc("\x1b[0m\x1b[H\x1b[2J"), tail);
}
