import { expect, test } from "bun:test";

import { ok, type RawRecord, type Result, utf8Encode } from "@agent-bridge/protocol";

import { AppendCheck, exportRawJsonl, JsonlDecoder, parseRawRecord, type RawLogError, recordLine } from "../src/index.js";

function values<T>(results: Result<T, RawLogError>[]): T[] {
  return results.map((r) => {
    if (!r.ok) throw new Error(`unexpected error: ${JSON.stringify(r.error)}`);
    return r.value;
  });
}

const records: RawRecord[] = [
  { seq: 1, channel: "transcript", data: { text: '{"type":"user","text":"hi"}' } },
  { seq: 2, channel: "hook", label: "Stop", data: { text: "{}" } },
  { seq: 3, channel: "rpc", observed_at: "2026-01-01T00:00:00.000Z", data: { base64: "/w==" } },
];

test("round trips through lines", () => {
  const log = exportRawJsonl(records);
  const bytes = utf8Encode(log);
  const decoder = new JsonlDecoder(parseRawRecord);
  const parsed: RawRecord[] = [];
  for (let i = 0; i < bytes.length; i += 5) parsed.push(...values(decoder.push(bytes.subarray(i, i + 5))));
  expect(decoder.finish()).toBeUndefined();
  expect(parsed).toEqual(records);
});

test("lines have a fixed field order", () => {
  expect(recordLine({ data: { text: "x" }, label: "L", channel: "osc", observed_at: "t", seq: 4 })).toBe('{"seq":4,"channel":"osc","observed_at":"t","label":"L","data":{"text":"x"}}\n');
  expect(recordLine(records[0]!)).toBe('{"seq":1,"channel":"transcript","data":{"text":"{\\"type\\":\\"user\\",\\"text\\":\\"hi\\"}"}}\n');
});

test("multi-byte characters split across chunks survive", () => {
  const line = recordLine({ seq: 1, channel: "transcript", data: { text: "héllo 😀" } });
  const bytes = utf8Encode(line);
  for (let split = 0; split <= bytes.length; split++) {
    const decoder = new JsonlDecoder(parseRawRecord);
    const out = [...values(decoder.push(bytes.subarray(0, split))), ...values(decoder.push(bytes.subarray(split)))];
    expect(out[0]!.data).toEqual({ text: "héllo 😀" });
  }
});

test("reports bad lines with numbers and keeps going", () => {
  const decoder = new JsonlDecoder(parseRawRecord);
  const out = decoder.push("\n{oops}\r\n");
  expect(out.length).toBe(1);
  expect(out[0]!.ok).toBe(false);
  if (!out[0]!.ok) expect(out[0]!.error).toMatchObject({ kind: "json", line: 2 });
  const tail = '{"seq":1,"channel":"_vendor","data":{"text":"x"},"extra":1}';
  expect(decoder.push(tail)).toEqual([]);
  const record = decoder.finish();
  expect(record).toEqual(ok({ seq: 1, channel: "_vendor", data: { text: "x" } }));
});

test("schema violations and invalid UTF-8 are line errors", () => {
  const decoder = new JsonlDecoder(parseRawRecord);
  const out = decoder.push(Uint8Array.from([...utf8Encode('{"seq":-1,"channel":"osc","data":{"text":""}}\n'), 0xff, 0x0a]));
  expect(out.map((r) => (r.ok ? "ok" : `${r.error.kind}:${(r.error as { line: number }).line}`))).toEqual(["json:1", "json:2"]);
});

test("custom parsers decide what a line is", () => {
  const decoder = new JsonlDecoder((v) => (typeof v === "number" ? ok(v) : { ok: false as const, error: "not a number" }));
  const out = decoder.push('1\n\n2\n"x"\n');
  expect(out.map((r) => (r.ok ? r.value : r.error))).toEqual([1, 2, { kind: "json", line: 4, message: "not a number" }]);
});

test("append check rejects rewinds", () => {
  const check = new AppendCheck();
  expect(check.last).toBeUndefined();
  expect(check.accept({ seq: 5, channel: "osc", data: { text: "" } }).ok).toBe(true);
  expect(check.accept({ seq: 9, channel: "osc", data: { text: "" } }).ok).toBe(true);
  expect(check.accept({ seq: 9, channel: "osc", data: { text: "" } })).toEqual({
    ok: false,
    error: { kind: "out_of_order", last: 9, seq: 9 },
  });
  expect(check.last).toBe(9);
});
