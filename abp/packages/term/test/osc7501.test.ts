import { describe, expect, test } from "bun:test";

import { utf8Encode } from "@agent-bridge/protocol";

import { encodeOscReport, MAX_SEQUENCE_LEN, type OscFound, OscScanner, oscProbeQuery, oscProbeReply, parseOscBody, type StatusReport } from "../src/index.js";

function b(text: string): Uint8Array {
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
}

function report(body: string): StatusReport {
  const parsed = parseOscBody(utf8Encode(body));
  if (!parsed.ok || parsed.value.type !== "report") throw new Error(`expected a report from ${body}`);
  return parsed.value.report;
}

function states(found: OscFound[]): string[] {
  return found.map((f) => {
    if (!f.message.ok || f.message.value.type !== "report") throw new Error("unexpected message");
    return f.message.value.report.state;
  });
}

const PREFIX_LEN = b("\x1b]7501;").length;

function sequence(body: Uint8Array, terminator: "st" | "bel"): Uint8Array {
  const term = terminator === "st" ? b("\x1b\\") : b("\x07");
  const out = new Uint8Array(PREFIX_LEN + body.length + term.length);
  out.set(b("\x1b]7501;"));
  out.set(body, PREFIX_LEN);
  out.set(term, PREFIX_LEN + body.length);
  return out;
}

describe("parsing", () => {
  test("full report", () => {
    expect(report("state=working:id=us-east:title=VVMgRWFzdA==:progress=40:msg=UHVzaGluZyBpbWFnZQ==:app=deploy")).toEqual({
      state: "working",
      id: "us-east",
      progress: 40,
      app: "deploy",
      title: "US East",
      msg: "Pushing image",
    });
  });

  test("tolerance rules", () => {
    const r = report(" state = blocked : kind=question : noeq : =x : future=1 : app=a : app=b ");
    expect(r).toEqual({ state: "blocked", kind: "question", app: "b" });

    expect(report("state=working:kind=question").kind).toBeUndefined();
    expect(report("state=blocked:kind=coffee").kind).toBeUndefined();
    expect(report("state=done:progress=50").progress).toBeUndefined();
    expect(report("state=working:progress=101").progress).toBeUndefined();
    expect(report("state=working:progress=+007").progress).toBe(7);
    expect(report("state=blocked:progress=300").progress).toBeUndefined();
    expect(report("state=working:app=bad/app").app).toBeUndefined();
    expect(report("state=working:msg=a\u0001b").msg).toBeUndefined();
    expect(report("state=working:msg=a;b").msg).toBeUndefined();
    expect(report("state=working:Msg=YQ==").msg).toBeUndefined();
    // Absent fields are omitted, not set to undefined.
    expect(Object.keys(report("state=idle"))).toEqual(["state"]);
  });

  test("invalid reports are dropped", () => {
    expect(parseOscBody(b("kind=auth"))).toEqual({ ok: false, error: { kind: "missing_state" } });
    expect(parseOscBody(b("state=sleeping"))).toEqual({ ok: false, error: { kind: "unknown_state", state: "sleeping" } });
    expect(parseOscBody(b("state=idle:id=a//b"))).toEqual({ ok: false, error: { kind: "bad_id" } });
    expect(parseOscBody(b("state=idle:id=a/b/c/d/e/f/g/h/i"))).toEqual({ ok: false, error: { kind: "bad_id" } });
    expect(parseOscBody(b("state=idle:msg=A"))).toEqual({ ok: false, error: { kind: "bad_text", field: "msg" } });
    // "a\nb" contains a control character.
    expect(parseOscBody(b("state=idle:msg=YQpi"))).toEqual({ ok: false, error: { kind: "bad_text", field: "msg" } });
    // Not valid UTF-8 once decoded.
    expect(parseOscBody(b("state=idle:title=/w=="))).toEqual({ ok: false, error: { kind: "bad_text", field: "title" } });
    expect(parseOscBody(b("state=idle:averyveryverylongkey=1"))).toEqual({ ok: false, error: { kind: "too_long", field: "key" } });
    const longTitle = "QUFB".repeat(65);
    expect(parseOscBody(b(`state=idle:title=${longTitle}`))).toEqual({ ok: false, error: { kind: "too_long", field: "title" } });
    // Decoded length over the limit while the encoded length is within it.
    const decodedTooLong = "QUFB".repeat(683);
    expect(decodedTooLong.length).toBe(2732);
    expect(parseOscBody(b(`state=idle:msg=${decodedTooLong}`))).toEqual({ ok: false, error: { kind: "too_long", field: "msg" } });
  });
});

describe("encoding", () => {
  test("encodes and reparses", () => {
    const r: StatusReport = {
      state: "blocked",
      id: "agent/task-1",
      kind: "permission",
      progress: 10,
      app: "example",
      title: "Täsk",
      msg: "Allow `ls`?",
    };
    const encoded = encodeOscReport(r, "bel");
    if (!encoded.ok) throw new Error(encoded.error);
    const text = String.fromCharCode(...encoded.value);
    expect(text.startsWith("\x1b]7501;state=blocked:id=agent/task-1:kind=permission")).toBe(true);
    expect(text.endsWith("\x07")).toBe(true);

    const found = new OscScanner().push(encoded.value);
    expect(found.length).toBe(1);
    expect(found[0]!.terminator).toBe("bel");
    expect(found[0]!.message).toEqual({ ok: true, value: { type: "report", report: r } });
  });

  test("rejects invalid fields", () => {
    expect(encodeOscReport({ state: "idle", msg: "line\nbreak" }, "st")).toEqual({ ok: false, error: "msg" });
    expect(encodeOscReport({ state: "idle", id: "a//b" }, "st")).toEqual({ ok: false, error: "id" });
    expect(encodeOscReport({ state: "working", progress: 101 }, "st")).toEqual({ ok: false, error: "progress" });
    expect(encodeOscReport({ state: "idle", app: "bad/app" }, "st")).toEqual({ ok: false, error: "app" });
    expect(encodeOscReport({ state: "idle", title: "x".repeat(193) }, "st")).toEqual({ ok: false, error: "title" });
  });
});

test("probe round trip", () => {
  expect(oscProbeQuery("st")).toEqual(b("\x1b]7501;?\x1b\\"));
  expect(oscProbeReply("bel")).toEqual(b("\x1b]7501;?\x07"));
  const found = new OscScanner().push(oscProbeQuery("bel"));
  expect(found[0]!.message).toEqual({ ok: true, value: { type: "probe" } });
  expect(found[0]!.terminator).toBe("bel");
  expect(found[0]!.body).toEqual(b("?"));
  expect(parseOscBody(b("?:states=idle,working:kinds=auth"))).toEqual({ ok: true, value: { type: "probe" } });
  expect(parseOscBody(b(" ? "))).toEqual({ ok: true, value: { type: "probe" } });
  expect(parseOscBody(b("?x"))).toEqual({ ok: false, error: { kind: "missing_state" } });
});

describe("scanner", () => {
  test("handles split chunks and other sequences", () => {
    const stream = b("hello \x1b[31mred\x1b[0m " + "\x1b]0;window title\x07" + "\x1b]75010;not ours\x1b\\" + "\x1b]7501;state=working:app=x\x1b\\" + "\x1b]7501;state=idle\x07 tail");
    for (const size of [1, 2, 3, 7, stream.length]) {
      const scanner = new OscScanner();
      const found: OscFound[] = [];
      for (let i = 0; i < stream.length; i += size) found.push(...scanner.push(stream.subarray(i, i + size)));
      expect(states(found)).toEqual(["working", "idle"]);
      expect(found.map((f) => f.terminator)).toEqual(["st", "bel"]);
      expect(found[0]!.body).toEqual(b("state=working:app=x"));
    }
  });

  test("CAN and SUB abort a sequence, ESC ] restarts one", () => {
    const stream = b("\x1b]7501;state=working\x18\x1b]7501;state=done\x1a\x1b]7501;state=error\x1b]7501;state=idle\x07");
    expect(states(new OscScanner().push(stream))).toEqual(["idle"]);
  });

  test("enforces the exact length limit", () => {
    // `state=idle:app=` is 15 bytes; pad `app` to hit the limit exactly.
    const bodyLen = (terminatorLen: number) => MAX_SEQUENCE_LEN - PREFIX_LEN - terminatorLen;
    const body = (len: number) => b(`state=idle:app=${"a".repeat(len - 15)}`);

    const bel = sequence(body(bodyLen(1)), "bel");
    expect(bel.length).toBe(MAX_SEQUENCE_LEN);
    const found = new OscScanner().push(bel);
    // The over-long app is dropped as invalid, the report itself is kept.
    expect(found[0]!.message).toEqual({ ok: true, value: { type: "report", report: { state: "idle" } } });

    const st = sequence(body(bodyLen(1)), "st");
    expect(st.length).toBe(MAX_SEQUENCE_LEN + 1);
    expect(new OscScanner().push(st)[0]!.message).toEqual({ ok: false, error: { kind: "too_long", field: "sequence" } });

    const longer = sequence(b(` state=idle:app=${"a".repeat(bodyLen(1) - 15)}`), "bel");
    expect(longer.length).toBe(MAX_SEQUENCE_LEN + 1);
    expect(new OscScanner().push(longer)).toEqual([]);
  });

  test("drops oversized sequences and recovers", () => {
    const stream = b(`\x1b]7501;state=idle:msg=${"A".repeat(MAX_SEQUENCE_LEN)}\x07\x1b]7501;state=done\x07`);
    expect(states(new OscScanner().push(stream))).toEqual(["done"]);
  });
});
