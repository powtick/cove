// herdr-core adapter specifics: version and generation checks, `terminal.run` arguments, automatic input
// negotiation, passive attach and reconnect after the core drops the connections.
import { describe, expect, spyOn, test } from "bun:test";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { HerdrCoreTerminalHost } from "../../../src/node/terminal-hosts/herdr-core/adapter.js";
import { HC_PIPE_CHECK } from "../../../src/node/terminal-hosts/herdr-core/doctor.js";
import { TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_INCOMPATIBLE, TERMINAL_HOST_UNAVAILABLE } from "../../../src/node/terminal-hosts/host.js";
import type { ByteStream, ByteStreamDialer } from "../../../src/platform/socket.js";
import { TERMINAL_HOST_RECONNECT_INITIAL_MS } from "../../../src/shared/constants.js";
import { createLogger } from "../../../src/shared/log.js";
import { FakeClock, FakeScheduler, flushMicrotasks } from "../helpers.js";
import { createBytePair, FakeByteTransport } from "./fake-bytes.js";
import { FakeHcServer, type FakeHcServerOptions } from "./fake-hc.js";

class FlakyDialer implements ByteStreamDialer {
  down = false;
  dials = 0;

  constructor(readonly inner: ByteStreamDialer) {}

  async dial(path: string): Promise<ByteStream> {
    this.dials += 1;
    if (this.down) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
    return this.inner.dial(path);
  }
}

function setup(options: FakeHcServerOptions = {}) {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const transport = new FakeByteTransport();
  const server = new FakeHcServer(transport, { nowMs: () => clock.now(), ...options });
  const dialer = new FlakyDialer(transport);
  const host = new HerdrCoreTerminalHost({ socketPath: server.path, dialer, scheduler });
  return { clock, scheduler, transport, server, dialer, host };
}

const command = (session = "session-1") => ({ command: ["echo-agent", "--flag"], cwd: "/work/repo", env: { FIXTURE: "1" }, labels: { "cove.session": session }, cols: 90, rows: 20 });

describe("herdr-core/adapter", () => {
  test("refuses a core older than the minimum version with terminal_host_incompatible", async () => {
    const { server, host } = setup({ version: "0.1.0" });
    try {
      await expect(host.start(command())).rejects.toMatchObject({ code: TERMINAL_HOST_INCOMPATIBLE });
    } finally {
      host.close();
      server.stop();
    }
  });

  test("refuses another protocol generation with terminal_host_incompatible", async () => {
    const { server, host } = setup({ generation: 2 });
    try {
      await expect(host.start(command())).rejects.toMatchObject({ code: TERMINAL_HOST_INCOMPATIBLE });
    } finally {
      host.close();
      server.stop();
    }
  });

  test("runs with the command, cwd, env, size and cove/herdr labels, and does not start it with keep", async () => {
    const { server, host } = setup();
    try {
      await host.start(command());
      const run = server.calls.find((call) => call.method === "terminal.run");
      expect(run).toBeDefined();
      expect(run?.params).toMatchObject({
        argv: ["echo-agent", "--flag"],
        cwd: "/work/repo",
        env: { FIXTURE: "1" },
        no_parent: true,
        size: { cols: 90, rows: 20 },
      });
      expect(run?.params.labels).toMatchObject({ "cove.session": "session-1", "herdr.space": "repo", "herdr.tab": "cove-ession-1" });
      expect(run?.params).not.toHaveProperty("keep");
    } finally {
      host.close();
      server.stop();
    }
  });

  test("attaches passively and resizes only when a Cove client takes the terminal over", async () => {
    const { server, host } = setup();
    try {
      const started = await host.start(command());
      const attachment = await host.attach(started.terminal, { cols: 50, rows: 10 }, { onOutput: () => undefined, onClosed: () => undefined });
      const attach = server.calls.find((call) => call.method === "terminal.attach");
      expect(attach?.params).toMatchObject({ resumed: true });
      expect(server.terminal(started.terminal)).toMatchObject({ cols: 90, rows: 20 });
      attachment.resize(120, 40);
      expect(server.terminal(started.terminal)).toMatchObject({ cols: 120, rows: 40 });
      attachment.close();
    } finally {
      host.close();
      server.stop();
    }
  });

  test("writes as plain DATA when the core does not advertise automatic input", async () => {
    const { server, host } = setup({ features: [] });
    try {
      const started = await host.start(command());
      const attachment = await host.attach(started.terminal, { cols: 90, rows: 20 }, { onOutput: () => undefined, onClosed: () => undefined });
      attachment.write(utf8Encode("hello"));
      const input = server.terminal(started.terminal).inputs.at(-1);
      expect(utf8Decode(input?.bytes ?? new Uint8Array())).toBe("hello");
      expect(input?.automatic).toBe(false);
      attachment.close();
    } finally {
      host.close();
      server.stop();
    }
  });

  test("a missed event does not restart terminal streams", async () => {
    const { server, host } = setup();
    try {
      const started = await host.start(command());
      const restarts: string[] = [];
      host.onEvent((event) => {
        if (event.type === "restart") restarts.push(event.terminal ?? "*");
      });
      server.missed();
      expect(restarts).toEqual([]);
      expect((await host.list({ labels: { "cove.session": "session-1" } })).map((record) => record.terminal)).toEqual([started.terminal]);
    } finally {
      host.close();
      server.stop();
    }
  });

  test("reconnects after the core drops the connections, restarts then, and finds the same terminals", async () => {
    const { scheduler, server, host } = setup();
    try {
      const started = await host.start(command());
      const restarts: string[] = [];
      host.onEvent((event) => {
        if (event.type === "restart") restarts.push(event.terminal ?? "*");
      });
      server.dropConnections();
      // The node hears about it only once a connection is back: repairing during the restart window fails.
      expect(restarts).toEqual([]);
      await scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
      await flushMicrotasks(30);
      expect(restarts).toEqual(["*"]);
      const found = await host.list({ labels: { "cove.session": "session-1" } });
      expect(found.map((record) => record.terminal)).toEqual([started.terminal]);
      const attachment = await host.attach(started.terminal, { cols: 90, rows: 20 }, { onOutput: () => undefined, onClosed: () => undefined });
      attachment.close();
    } finally {
      host.close();
      server.stop();
    }
  });

  test("keeps retrying with backoff until the core is back, then says restart once", async () => {
    const { scheduler, server, dialer, host } = setup();
    try {
      const started = await host.start(command());
      const restarts: string[] = [];
      host.onEvent((event) => {
        if (event.type === "restart") restarts.push(event.terminal ?? "*");
      });
      dialer.down = true;
      server.dropConnections();
      await scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
      await scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS * 2);
      expect(restarts).toEqual([]);
      const dialsWhileDown = dialer.dials;
      dialer.down = false;
      await scheduler.advanceBy(10 * 60_000);
      await flushMicrotasks(30);
      expect(dialer.dials).toBeGreaterThan(dialsWhileDown);
      expect(restarts).toEqual(["*"]);
      const found = await host.list({ labels: { "cove.session": "session-1" } });
      expect(found.map((record) => record.terminal)).toEqual([started.terminal]);
    } finally {
      host.close();
      server.stop();
    }
  });

  test("closing during backoff cancels the retry", async () => {
    const { host, server, scheduler, dialer } = setup();
    await host.list();
    server.dropConnections();
    expect(scheduler.pendingCount()).toBe(1);
    const before = dialer.dials;
    host.close();
    expect(scheduler.pendingCount()).toBe(0);
    await scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
    expect(dialer.dials).toBe(before);
  });

  test("a reconnect dial that finishes after close cannot reopen the host or report a restart", async () => {
    const { host, server, scheduler, dialer, transport } = setup();
    await host.list();
    const events: string[] = [];
    host.onEvent((event) => events.push(event.type));
    server.dropConnections();
    const late = Promise.withResolvers<ByteStream>();
    const dial = spyOn(dialer, "dial").mockReturnValueOnce(late.promise);
    await scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
    expect(dial).toHaveBeenCalledTimes(1);
    const pending = host.list();
    host.close();
    late.resolve(await transport.dial(server.path));
    await expect(pending).rejects.toMatchObject({ code: TERMINAL_HOST_UNAVAILABLE });
    expect(dial).toHaveBeenCalledTimes(1);
    expect(host.online).toBe(false);
    expect(server.connections.size).toBe(0);
    expect(scheduler.pendingCount()).toBe(0);
    expect(events).toEqual([]);
  });

  test("close releases partially connected sockets and cancels an unanswered hello", async () => {
    const { host, server, scheduler, dialer, transport } = setup();
    const [client, silent] = createBytePair();
    const hello = Promise.withResolvers<void>();
    silent.onData(() => hello.resolve());
    spyOn(dialer, "dial")
      .mockResolvedValueOnce(await transport.dial(server.path))
      .mockResolvedValueOnce(client);
    const pending = host.list();
    await hello.promise;
    expect(scheduler.pendingCount()).toBe(1);
    host.close();
    expect(scheduler.pendingCount()).toBe(0);
    expect(server.connections.size).toBe(0);
    await expect(pending).rejects.toMatchObject({ code: TERMINAL_HOST_UNAVAILABLE });
    expect(scheduler.pendingCount()).toBe(0);
  });

  test("recognizes HC_TERMINAL_ID from a program's environment", async () => {
    const { server, host } = setup();
    try {
      expect(host.recognize({ HC_TERMINAL_ID: "t7" })).toBe("t7");
      expect(host.recognize({})).toBeUndefined();
    } finally {
      host.close();
      server.stop();
    }
  });

  test("on Windows an access-denied pipe reports terminal_host_access_denied and still runs the single auto-start", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const events: unknown[] = [];
    const log = createLogger({ now: () => clock.now(), write: (line) => events.push(JSON.parse(line)) });
    let starts = 0;
    const host = new HerdrCoreTerminalHost({
      socketPath: "\\\\.\\pipe\\herdr-core-test-default.sock",
      dialer: {
        async dial() {
          throw Object.assign(new Error("Failed to connect"), { code: "ECONNREFUSED" });
        },
      },
      scheduler,
      platform: "win32",
      startCommand: ["hc", "server", "start"],
      runner: {
        async exec() {
          starts += 1;
          return { exitCode: 0, stdout: "", stderr: "" };
        },
      },
      log,
    });
    try {
      await expect(host.list()).rejects.toMatchObject({ code: TERMINAL_HOST_ACCESS_DENIED });
      expect(starts).toBe(1);
      expect(events).toContainEqual(expect.objectContaining({ event: "terminal_host_starting" }));
      await scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
      await flushMicrotasks(30);
      expect(starts).toBe(1);
      expect(events).toContainEqual(expect.objectContaining({ event: "terminal_host_reconnect_failed", code: TERMINAL_HOST_ACCESS_DENIED }));
    } finally {
      host.close();
    }
  });

  test("on Windows a connected host diagnoses the pipe as ok without dialing again", async () => {
    const transport = new FakeByteTransport();
    const server = new FakeHcServer(transport, { nowMs: () => 0 });
    const dialer = new FlakyDialer(transport);
    const host = new HerdrCoreTerminalHost({ socketPath: server.path, dialer, scheduler: new FakeScheduler(new FakeClock()), platform: "win32" });
    try {
      await host.list();
      const dials = dialer.dials;
      expect(await host.diagnose(false)).toEqual({ name: HC_PIPE_CHECK, ok: true });
      expect(dialer.dials).toBe(dials);
    } finally {
      host.close();
      server.stop();
    }
  });

  test("on Windows a missing pipe stays terminal_host_unavailable", async () => {
    const host = new HerdrCoreTerminalHost({
      socketPath: "\\\\.\\pipe\\herdr-core-test-default.sock",
      dialer: {
        async dial() {
          throw Object.assign(new Error("Failed to connect"), { code: "ENOENT" });
        },
      },
      scheduler: new FakeScheduler(new FakeClock()),
      platform: "win32",
    });
    try {
      await expect(host.list()).rejects.toMatchObject({ code: TERMINAL_HOST_UNAVAILABLE });
    } finally {
      host.close();
    }
  });
});
