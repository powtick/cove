// A `text/event-stream` body read as it arrives (the HTML standard's event stream format): `event:` names an
// event, `data:` lines make up its text, a blank line sends it. Comments, ids and retry hints are skipped: the
// hub's /notify starts every connection over with a snapshot, so nothing is resumed by id.

export interface SseEvent {
  readonly event: string;
  readonly data: string;
}

/** A line longer than this is not an event the hub sends; the stream is broken. */
const MAX_LINE = 1024 * 1024;

/** Text that is not one: a line past `MAX_LINE` with no end. */
export class SseError extends Error {
  override readonly name = "SseError";
}

export class SseReader {
  readonly #decoder = new TextDecoder();
  #buffer = "";
  #event = "";
  #data: string[] = [];
  /** The last chunk ended on `\r`: a `\n` starting the next one belongs to that line end. */
  #afterCr = false;

  /** The events `chunk` completes, in order. Throws SseError once the text cannot be a stream. */
  push(chunk: Uint8Array): SseEvent[] {
    let text = this.#decoder.decode(chunk, { stream: true });
    if (this.#afterCr && text.startsWith("\n")) text = text.slice(1);
    this.#afterCr = text.endsWith("\r");
    this.#buffer += text;
    const events: SseEvent[] = [];
    for (;;) {
      const end = this.#buffer.search(/\r\n|\r|\n/);
      if (end < 0) break;
      const line = this.#buffer.slice(0, end);
      const width = this.#buffer.startsWith("\r\n", end) ? 2 : 1;
      this.#buffer = this.#buffer.slice(end + width);
      const event = this.#line(line);
      if (event) events.push(event);
    }
    if (this.#buffer.length > MAX_LINE) throw new SseError("an event stream line has no end");
    return events;
  }

  #line(line: string): SseEvent | undefined {
    if (line === "") {
      const data = this.#data;
      const event = this.#event || "message";
      this.#event = "";
      this.#data = [];
      return data.length > 0 ? { event, data: data.join("\n") } : undefined;
    }
    if (line.startsWith(":")) return undefined;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    const value = colon < 0 ? "" : line.slice(line.startsWith(" ", colon + 1) ? colon + 2 : colon + 1);
    if (field === "event") this.#event = value;
    else if (field === "data") this.#data.push(value);
    return undefined;
  }
}
