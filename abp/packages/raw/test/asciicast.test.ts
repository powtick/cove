import { expect, test } from "bun:test";

import { utf8Encode } from "@agent-bridge/protocol";

import {
  type CastEvent,
  castEventLine,
  castHeader,
  castHeaderLine,
  castInput,
  castMarker,
  castOutput,
  castResize,
  castResizeSize,
  exportCast,
  parseCast,
  parseCastEvent,
  type TermEntry,
  TermEntrySchema,
} from "../src/index.js";

test("writes and reads back", () => {
  const header = { ...castHeader(80, 24), timestamp: 1_700_000_000, env: { SHELL: "/bin/sh" } };
  const events: CastEvent[] = [castOutput(0.25, "\u001b[1mhi\u001b[0m\r\n"), castInput(1.5, "y"), castResize(2, 100, 30), castMarker(2.5, "step 1")];
  const text = castHeaderLine(header) + events.map(castEventLine).join("");
  expect(text.startsWith('{"version":2,"width":80,"height":24,"timestamp":1700000000,"env":{"SHELL":"/bin/sh"}}\n')).toBe(true);
  expect(text).toContain('[1.5,"i","y"]\n');

  const parsed = parseCast(text);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  expect(parsed.value.header).toEqual(header);
  expect(parsed.value.events).toEqual(events);
  expect(castResizeSize(parsed.value.events[2]!)).toEqual({ cols: 100, rows: 30 });
  expect(castResizeSize(parsed.value.events[0]!)).toBeUndefined();
  expect(castResizeSize({ time: 0, code: "r", data: "100" })).toBeUndefined();
});

test("empty env is omitted from the header", () => {
  expect(castHeaderLine({ ...castHeader(1, 1), env: {} })).toBe('{"version":2,"width":1,"height":1}\n');
});

test("tolerates unknown codes and fields", () => {
  const parsed = parseCast('{"version":2,"width":10,"height":5,"future":1}\n\n[0.1,"x","?"]\n');
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.error));
  expect(parsed.value.header).toEqual(castHeader(10, 5));
  expect(parsed.value.events[0]!.code).toBe("x");
  expect(castEventLine(parsed.value.events[0]!)).toBe('[0.1,"x","?"]\n');
});

test("rejects other versions and bad lines", () => {
  expect(parseCast('{"version":1,"width":1,"height":1}')).toEqual({ ok: false, error: { kind: "version", version: 1 } });
  expect(parseCast("")).toEqual({ ok: false, error: { kind: "missing_header" } });
  const short = parseCast('{"version":2,"width":1,"height":1}\n[0.1,"o"]\n');
  expect(short.ok).toBe(false);
  if (!short.ok) expect(short.error).toMatchObject({ kind: "json", line: 2 });
  expect(parseCast('{"version":2,"width":70000,"height":1}').ok).toBe(false);
  expect(parseCastEvent('["0.1","o","x"]', 3)).toMatchObject({ ok: false, error: { kind: "json", line: 3 } });
  expect(parseCastEvent("nope", 4)).toMatchObject({ ok: false, error: { kind: "json", line: 4 } });
});

test("exportCast keeps split characters, resizes and relative times", () => {
  const smile = utf8Encode("😀");
  const entries: TermEntry[] = [
    { seq: 1, at_ms: 10_000, kind: "output", bytes: utf8Encode("hi ") },
    { seq: 2, at_ms: 10_250, kind: "output", bytes: smile.subarray(0, 2) },
    { seq: 3, at_ms: 10_500, kind: "output", bytes: smile.subarray(2) },
    { seq: 4, at_ms: 11_000, kind: "resize", cols: 100, rows: 30 },
    { seq: 5, at_ms: 11_250.4, kind: "output", bytes: Uint8Array.of(0xe2, 0x82) },
  ];
  const text = exportCast(entries, { cols: 80, rows: 24, env: { SHELL: "/bin/sh" } });
  expect(text.split("\n")).toEqual(['{"version":2,"width":80,"height":24,"env":{"SHELL":"/bin/sh"}}', '[0,"o","hi "]', '[0.5,"o","😀"]', '[1,"r","100x30"]', '[1.25,"o","�"]', ""]);
  const parsed = parseCast(text);
  expect(parsed.ok).toBe(true);
});

test("exportCast uses the given start time", () => {
  const entries: TermEntry[] = [{ seq: 1, at_ms: 1_700_000_001_500, kind: "output", bytes: utf8Encode("x") }];
  const text = exportCast(entries, { cols: 2, rows: 1, startMs: 1_700_000_000_000, title: "demo" });
  expect(text).toBe('{"version":2,"width":2,"height":1,"timestamp":1700000000,"title":"demo"}\n[1.5,"o","x"]\n');
  expect(exportCast([], { cols: 2, rows: 1 })).toBe('{"version":2,"width":2,"height":1}\n');
});

test("term entries have a JSON form with base64 bytes", () => {
  const entry = TermEntrySchema.parse({ seq: 1, at_ms: 5, kind: "output", bytes: "aGk=" });
  expect(entry).toEqual({ seq: 1, at_ms: 5, kind: "output", bytes: utf8Encode("hi") });
  expect(TermEntrySchema.safeParse({ seq: 1, at_ms: 5, kind: "resize", cols: 0, rows: 1 }).success).toBe(false);
});
