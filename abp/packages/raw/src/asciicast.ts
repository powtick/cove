/**
 * asciicast v2 reader and writer.
 *
 * A recording is a header line (JSON object) followed by event lines
 * (`[time, code, data]`). Known codes: `o` output, `i` input, `m` marker,
 * `r` resize (`"COLSxROWS"`). Unknown codes are kept and unknown header
 * fields are dropped, never rejected.
 */

import { err, isJsonObject, type JsonValue, ok, type Result } from "@agent-bridge/protocol";

/** Header line. */
export interface CastHeader {
  /** Always 2. */
  version: number;
  /** Terminal width. */
  width: number;
  /** Terminal height. */
  height: number;
  /** Start time, Unix seconds. */
  timestamp?: number;
  /** Total duration in seconds. */
  duration?: number;
  /** Idle time cap for playback, in seconds. */
  idle_time_limit?: number;
  /** Recorded command. */
  command?: string;
  /** Title. */
  title?: string;
  /** Captured environment (usually `TERM` and `SHELL`). */
  env?: Record<string, string>;
  /** Color theme, kept verbatim. */
  theme?: JsonValue;
}

/** Event code: `o` output, `i` input, `m` marker, `r` resize, or one this version does not know. */
export type CastCode = "o" | "i" | "m" | "r" | (string & {});

/** One event line. */
export interface CastEvent {
  /** Seconds since the start of the recording. */
  time: number;
  /** Event code. */
  code: CastCode;
  /** Event data. */
  data: string;
}

/** asciicast errors. */
export type CastError = { readonly kind: "json"; readonly line: number; readonly message: string } | { readonly kind: "version"; readonly version: number } | { readonly kind: "missing_header" };

/** A minimal header. */
export function castHeader(width: number, height: number): CastHeader {
  return { version: 2, width, height };
}

/** An output event. */
export function castOutput(time: number, data: string): CastEvent {
  return { time, code: "o", data };
}

/** An input event. */
export function castInput(time: number, data: string): CastEvent {
  return { time, code: "i", data };
}

/** A marker event. */
export function castMarker(time: number, data: string): CastEvent {
  return { time, code: "m", data };
}

/** A resize event. */
export function castResize(time: number, cols: number, rows: number): CastEvent {
  return { time, code: "r", data: `${cols}x${rows}` };
}

const U16 = /^(0|[1-9][0-9]{0,4})$/;

/** `{ cols, rows }` of a resize event. */
export function castResizeSize(event: CastEvent): { cols: number; rows: number } | undefined {
  if (event.code !== "r") return undefined;
  const x = event.data.indexOf("x");
  if (x < 0) return undefined;
  const [cols, rows] = [event.data.slice(0, x), event.data.slice(x + 1)];
  if (!U16.test(cols) || !U16.test(rows)) return undefined;
  const size = { cols: Number(cols), rows: Number(rows) };
  return size.cols <= 0xffff && size.rows <= 0xffff ? size : undefined;
}

/** Encodes the header line, including `\n`. */
export function castHeaderLine(header: CastHeader): string {
  const out: Record<string, unknown> = { version: header.version, width: header.width, height: header.height };
  if (header.timestamp !== undefined) out.timestamp = header.timestamp;
  if (header.duration !== undefined) out.duration = header.duration;
  if (header.idle_time_limit !== undefined) out.idle_time_limit = header.idle_time_limit;
  if (header.command !== undefined) out.command = header.command;
  if (header.title !== undefined) out.title = header.title;
  if (header.env !== undefined && Object.keys(header.env).length > 0) out.env = header.env;
  if (header.theme !== undefined) out.theme = header.theme;
  return `${JSON.stringify(out)}\n`;
}

/** Encodes an event line, including `\n`. */
export function castEventLine(event: CastEvent): string {
  return `${JSON.stringify([event.time, event.code, event.data])}\n`;
}

function parseJsonLine(line: string, lineNo: number): Result<unknown, CastError> {
  try {
    return ok(JSON.parse(line) as unknown);
  } catch (error) {
    return err({ kind: "json", line: lineNo, message: error instanceof Error ? error.message : String(error) });
  }
}

const isDimension = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 0xffff;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Parses a header line. */
export function parseCastHeader(line: string): Result<CastHeader, CastError> {
  const parsed = parseJsonLine(line, 1);
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  const bad = (message: string): Result<never, CastError> => err({ kind: "json", line: 1, message });
  if (!isJsonObject(value)) return bad("header is not an object");
  const { version, width, height } = value;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 0) return bad("`version` must be an integer");
  if (!isDimension(width) || !isDimension(height)) return bad("`width` and `height` must be integers in 0..65535");
  const header: CastHeader = { version, width, height };
  if (value.timestamp !== undefined) {
    if (typeof value.timestamp !== "number" || !Number.isInteger(value.timestamp)) return bad("`timestamp` must be an integer");
    header.timestamp = value.timestamp;
  }
  for (const key of ["duration", "idle_time_limit"] as const) {
    const v = value[key];
    if (v === undefined) continue;
    if (!isNumber(v)) return bad(`\`${key}\` must be a number`);
    header[key] = v;
  }
  for (const key of ["command", "title"] as const) {
    const v = value[key];
    if (v === undefined) continue;
    if (typeof v !== "string") return bad(`\`${key}\` must be a string`);
    header[key] = v;
  }
  if (value.env !== undefined) {
    if (!isJsonObject(value.env) || !Object.values(value.env).every((v) => typeof v === "string")) {
      return bad("`env` must map strings to strings");
    }
    header.env = { ...(value.env as Record<string, string>) };
  }
  if (value.theme !== undefined) header.theme = value.theme;
  if (version !== 2) return err({ kind: "version", version });
  return ok(header);
}

/** Parses an event line. `lineNo` is only used in errors. */
export function parseCastEvent(line: string, lineNo: number): Result<CastEvent, CastError> {
  const parsed = parseJsonLine(line, lineNo);
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  if (!Array.isArray(value) || value.length !== 3) {
    return err({ kind: "json", line: lineNo, message: "event must be [time, code, data]" });
  }
  const [time, code, data] = value as unknown[];
  if (!isNumber(time) || typeof code !== "string" || typeof data !== "string") {
    return err({ kind: "json", line: lineNo, message: "event must be [number, string, string]" });
  }
  return ok({ time, code, data });
}

/** Parses a complete recording. Blank lines are skipped. */
export function parseCast(text: string): Result<{ header: CastHeader; events: CastEvent[] }, CastError> {
  const lines = text.split("\n");
  let header: CastHeader | undefined;
  const events: CastEvent[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.endsWith("\r") ? lines[i]!.slice(0, -1) : lines[i]!;
    if (line.trim() === "") continue;
    if (header === undefined) {
      const parsed = parseCastHeader(line);
      if (!parsed.ok) return parsed;
      header = parsed.value;
      continue;
    }
    const event = parseCastEvent(line, i + 1);
    if (!event.ok) return event;
    events.push(event.value);
  }
  if (header === undefined) return err({ kind: "missing_header" });
  return ok({ header, events });
}
