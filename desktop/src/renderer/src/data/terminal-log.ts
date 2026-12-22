/**
 * What came on a terminal's channel since its last picture is kept, so a screen that comes up later (the
 * terminal face mounting, a font loading first) draws at once, without asking for a new picture. Past
 * these bounds it is dropped until the next picture; a screen that comes up then asks for one.
 */
const EARLY_MAX = 4096;
const EARLY_MAX_BYTES = 8 << 20;

/** A picture starts with a full reset (ESC c, ABP terminal.md). */
const isPicture = (bytes: Uint8Array) => bytes[0] === 0x1b && bytes[1] === 0x63;

export class TerminalLog {
  #channel: number | undefined;
  #frames: Uint8Array[] = [];
  #bytes = 0;
  #complete = false;

  /** Everything since the last picture, the picture first; `undefined` when there was none or it did not fit. */
  get frames(): readonly Uint8Array[] | undefined {
    return this.#complete ? this.#frames : undefined;
  }

  add(channel: number, bytes: Uint8Array): void {
    if (isPicture(bytes)) this.#start(channel, true);
    else if (this.#channel !== channel) this.#start(channel, false);
    if (!this.#complete) return;
    if (this.#frames.length >= EARLY_MAX || this.#bytes + bytes.length > EARLY_MAX_BYTES) return this.#start(channel, false);
    this.#frames.push(bytes);
    this.#bytes += bytes.length;
  }

  clear(): void {
    this.#start(undefined, false);
  }

  #start(channel: number | undefined, complete: boolean): void {
    this.#channel = channel;
    this.#frames = [];
    this.#bytes = 0;
    this.#complete = complete;
  }
}
