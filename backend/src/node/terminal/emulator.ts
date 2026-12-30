// The node's terminal emulator for one session: a headless xterm.js that keeps the agent's screen with
// its scrollback, as the terminal on a desk would. It gives the adapters their screen snapshots, draws
// the picture a client gets when it attaches (24-bit color, both screens, scrollback, modes, cursor),
// and answers the agent's terminal queries (ABP terminal.md, "Terminal queries: who answers").
//
// Parsing is asynchronous: `feed` takes a callback that runs right after those bytes are parsed, before
// the next chunk is. Whoever hands output on (to the bridge) does it there, so what the bridge has been
// given and what the emulator has parsed are the same bytes whenever a picture is drawn.

import { isDeepStrictEqual } from "node:util";
import type { TerminalQuery, TerminalQuirks } from "@agent-bridge/adapter";
import { concatBytes, type TerminalDisplay, utf8Encode } from "@agent-bridge/protocol";
import { ModeTracker, modeReplay, type ScreenSnapshot, type StyleRun } from "@agent-bridge/term";
import { SerializeAddon } from "@xterm/addon-serialize";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { Terminal } from "@xterm/headless";

import type { Scheduler, TimerHandle } from "../../platform/clock.js";
import { DEFAULT_TERMINAL_DISPLAY, NODE_TERMINAL_SCROLLBACK, TERMINAL_FRAME_TIMEOUT_MS } from "../../shared/constants.js";

/** The same xterm identity for every viewer. */
const ANSWERS = {
  da1: "\x1b[?62;22c",
  da2: "\x1b[>1;10;0c",
  xtversion: "\x1bP>|xterm(390)\x1b\\",
} as const;

function oscColor(code: number, hex: string): string {
  const rgb = [1, 3, 5].map((i) => hex.slice(i, i + 2).repeat(2)).join("/");
  return `\x1b]${code};rgb:${rgb}\x1b\\`;
}

/** The OSC the bridge's probe uses; only the bridge answers it. */
const OSC_PROBE = 7501;

// An unfinished mode sequence can straddle the point where the bridge starts following the stream.
// ModeTracker accepts up to 64 parameter bytes after ESC [.
const MODE_PREFIX_LIMIT = 2 + 64;
const SYNC_MODE = 2026;
const SYNC_BEGIN = `\x1b[?${SYNC_MODE}h`;
const SYNC_END = `\x1b[?${SYNC_MODE}l`;

interface Reply {
  /** What was asked, for the adapter's quirks; `other` is never held back. */
  readonly query: TerminalQuery | "other";
  readonly text: string;
}

type Params = (number | number[])[];

const first = (params: Params): number => {
  const p = params[0];
  return typeof p === "number" ? p : 0;
};

export class NodeTerminal {
  readonly #term: Terminal;
  /** Also keep the keyboard and mouse flags that xterm does not expose. */
  readonly #modes = new ModeTracker();
  readonly #modeTail = new Uint8Array(MODE_PREFIX_LIMIT);
  readonly #serializer = new SerializeAddon();
  readonly #replies: Reply[] = [];
  /** The query xterm is answering by itself right now, so its answer is filed under it. */
  #answering: TerminalQuery | undefined;
  #display = DEFAULT_TERMINAL_DISPLAY;
  #title: string | undefined;
  #cursorVisible = true;
  #closed = false;
  #frames?: { scheduler: Scheduler; publish: (snapshot: ScreenSnapshot) => void };
  #frameTimer: TimerHandle | undefined;
  #expired = false;
  readonly #completed: ScreenSnapshot[] = [];

  constructor(cols: number, rows: number, scrollback = NODE_TERMINAL_SCROLLBACK) {
    this.#term = new Terminal({ cols: Math.max(1, cols), rows: Math.max(1, rows), scrollback, allowProposedApi: true });
    this.#term.loadAddon(this.#serializer);
    // Match the terminal host's mode 2027 and the viewer, including joined emoji.
    this.#term.loadAddon(new UnicodeGraphemesAddon());
    this.#term.unicode.activeVersion = "15-graphemes";
    this.#term.onTitleChange((title) => {
      this.#title = title;
    });
    this.#term.onData((text) => {
      if (!this.#closed) this.#replies.push({ query: this.#answering ?? "other", text });
      this.#answering = undefined;
    });
    this.#handleQueries();
  }

  get cols(): number {
    return this.#term.cols;
  }

  get rows(): number {
    return this.#term.rows;
  }

  /** Parses output the program wrote; `parsed` runs right after, in order with every other write. */
  feed(bytes: Uint8Array, parsed?: () => void): void {
    if (this.#closed) return;
    // xterm keeps the array until it is parsed: a copy, in case the caller reuses its buffer.
    const copy = bytes.slice();
    this.#term.write(copy, () => {
      this.#modes.feed(copy);
      const tail = copy.subarray(-MODE_PREFIX_LIMIT);
      this.#modeTail.copyWithin(0, tail.length);
      this.#modeTail.set(tail, MODE_PREFIX_LIMIT - tail.length);
      parsed?.();
      if (!this.#frames || this.#closed) return;
      // A clear after the last delimiter must not overwrite the finished frame, even
      // when the next opening marker won't finish parsing until another write.
      const last = this.#completed.at(-1);
      for (const frame of this.#completed) this.#frames.publish(frame);
      this.#completed.length = 0;
      if (last && !this.#term.modes.synchronizedOutputMode) {
        if (String.fromCharCode(...this.#modeTail).endsWith(SYNC_END)) return;
        const current = this.snapshot();
        if (!isDeepStrictEqual(current, last)) this.#frames.publish(current);
        return;
      }
      // A chunk containing only a prefix of the opening marker has painted nothing.
      if (copy.length < SYNC_BEGIN.length) {
        const prefix = this.#modePrefix();
        if (prefix.length >= copy.length && SYNC_BEGIN.startsWith(prefix)) return;
      }
      this.publishFrame();
    });
  }

  /** Start observing after the host's initial paint. xterm parses CSI parameters across arbitrary writes. */
  watchFrames(scheduler: Scheduler, publish: (snapshot: ScreenSnapshot) => void): void {
    this.#frames = { scheduler, publish };
    this.#term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
      if (params.includes(SYNC_MODE) && this.#term.modes.synchronizedOutputMode) {
        // Save each frame at its delimiter, before even a clear preceding the next
        // opening marker. Hand these pictures on after the bytes in the write callback.
        this.#completed.push(this.snapshot());
        this.#cancelFrameTimer();
      }
      return false;
    });
    this.#term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
      if (params.includes(SYNC_MODE)) this.#expired = false;
      return false;
    });
    if (this.#term.modes.synchronizedOutputMode) this.#holdFrame();
  }

  /** A bridge observation is absent during a repaint. Replaying an old picture would wake a waiting step. */
  frame(): ScreenSnapshot | undefined {
    if (this.#closed || (this.#term.modes.synchronizedOutputMode && !this.#expired)) return;
    return this.snapshot();
  }

  publishFrame(): void {
    if (!this.#frames || this.#closed) return;
    const frame = this.frame();
    if (!frame) return this.#holdFrame();
    this.#cancelFrameTimer();
    this.#frames.publish(frame);
  }

  #holdFrame(): void {
    this.#frameTimer ??= this.#frames?.scheduler.scheduleOnce(() => {
      this.#frameTimer = undefined;
      this.#expired = true;
      this.publishFrame();
    }, TERMINAL_FRAME_TIMEOUT_MS);
  }

  #cancelFrameTimer(): void {
    this.#frameTimer?.cancel();
    this.#frameTimer = undefined;
  }

  #modePrefix(): string {
    return /\x1b(?:\[(?:[?<=>][0-9;]*)?)?$/u.exec(String.fromCharCode(...this.#modeTail))?.[0] ?? "";
  }

  /** Start the bridge's input encoder at this exact parse boundary, without replaying text or queries. */
  modeBytes(target: "new" | "existing"): Uint8Array {
    const { applicationCursorKeysMode: applicationCursor, bracketedPasteMode: bracketedPaste } = this.#term.modes;
    const prefix = this.#modePrefix();
    if (target === "existing") {
      // Set both DEC modes explicitly on an existing mux. Replaying a Kitty push would grow its stack.
      return utf8Encode(`\x1b[?1${applicationCursor ? "h" : "l"}\x1b[?2004${bracketedPaste ? "h" : "l"}${prefix}`);
    }
    return concatBytes(modeReplay({ ...this.#modes.modes, applicationCursor, bracketedPaste }), utf8Encode(prefix));
  }

  /** Resolves once everything fed so far is parsed. */
  settled(): Promise<void> {
    return new Promise((resolve) => this.after(resolve));
  }

  /** Runs `fn` once everything fed so far is parsed (and its callbacks ran). */
  after(fn: () => void): void {
    if (this.#closed) fn();
    else this.#term.write("", fn);
  }

  /** Keep queries already queued for parsing on their original palette. */
  setDisplay(display: TerminalDisplay): void {
    this.after(() => {
      this.#display = display;
    });
  }

  /** Changes the size once what was fed before is parsed (it was written for the old size); `done` runs then. */
  resize(cols: number, rows: number, done?: () => void): void {
    if (this.#closed) return;
    this.#term.write("", () => {
      if (cols > 0 && rows > 0 && (cols !== this.#term.cols || rows !== this.#term.rows)) this.#term.resize(cols, rows);
      done?.();
    });
  }

  /** The visible screen, with the dim, inverse and bold runs the adapters read. */
  snapshot(): ScreenSnapshot {
    const buffer = this.#term.buffer.active;
    const lines: string[] = [];
    const styles: StyleRun[][] = [];
    let styled = false;
    for (let row = 0; row < this.#term.rows; row++) {
      const line = buffer.getLine(buffer.viewportY + row);
      const text = line?.translateToString(true) ?? "";
      lines.push(text);
      const runs = line ? this.#runs(line, [...text].length) : [];
      if (runs.length > 0) styled = true;
      styles.push(runs);
    }
    return {
      cols: this.#term.cols,
      rows: this.#term.rows,
      lines,
      cursor: { row: buffer.cursorY, col: buffer.cursorX, ...(this.#cursorVisible ? {} : { visible: false }) },
      ...(buffer.type === "alternate" ? { alt_screen: true } : {}),
      ...(this.#title ? { title: this.#title } : {}),
      ...(styled ? { styles } : {}),
    };
  }

  /** The last `count` lines the program wrote, scrollback included, as plain text; a line wrapped over several rows is one. */
  tail(count: number): string[] {
    if (this.#closed) return [];
    const buffer = this.#term.buffer.active;
    const lines: string[] = [];
    let rest = "";
    for (let row = buffer.baseY + this.#term.rows - 1; row >= 0 && lines.length < count; row--) {
      const line = buffer.getLine(row);
      if (line === undefined) continue;
      rest = line.translateToString(rest === "") + rest;
      if (line.isWrapped) continue;
      if (rest !== "" || lines.length > 0) lines.unshift(rest);
      rest = "";
    }
    return lines;
  }

  /**
   * Everything that redraws the terminal on a freshly reset one: the scrollback and the normal screen,
   * the alternate screen when it is up, styles and colors, the cursor and the modes.
   */
  picture(): Uint8Array {
    if (this.#closed) return new Uint8Array();
    let tail = "";
    if (!this.#cursorVisible) tail += "\x1b[?25l";
    if (this.#title) tail += `\x1b]0;${this.#title}\x07`;
    return concatBytes(utf8Encode(this.#serializer.serialize()), utf8Encode(tail));
  }

  /** Answers to queries since the last call, in order; kinds the adapter says never to answer are left out. */
  takeReplies(quirks?: TerminalQuirks): Uint8Array {
    if (this.#replies.length === 0) return new Uint8Array();
    let out = "";
    for (const reply of this.#replies.splice(0)) {
      if (reply.query !== "other" && quirks?.answer?.[reply.query] === "never") continue;
      out += reply.text;
    }
    return out.length === 0 ? new Uint8Array() : utf8Encode(out);
  }

  dispose(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#cancelFrameTimer();
    this.#replies.length = 0;
    this.#term.dispose();
  }

  #handleQueries(): void {
    const p = this.#term.parser;
    const reply = (query: TerminalQuery, text: string) => {
      this.#replies.push({ query, text });
      return true;
    };
    // xterm answers these itself, correctly (the cursor position, a mode's state): filed under their kind.
    const native = (query: TerminalQuery) => () => {
      this.#answering = query;
      return false;
    };
    p.registerCsiHandler({ final: "c" }, (params) => params.length <= 1 && first(params) === 0 && reply("da1", ANSWERS.da1));
    p.registerCsiHandler({ prefix: ">", final: "c" }, () => reply("da2", ANSWERS.da2));
    p.registerCsiHandler({ final: "n" }, (params) => {
      if (first(params) === 5 || first(params) === 6) this.#answering = "dsr_cursor";
      return false;
    });
    p.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, native("decrqm"));
    p.registerCsiHandler({ intermediates: "$", final: "p" }, native("decrqm"));
    p.registerCsiHandler({ prefix: ">", final: "q" }, () => reply("xtversion", ANSWERS.xtversion));
    // No Kitty keyboard protocol here: its query goes unanswered, whatever the adapter says.
    p.registerCsiHandler({ prefix: "?", final: "u" }, () => true);
    for (const [code, key] of [
      [10, "fg"],
      [11, "bg"],
      [12, "cursor"],
    ] as const) {
      p.registerOscHandler(code, (data) => data === "?" && reply("osc_color", oscColor(code, this.#display[key])));
    }
    p.registerOscHandler(OSC_PROBE, () => true);
    // DECTCEM, watched without taking the sequence.
    const cursor = (visible: boolean) => (params: Params) => {
      if (params.includes(25)) this.#cursorVisible = visible;
      return false;
    };
    p.registerCsiHandler({ prefix: "?", final: "h" }, cursor(true));
    p.registerCsiHandler({ prefix: "?", final: "l" }, cursor(false));
    // A full reset shows the cursor again.
    p.registerEscHandler({ final: "c" }, () => {
      this.#cursorVisible = true;
      return false;
    });
  }

  #runs(line: NonNullable<ReturnType<Terminal["buffer"]["active"]["getLine"]>>, limit: number): StyleRun[] {
    const runs: StyleRun[] = [];
    const cell = this.#term.buffer.active.getNullCell();
    let cp = 0;
    let run: { start: number; length: number; dim: boolean; inverse: boolean; bold: boolean } | undefined;
    for (let x = 0; x < this.#term.cols && cp < limit; x++) {
      line.getCell(x, cell);
      if (cell.getWidth() === 0) continue;
      const n = [...(cell.getChars() || " ")].length;
      const dim = cell.isDim() !== 0;
      const inverse = cell.isInverse() !== 0;
      const bold = cell.isBold() !== 0;
      if (dim || inverse || bold) {
        if (run && run.dim === dim && run.inverse === inverse && run.bold === bold && run.start + run.length === cp) run.length += n;
        else {
          if (run) runs.push(compact(run));
          run = { start: cp, length: n, dim, inverse, bold };
        }
      } else if (run) {
        runs.push(compact(run));
        run = undefined;
      }
      cp += n;
    }
    if (run) runs.push(compact({ ...run, length: Math.min(run.length, limit - run.start) }));
    return runs;
  }
}

function compact(run: { start: number; length: number; dim: boolean; inverse: boolean; bold: boolean }): StyleRun {
  return { start: run.start, length: run.length, ...(run.dim ? { dim: true } : {}), ...(run.inverse ? { inverse: true } : {}), ...(run.bold ? { bold: true } : {}) };
}
