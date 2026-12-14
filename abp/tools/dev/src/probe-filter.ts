// Removes OSC 7501 support probes (`ESC ] 7501 ; ? … BEL` or `… ESC \`)
// from the output copied to the user's own terminal.
//
// When the adapter has the bridge answer probes, the bridge's reply goes into
// the PTY. If the user's terminal also saw the probe and answered, the agent
// would get two replies; so the probe is kept from the user's terminal. The
// bridge itself still gets the unfiltered output.

const PREFIX = Uint8Array.from("\x1b]7501;?", (c) => c.charCodeAt(0));
const ESC = 0x1b;
const BEL = 0x07;
const BACKSLASH = 0x5c;
/** A probe longer than this is not a probe; it is passed through. */
const MAX_PROBE = 256;

export class ProbeFilter {
  /** Bytes that may be the start of a probe, held until the next chunk shows what they are. */
  #held: number[] = [];
  /** 0..PREFIX.length while matching the prefix; PREFIX.length means inside the probe body. */
  #matched = 0;
  #sawEsc = false;
  /** Probes removed so far. */
  removed = 0;

  /** Whether bytes are held back waiting for the rest of a possible probe. */
  get holding(): boolean {
    return this.#held.length > 0;
  }

  /** Filters one chunk. Returns what to write to the user's terminal now. */
  push(bytes: Uint8Array): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < bytes.length; i++) this.#byte(bytes[i]!, out);
    return Uint8Array.from(out);
  }

  /** Gives up on a held partial match (no more output came) and returns it. */
  flush(): Uint8Array {
    const held = Uint8Array.from(this.#held);
    this.#reset();
    return held;
  }

  #reset(): void {
    this.#held = [];
    this.#matched = 0;
    this.#sawEsc = false;
  }

  #byte(b: number, out: number[]): void {
    if (this.#matched < PREFIX.length) {
      if (b === PREFIX[this.#matched]) {
        this.#held.push(b);
        this.#matched++;
        return;
      }
      if (this.#held.length > 0) {
        out.push(...this.#held);
        this.#reset();
        this.#byte(b, out); // it may start a new probe (an ESC)
        return;
      }
      out.push(b);
      return;
    }
    // Inside the probe body, up to its terminator.
    this.#held.push(b);
    if (this.#sawEsc) {
      if (b === BACKSLASH) {
        this.removed++;
        this.#reset();
        return;
      }
      // ESC not followed by `\`: not a terminated probe; pass it all through.
      const held = this.#held.slice(0, -2);
      this.#reset();
      out.push(...held);
      this.#byte(ESC, out);
      this.#byte(b, out);
      return;
    }
    if (b === BEL) {
      this.removed++;
      this.#reset();
      return;
    }
    if (b === ESC) {
      this.#sawEsc = true;
      return;
    }
    if (this.#held.length > MAX_PROBE) {
      out.push(...this.#held);
      this.#reset();
    }
  }
}
