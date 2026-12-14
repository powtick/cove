/**
 * VT parsing interface.
 *
 * The SDK does not ship a terminal emulator. Products plug one in behind
 * {@link VtParser}, or feed screen snapshots they already have; screen
 * parsers and fixtures only see {@link ScreenSnapshot}s. {@link ModeTracker}
 * is a lightweight alternative when only the modes that affect key encoding
 * are needed.
 */

import type { TerminalModes } from "./keys.js";
import type { ScreenSnapshot } from "./screen.js";

/** A terminal emulator fed with program output. */
export interface VtParser {
  /** Feeds bytes the program wrote. */
  feed(bytes: Uint8Array): void;
  /** Changes the screen size. */
  resize(cols: number, rows: number): void;
  /** The visible screen. */
  snapshot(): ScreenSnapshot;
  /** Modes that affect input encoding. */
  modes(): TerminalModes;
  /**
   * Bytes the emulated terminal must send back to the program (answers to
   * status queries and the like). Drained on each call.
   */
  takeReplies?(): Uint8Array;
}

const Track = { Ground: 0, Esc: 1, Csi: 2 } as const;
type Track = (typeof Track)[keyof typeof Track];

const MAX_PARAMS = 64;

/**
 * Tracks the modes a program sets, across chunk boundaries: DECCKM
 * (`CSI ? 1 h/l`), bracketed paste (`CSI ? 2004 h/l`), the alternate screen
 * (1049, 1047, 47), mouse reporting (1000, 1002, 1003, 1005, 1006, 1015) and
 * the kitty keyboard protocol's flag stack (`CSI > flags u` pushes,
 * `CSI < n u` pops n, `CSI = flags ; how u` sets). A full reset (`ESC c`)
 * turns every mode off.
 */
export class ModeTracker {
  #applicationCursor = false;
  #bracketedPaste = false;
  #altScreen = false;
  readonly #mouse = new Set<number>();
  #kitty: number[] = [];
  #state: Track = Track.Ground;
  #params: number[] = [];

  /** Current modes. */
  get modes(): TerminalModes {
    const kittyFlags = this.#kitty.at(-1) ?? 0;
    return {
      applicationCursor: this.#applicationCursor,
      bracketedPaste: this.#bracketedPaste,
      ...(kittyFlags > 0 ? { kittyFlags } : {}),
      ...(this.#altScreen ? { altScreen: true } : {}),
      ...(this.#mouse.size > 0 ? { mouse: [...this.#mouse].sort((a, b) => a - b) } : {}),
    };
  }

  /** Feeds program output. */
  feed(bytes: Uint8Array): void {
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]!;
      if (b === 0x1b) {
        this.#state = Track.Esc;
        continue;
      }
      switch (this.#state) {
        case Track.Ground:
          break;
        case Track.Esc:
          if (b === 0x5b) {
            this.#params = [];
            this.#state = Track.Csi;
          } else {
            if (b === 0x63) this.#reset();
            this.#state = Track.Ground;
          }
          break;
        case Track.Csi:
          if (b >= 0x20 && b <= 0x3f) {
            if (this.#params.length < MAX_PARAMS) this.#params.push(b);
          } else {
            if (b === 0x68 || b === 0x6c) this.#apply(b === 0x68);
            else if (b === 0x75) this.#kittyKeyboard();
            this.#state = Track.Ground;
          }
          break;
      }
    }
  }

  #reset(): void {
    this.#applicationCursor = false;
    this.#bracketedPaste = false;
    this.#altScreen = false;
    this.#mouse.clear();
    this.#kitty = [];
  }

  #apply(set: boolean): void {
    if (this.#params[0] !== 0x3f) return;
    const text = String.fromCharCode(...this.#params.slice(1));
    for (const param of text.split(";")) {
      const n = Number(param);
      if (n === 1) this.#applicationCursor = set;
      else if (n === 2004) this.#bracketedPaste = set;
      else if (n === 1049 || n === 1047 || n === 47) this.#altScreen = set;
      else if (MOUSE_MODES.has(n)) {
        if (set) this.#mouse.add(n);
        else this.#mouse.delete(n);
      }
    }
  }

  #kittyKeyboard(): void {
    const lead = this.#params[0];
    const text = String.fromCharCode(...this.#params.slice(1));
    const [first, second] = text.split(";").map((p) => (p === "" ? undefined : Number(p)));
    if (lead === 0x3e) {
      // Push; the stack is bounded like terminals bound it.
      this.#kitty.push(Number.isInteger(first) ? first! : 0);
      if (this.#kitty.length > 16) this.#kitty.shift();
    } else if (lead === 0x3c) {
      const n = Number.isInteger(first) && first! > 0 ? first! : 1;
      this.#kitty.splice(Math.max(0, this.#kitty.length - n));
    } else if (lead === 0x3d) {
      const flags = Number.isInteger(first) ? first! : 0;
      const how = Number.isInteger(second) ? second! : 1;
      const current = this.#kitty.at(-1) ?? 0;
      const next = how === 2 ? current | flags : how === 3 ? current & ~flags : flags;
      if (this.#kitty.length === 0) this.#kitty.push(next);
      else this.#kitty[this.#kitty.length - 1] = next;
    }
  }
}

const MOUSE_MODES: ReadonlySet<number> = new Set([1000, 1002, 1003, 1005, 1006, 1015]);
