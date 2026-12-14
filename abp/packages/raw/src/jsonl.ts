/**
 * `raw.jsonl`: raw records as JSON Lines, one record per line, `seq`
 * strictly increasing.
 */

import { concatBytes, err, ok, type RawRecord, RawRecordSchema, type Result, utf8DecodeStrict, utf8Encode } from "@agent-bridge/protocol";

/** Raw log errors. */
export type RawLogError = { readonly kind: "json"; readonly line: number; readonly message: string } | { readonly kind: "out_of_order"; readonly last: number; readonly seq: number };

/** Encodes a record as one compact JSON line, including the trailing `\n`. */
export function recordLine(record: RawRecord): string {
  const out: Record<string, unknown> = { seq: record.seq, channel: record.channel };
  if (record.observed_at !== undefined) out.observed_at = record.observed_at;
  if (record.label !== undefined) out.label = record.label;
  out.data = "text" in record.data ? { text: record.data.text } : { base64: record.data.base64 };
  if (record.term_seq !== undefined) out.term_seq = record.term_seq;
  if (record.file !== undefined) out.file = { path: record.file.path, offset: record.file.offset };
  return `${JSON.stringify(out)}\n`;
}

/** Encodes records as a `raw.jsonl` file. */
export function exportRawJsonl(records: readonly RawRecord[]): string {
  return records.map(recordLine).join("");
}

/** Validates a parsed JSON value as a raw record. */
export function parseRawRecord(value: unknown): Result<RawRecord, string> {
  const parsed = RawRecordSchema.safeParse(value);
  return parsed.success ? ok(parsed.data) : err(parsed.error.message);
}

const NEWLINE = 0x0a;
const CR = 0x0d;

/**
 * Incremental JSON Lines decoder. Whitespace-only lines are skipped (but
 * counted for line numbers); a final line without `\n` is only returned by
 * {@link finish}. A bad line is reported with its 1-based line number and
 * decoding continues.
 */
export class JsonlDecoder<T> {
  readonly #parse: (value: unknown) => Result<T, string>;
  #pending: Uint8Array[] = [];
  #line = 0;

  /** A decoder that validates each line's JSON value with `parse`. */
  constructor(parse: (value: unknown) => Result<T, string>) {
    this.#parse = parse;
  }

  /** Appends a chunk and returns every complete line parsed. */
  push(chunk: Uint8Array | string): Result<T, RawLogError>[] {
    const bytes = typeof chunk === "string" ? utf8Encode(chunk) : chunk;
    const out: Result<T, RawLogError>[] = [];
    let start = 0;
    for (let i = 0; i < bytes.length; i++) {
      if (bytes[i] !== NEWLINE) continue;
      const line = this.#pending.length ? concatBytes(...this.#pending, bytes.subarray(start, i)) : bytes.subarray(start, i);
      this.#pending = [];
      start = i + 1;
      const item = this.#parseLine(line);
      if (item) out.push(item);
    }
    if (start < bytes.length) this.#pending.push(bytes.slice(start));
    return out;
  }

  /** Parses a trailing line without `\n`, if any. */
  finish(): Result<T, RawLogError> | undefined {
    if (this.#pending.length === 0) return undefined;
    const line = concatBytes(...this.#pending);
    this.#pending = [];
    return this.#parseLine(line);
  }

  #parseLine(raw: Uint8Array): Result<T, RawLogError> | undefined {
    this.#line++;
    const line = raw.length > 0 && raw[raw.length - 1] === CR ? raw.subarray(0, raw.length - 1) : raw;
    const fail = (message: string): Result<T, RawLogError> => err({ kind: "json", line: this.#line, message });
    const text = utf8DecodeStrict(line);
    if (text === undefined) return fail("line is not valid UTF-8");
    if (text.trim() === "") return undefined;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch (error) {
      return fail(error instanceof Error ? error.message : String(error));
    }
    const parsed = this.#parse(value);
    return parsed.ok ? ok(parsed.value) : fail(parsed.error);
  }
}

/**
 * Enforces the append-only rule: every record's `seq` is greater than the
 * previous one.
 */
export class AppendCheck {
  #last: number | undefined;

  /** The last accepted seq. */
  get last(): number | undefined {
    return this.#last;
  }

  /** Accepts `record` if its seq is greater than the last accepted one. */
  accept(record: RawRecord): Result<void, RawLogError> {
    if (this.#last !== undefined && record.seq <= this.#last) {
      return err({ kind: "out_of_order", last: this.#last, seq: record.seq });
    }
    this.#last = record.seq;
    return ok(undefined);
  }
}
