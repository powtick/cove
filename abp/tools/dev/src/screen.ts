// A headless terminal emulator that keeps a copy of the agent's screen.
// It only watches: whatever it would answer to the program (device
// attributes, cursor reports, keyboard protocol queries) is dropped, because
// the user's real terminal already answers those through the PTY.

import type { ScreenSnapshot } from "@agent-bridge/term";
import { Terminal } from "@xterm/headless";

export interface HeadlessScreenOptions {
  readonly cols: number;
  readonly rows: number;
  /** Called with a new snapshot after output settles (at most every `throttleMs`), only when it changed. */
  readonly onSnapshot: (snapshot: ScreenSnapshot) => void;
  /** Minimum time between snapshots. Default 40 ms. */
  readonly throttleMs?: number;
}

export class HeadlessScreen {
  readonly #term: Terminal;
  readonly #options: HeadlessScreenOptions;
  #title: string | undefined;
  #cursorVisible = true;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #pending = 0;
  #last = "";
  #closed = false;

  constructor(options: HeadlessScreenOptions) {
    this.#options = options;
    this.#term = new Terminal({ cols: options.cols, rows: options.rows, scrollback: 0, allowProposedApi: true });
    this.#term.onTitleChange((title) => {
      this.#title = title;
    });
    // DECTCEM (cursor shown / hidden); observed without consuming the sequence.
    const dectcem = (visible: boolean) => (params: (number | number[])[]) => {
      if (params.some((p) => p === 25)) this.#cursorVisible = visible;
      return false;
    };
    this.#term.parser.registerCsiHandler({ prefix: "?", final: "h" }, dectcem(true));
    this.#term.parser.registerCsiHandler({ prefix: "?", final: "l" }, dectcem(false));
  }

  get cols(): number {
    return this.#term.cols;
  }

  get rows(): number {
    return this.#term.rows;
  }

  /** Feeds program output. */
  feed(bytes: Uint8Array): void {
    if (this.#closed) return;
    this.#pending++;
    // The emulator keeps a reference; give it its own copy.
    this.#term.write(bytes.slice(), () => {
      this.#pending--;
      this.#schedule();
    });
  }

  resize(cols: number, rows: number): void {
    if (this.#closed || (cols === this.#term.cols && rows === this.#term.rows)) return;
    this.#term.resize(cols, rows);
    this.#schedule();
  }

  /** The visible screen now. */
  snapshot(): ScreenSnapshot {
    const buffer = this.#term.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < this.#term.rows; row++) {
      lines.push(buffer.getLine(buffer.viewportY + row)?.translateToString(true) ?? "");
    }
    return {
      cols: this.#term.cols,
      rows: this.#term.rows,
      lines,
      cursor: { row: buffer.cursorY, col: buffer.cursorX, ...(this.#cursorVisible ? {} : { visible: false }) },
      ...(buffer.type === "alternate" ? { alt_screen: true } : {}),
      ...(this.#title ? { title: this.#title } : {}),
    };
  }

  /** Emits the current snapshot now if it changed (for example when the program exited). */
  flush(): void {
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#emit();
  }

  close(): void {
    this.#closed = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#term.dispose();
  }

  #schedule(): void {
    if (this.#timer !== undefined || this.#closed) return;
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      // Still parsing: wait for the rest so a half-drawn frame is not reported.
      if (this.#pending > 0) return;
      this.#emit();
    }, this.#options.throttleMs ?? 40);
  }

  #emit(): void {
    if (this.#closed) return;
    const snapshot = this.snapshot();
    const json = JSON.stringify(snapshot);
    if (json === this.#last) return;
    this.#last = json;
    this.#options.onSnapshot(snapshot);
  }
}
