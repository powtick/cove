// The product's terminal emulator when nobody watches: a headless emulator
// that keeps the agent's screen and answers its terminal queries, as the
// user's terminal would (adapter.md, "Kitty keyboard protocol and terminal
// queries"). Queries the adapter says never to answer are swallowed. The
// OSC 7501 probe is never answered here; the bridge answers it.
import type { TerminalQuery, TerminalQuirks } from "@agent-bridge/adapter";
import type { ScreenSnapshot, StyleRun } from "@agent-bridge/term";
import { Terminal } from "@xterm/headless";

export interface EmulatorOptions {
  readonly cols: number;
  readonly rows: number;
  readonly quirks?: TerminalQuirks;
  /** Answers to queries, to be written to the program. */
  readonly answer: (bytes: string) => void;
  /** Called after output was parsed and the screen may have changed. */
  readonly changed?: () => void;
}

/** Name the emulator gives itself in an XTVERSION answer. */
const NAME = "abp-record 1.0";

export class Emulator {
  readonly #term: Terminal;
  readonly #options: EmulatorOptions;
  #title: string | undefined;
  #cursorVisible = true;
  #closed = false;

  constructor(options: EmulatorOptions) {
    this.#options = options;
    this.#term = new Terminal({ cols: options.cols, rows: options.rows, scrollback: 0, allowProposedApi: true });
    this.#term.onTitleChange((title) => {
      this.#title = title;
    });
    const p = this.#term.parser;
    const never = (q: TerminalQuery) => options.quirks?.answer?.[q] === "never";
    // DECTCEM, observed without consuming the sequence.
    const dectcem = (visible: boolean) => (params: (number | number[])[]) => {
      if (params.some((v) => v === 25)) this.#cursorVisible = visible;
      return false;
    };
    p.registerCsiHandler({ prefix: "?", final: "h" }, dectcem(true));
    p.registerCsiHandler({ prefix: "?", final: "l" }, dectcem(false));
    // Queries the emulator answers itself: swallowed when the adapter says never.
    p.registerCsiHandler({ final: "c" }, (params) => params.length <= 1 && (params[0] ?? 0) === 0 && never("da1"));
    p.registerCsiHandler({ prefix: ">", final: "c" }, () => never("da2"));
    p.registerCsiHandler({ final: "n" }, (params) => params[0] === 6 && never("dsr_cursor"));
    p.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => never("decrqm"));
    // Queries it does not answer by itself.
    p.registerCsiHandler({ prefix: ">", final: "q" }, () => {
      if (!never("xtversion")) options.answer(`\x1bP>|${NAME}\x1b\\`);
      return true;
    });
    // No Kitty keyboard support: no answer, whatever the adapter says.
    p.registerCsiHandler({ prefix: "?", final: "u" }, () => true);
    for (const [code, rgb] of [
      [10, "c0c0/c0c0/c0c0"],
      [11, "0000/0000/0000"],
    ] as const) {
      p.registerOscHandler(code, (data) => {
        if (data !== "?") return false;
        if (!never("osc_color")) options.answer(`\x1b]${code};rgb:${rgb}\x1b\\`);
        return true;
      });
    }
    this.#term.onData((data) => {
      if (!this.#closed) options.answer(data);
    });
  }

  feed(bytes: Uint8Array): void {
    if (this.#closed) return;
    this.#term.write(bytes.slice(), () => this.#options.changed?.());
  }

  /** Resolves once everything fed so far is parsed. */
  drained(): Promise<void> {
    return new Promise((resolve) => this.#term.write("", () => resolve()));
  }

  resize(cols: number, rows: number): void {
    if (this.#closed || (cols === this.#term.cols && rows === this.#term.rows)) return;
    this.#term.resize(cols, rows);
    this.#options.changed?.();
  }

  /** The visible screen, with dim, inverse and bold runs. */
  snapshot(): ScreenSnapshot {
    const buffer = this.#term.buffer.active;
    const lines: string[] = [];
    const styles: StyleRun[][] = [];
    let styled = false;
    const cell = buffer.getNullCell();
    for (let row = 0; row < this.#term.rows; row++) {
      const line = buffer.getLine(buffer.viewportY + row);
      const text = line?.translateToString(true) ?? "";
      lines.push(text);
      const runs: StyleRun[] = [];
      if (line) {
        const limit = [...text].length;
        let cp = 0;
        let run: { start: number; length: number; dim: boolean; inverse: boolean; bold: boolean } | undefined;
        for (let x = 0; x < this.#term.cols && cp < limit; x++) {
          line.getCell(x, cell);
          if (cell.getWidth() === 0) continue;
          const chars = cell.getChars() || " ";
          const n = [...chars].length;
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
      }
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

  /** The visible text, one line per row (no styles: waits read it on every check). */
  text(): string {
    const buffer = this.#term.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < this.#term.rows; row++) lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    return lines.join("\n");
  }

  close(): void {
    this.#closed = true;
    this.#term.dispose();
  }
}

function compact(run: { start: number; length: number; dim: boolean; inverse: boolean; bold: boolean }): StyleRun {
  return { start: run.start, length: run.length, ...(run.dim ? { dim: true } : {}), ...(run.inverse ? { inverse: true } : {}), ...(run.bold ? { bold: true } : {}) };
}
