import { afterAll, describe, expect, test } from "bun:test";

import { ProbeFilter } from "../src/probe-filter.js";
import { type ClientServer, isLoopback, newToken, refusal, startClientServer } from "../src/server.js";

const servers: ClientServer[] = [];
afterAll(async () => {
  for (const s of servers) await s.stop();
});

const noop = { open: () => undefined, message: () => undefined, close: () => undefined };
const req = (url: string, headers: Record<string, string> = {}) => new Request(url, { headers });

describe("client WebSocket access", () => {
  test("loopback: only loopback Host names and loopback browser origins", () => {
    const loopback = { loopback: true };
    expect(refusal(req("http://127.0.0.1:47501/abp", { host: "127.0.0.1:47501" }), loopback)).toBeUndefined();
    expect(refusal(req("http://localhost:47501/abp", { host: "localhost:47501", origin: "http://localhost:3000" }), loopback)).toBeUndefined();
    // DNS rebinding: a foreign name resolving to 127.0.0.1.
    expect(refusal(req("http://evil.example:47501/abp", { host: "evil.example:47501" }), loopback)).toBeDefined();
    // A page from another site in the user's browser.
    expect(refusal(req("http://127.0.0.1:47501/abp", { host: "127.0.0.1:47501", origin: "https://evil.example" }), loopback)).toBeDefined();
  });

  test("beyond loopback a token is required", async () => {
    expect(() => startClientServer({ host: "0.0.0.0", port: 0, endpoint: noop })).toThrow();
    const token = newToken();
    const server = startClientServer({ host: "0.0.0.0", port: 0, endpoint: noop, token });
    servers.push(server);
    expect(server.url).toBe(`ws://127.0.0.1:${server.port}/abp?token=${token}`);
    expect((await fetch(`http://127.0.0.1:${server.port}/abp`)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${server.port}/abp?token=${newToken()}`)).status).toBe(403);
    expect((await fetch(`http://127.0.0.1:${server.port}/abp?token=${token}`)).status).toBe(426);

    const opened = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(server.url);
      ws.onopen = () => {
        ws.close();
        resolve(true);
      };
      ws.onerror = () => resolve(false);
    });
    expect(opened).toBe(true);
    const refused = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/abp`);
      ws.onopen = () => {
        ws.close();
        resolve(false);
      };
      ws.onerror = () => resolve(true);
    });
    expect(refused).toBe(true);
  });

  test("isLoopback", () => {
    expect(isLoopback("127.0.0.1")).toBe(true);
    expect(isLoopback("localhost")).toBe(true);
    expect(isLoopback("[::1]")).toBe(true);
    expect(isLoopback("0.0.0.0")).toBe(false);
    expect(isLoopback("example.com")).toBe(false);
  });
});

describe("OSC 7501 probes are kept from the user's terminal", () => {
  const text = (b: Uint8Array) => Buffer.from(b).toString("latin1");
  const bytes = (s: string) => Buffer.from(s, "latin1");

  test("removed whole, with either terminator, across chunk boundaries", () => {
    const filter = new ProbeFilter();
    const input = "a\x1b]7501;?\x07b\x1b]7501;?\x1b\\c\x1b]7501;state=idle\x07d";
    let out = "";
    for (const ch of input) out += text(filter.push(bytes(ch)));
    out += text(filter.flush());
    expect(out).toBe("ab" + "c\x1b]7501;state=idle\x07d");
    expect(filter.removed).toBe(2);
  });

  test("other escape sequences pass through unchanged", () => {
    const filter = new ProbeFilter();
    const input = "\x1b[2J\x1b]0;title\x07\x1b]750\x1b[H\x1b]7501;?\x1bX";
    expect(text(filter.push(bytes(input))) + text(filter.flush())).toBe(input);
  });
});
