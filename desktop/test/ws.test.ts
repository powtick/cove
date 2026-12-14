import { describe, expect, test } from "bun:test";
import { Duplex } from "node:stream";
import { acceptKey, encodeFrame, FrameReader, OP, WsLink } from "../src/main/ws";
import { serverFrame } from "./hub-server";

const MASK = Uint8Array.from([1, 2, 3, 4]);

function unmask(frame: Buffer, head: number): Buffer {
  const mask = frame.subarray(head, head + 4);
  return Buffer.from(frame.subarray(head + 4).map((b, i) => b ^ (mask[i & 3] ?? 0)));
}

describe("client frames", () => {
  test("the accept key is RFC 6455's example", () => {
    expect(acceptKey("dGhlIHNhbXBsZSBub25jZQ==")).toBe("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=");
  });

  test("every frame is final and masked, with the length in 7, 16 or 64 bits", () => {
    const small = encodeFrame(OP.binary, Buffer.from("hi"), MASK);
    expect([small[0], small[1]]).toEqual([0x82, 0x80 | 2]);
    expect(unmask(small, 2).toString()).toBe("hi");

    const mid = encodeFrame(OP.binary, Buffer.alloc(300, 7), MASK);
    expect([mid[0], mid[1], mid.readUInt16BE(2)]).toEqual([0x82, 0x80 | 126, 300]);
    expect(unmask(mid, 4)).toEqual(Buffer.alloc(300, 7));

    const big = encodeFrame(OP.binary, Buffer.alloc(70_000, 9), MASK);
    expect([big[1], big.readBigUInt64BE(2)]).toEqual([0x80 | 127, 70_000n]);
    expect(unmask(big, 10)).toEqual(Buffer.alloc(70_000, 9));
  });
});

describe("server frames", () => {
  test("a frame split anywhere comes out whole once its last byte is in", () => {
    const bytes = Buffer.concat([serverFrame(OP.binary, Buffer.alloc(200, 5)), serverFrame(OP.binary, Buffer.from([1]))]);
    for (let cut = 1; cut < bytes.length; cut += 37) {
      const reader = new FrameReader(1024);
      const first = reader.push(bytes.subarray(0, cut));
      const second = reader.push(bytes.subarray(cut));
      const all = [...first.messages, ...second.messages];
      expect(all.map((m) => m.payload.length)).toEqual([200, 1]);
    }
  });

  test("fragments join into one message, with a ping between them coming out first", () => {
    const reader = new FrameReader(1024);
    const start = Buffer.from([0x02, 2, 1, 2]);
    const ping = serverFrame(OP.ping, Buffer.from("p"));
    const end = Buffer.from([0x80, 1, 3]);
    const { messages, error } = reader.push(Buffer.concat([start, ping, end]));
    expect(error).toBeUndefined();
    expect(messages.map((m) => [m.opcode, [...m.payload]])).toEqual([
      [OP.ping, [0x70]],
      [OP.binary, [1, 2, 3]],
    ]);
  });

  test("what the protocol forbids stops the reader", () => {
    const cases: [string, Buffer][] = [
      ["the server masked a frame", Buffer.from([0x82, 0x81, 0, 0, 0, 0, 1])],
      ["reserved bits set", Buffer.from([0xc2, 0])],
      ["unknown opcode 3", Buffer.from([0x83, 0])],
      ["bad control frame", Buffer.from([0x09, 0])],
      ["continuation without a message", Buffer.from([0x80, 0])],
      ["message too large", serverFrame(OP.binary, Buffer.alloc(20))],
    ];
    for (const [error, bytes] of cases) expect(new FrameReader(16).push(bytes).error).toBe(error);
  });
});

/** A socket whose far end is the test: `written` is what the link sent, `push` is what the server sends. */
function fakeSocket() {
  const written: Buffer[] = [];
  const socket = new Duplex({
    read() {
      // The test pushes.
    },
    write(chunk: Buffer, _encoding, done) {
      written.push(chunk);
      done();
    },
  });
  return { socket, written };
}

function events() {
  const log: string[] = [];
  return {
    log,
    handlers: {
      message: (bytes: Uint8Array) => log.push(`message ${[...bytes].join(",")}`),
      activity: () => log.push("activity"),
      closed: (info: { code?: number; error?: string }) => log.push(`closed ${info.code ?? ""} ${info.error ?? ""}`.trim()),
    },
  };
}

describe("link", () => {
  test("nothing is read before start; then what came with the 101 comes first", async () => {
    const { socket } = fakeSocket();
    const { log, handlers } = events();
    const link = new WsLink(socket, serverFrame(OP.binary, Buffer.from([1])), handlers, { maxMessage: 1024, mask: () => MASK });
    socket.push(serverFrame(OP.binary, Buffer.from([2])));
    await Promise.resolve();
    expect(log).toEqual([]);
    link.start();
    await new Promise<void>((resolve) => socket.once("data", () => resolve()).resume());
    expect(log.filter((l) => l.startsWith("message"))).toEqual(["message 1", "message 2"]);
  });

  test("a ping is answered with a pong carrying the same bytes", () => {
    const { socket, written } = fakeSocket();
    const { handlers } = events();
    const link = new WsLink(socket, serverFrame(OP.ping, Buffer.from("ok")), handlers, { maxMessage: 1024, mask: () => MASK });
    link.start();
    const pong = written[0] ?? Buffer.alloc(0);
    expect(pong[0]).toBe(0x80 | OP.pong);
    expect(unmask(pong, 2).toString()).toBe("ok");
  });

  test("the server's close is answered and reported once; sending afterwards does nothing", () => {
    const { socket, written } = fakeSocket();
    const { log, handlers } = events();
    const code = Buffer.alloc(2);
    code.writeUInt16BE(1001);
    const link = new WsLink(socket, serverFrame(OP.close, code), handlers, { maxMessage: 1024, mask: () => MASK });
    link.start();
    expect(written[0]?.[0]).toBe(0x80 | OP.close);
    expect(log).toEqual(["activity", "closed 1001"]);
    expect(link.send(Buffer.from([1]))).toBe(false);
    socket.destroy();
    expect(log.filter((l) => l.startsWith("closed"))).toHaveLength(1);
  });

  test("a broken frame closes with 1002 and says why", () => {
    const { socket, written } = fakeSocket();
    const { log, handlers } = events();
    const link = new WsLink(socket, Buffer.from([0x83, 0]), handlers, { maxMessage: 1024, mask: () => MASK });
    link.start();
    expect(unmask(written[0] ?? Buffer.alloc(0), 2).readUInt16BE(0)).toBe(1002);
    expect(log).toEqual(["closed 1002 unknown opcode 3"]);
  });
});
