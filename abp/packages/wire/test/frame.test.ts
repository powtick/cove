import { expect, test } from "bun:test";

import { utf8Encode } from "@agent-bridge/protocol";

import { DEFAULT_MAX_PAYLOAD, encodeFrame, type Frame, FrameDecoder, FrameKind, frameErrorMessage, HEADER_LEN } from "../src/index.js";

const bytes = (s: string) => utf8Encode(s);

test("header layout is fixed", () => {
  expect(encodeFrame(FrameKind.TerminalOutput, 0x0102, bytes("hi"))).toEqual(Uint8Array.of(1, 2, 0x01, 0x02, 0, 0, 0, 2, 0x68, 0x69));
  expect(HEADER_LEN).toBe(8);
});

test("length is big-endian over four bytes", () => {
  const frame = encodeFrame(FrameKind.Rpc, 0xffff, new Uint8Array(0x010203));
  expect(Array.from(frame.slice(0, 8))).toEqual([1, 1, 0xff, 0xff, 0x00, 0x01, 0x02, 0x03]);
});

test("decodes byte by byte", () => {
  const stream = [
    ...encodeFrame(FrameKind.Rpc, 0, bytes('{"jsonrpc":"2.0","method":"m"}')),
    ...encodeFrame(FrameKind.TerminalInput, 3, bytes("\r")),
    ...encodeFrame(FrameKind.Rpc, 0, new Uint8Array()),
  ];
  const decoder = new FrameDecoder();
  const frames: Frame[] = [];
  for (const b of stream) {
    const { frames: got, error } = decoder.push(Uint8Array.of(b));
    expect(error).toBeUndefined();
    frames.push(...got);
  }
  expect(frames.length).toBe(3);
  expect(frames[1]!.kind).toBe(FrameKind.TerminalInput);
  expect(frames[1]!.channel).toBe(3);
  expect(frames[1]!.payload).toEqual(bytes("\r"));
  expect(frames[2]!.payload.length).toBe(0);
  expect(decoder.buffered).toBe(0);
});

test("returns every frame completed by one chunk and keeps the rest", () => {
  const a = encodeFrame(FrameKind.Rpc, 0, bytes("a"));
  const b = encodeFrame(FrameKind.TerminalOutput, 7, bytes("bb"));
  const stream = Uint8Array.from([...a, ...b, ...b.slice(0, 5)]);
  const decoder = new FrameDecoder();
  const { frames } = decoder.push(stream);
  expect(frames.map((f) => f.channel)).toEqual([0, 7]);
  expect(decoder.buffered).toBe(5);
  expect(decoder.push(b.slice(5)).frames[0]!.payload).toEqual(bytes("bb"));
});

test("large frames fed byte by byte stay intact", () => {
  const payload = Uint8Array.from({ length: 50_000 }, (_, i) => i & 0xff);
  const stream = encodeFrame(FrameKind.TerminalOutput, 1, payload);
  const decoder = new FrameDecoder();
  const frames: Frame[] = [];
  for (let i = 0; i < stream.length; i++) frames.push(...decoder.push(stream.subarray(i, i + 1)).frames);
  expect(frames.length).toBe(1);
  expect(frames[0]!.payload).toEqual(payload);
});

test("unknown kinds are surfaced for skipping", () => {
  const decoder = new FrameDecoder();
  const { frames } = decoder.push(encodeFrame(0x7f, 0, bytes("x")));
  expect(frames[0]!.kind).toBe(0x7f);
});

test("bad version and oversize are fatal", () => {
  const decoder = new FrameDecoder();
  expect(decoder.push(Uint8Array.of(9, 1, 0, 0, 0, 0, 0, 0))).toEqual({ frames: [], error: { kind: "version", version: 9 } });
  expect(decoder.push(encodeFrame(FrameKind.Rpc, 0, bytes("{}")))).toEqual({
    frames: [],
    error: { kind: "version", version: 9 },
  });
  expect(decoder.buffered).toBe(0);

  const small = new FrameDecoder(4);
  expect(small.push(encodeFrame(FrameKind.Rpc, 0, bytes("12345"))).error).toEqual({ kind: "too_large", len: 5, max: 4 });
  expect(frameErrorMessage({ kind: "too_large", len: 5, max: 4 })).toContain("exceeds");
  expect(DEFAULT_MAX_PAYLOAD).toBe(16 * 1024 * 1024);
});

test("frames before a fatal header are still returned", () => {
  const good = encodeFrame(FrameKind.Rpc, 0, bytes("ok"));
  const decoder = new FrameDecoder();
  const out = decoder.push(Uint8Array.from([...good, 2, 1, 0, 0, 0, 0, 0, 0]));
  expect(out.frames.length).toBe(1);
  expect(out.error).toEqual({ kind: "version", version: 2 });
});

test("encoding rejects out-of-range kind and channel", () => {
  expect(() => encodeFrame(FrameKind.Rpc, 0x10000, new Uint8Array())).toThrow(RangeError);
  expect(() => encodeFrame(256, 0, new Uint8Array())).toThrow(RangeError);
  expect(() => encodeFrame(FrameKind.Rpc, -1, new Uint8Array())).toThrow(RangeError);
});
