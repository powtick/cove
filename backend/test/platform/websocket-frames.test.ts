import { expect, test } from "bun:test";

import { opcode, ServerFrames } from "../../src/platform/websocket-frames.js";

test("reads split WebSocket headers and keeps a ping between two text fragments", () => {
  const frames = new ServerFrames();
  expect(frames.push(Buffer.from([opcode.text]))).toEqual([]);
  expect(frames.push(Buffer.from([2, 0x61, 0x62, 0x80 | opcode.ping, 1, 0x63]))).toEqual([{ op: opcode.ping, payload: Buffer.from("c") }]);
  expect(frames.push(Buffer.from([0x80 | opcode.continuation, 2, 0x64, 0x65]))).toEqual([{ op: opcode.text, payload: Buffer.from("abde") }]);
});

test("rejects a WebSocket continuation without a preceding data frame", () => {
  const frames = new ServerFrames();
  expect(() => frames.push(Buffer.from([0x80 | opcode.continuation, 0]))).toThrow("unexpected WebSocket continuation");
});
