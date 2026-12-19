// The private Unix socket admits local clients and resolves the live session for CLI calls and hooks.
import { expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { CliSocketClient } from "../../src/cli/client.js";
import { forwardHook } from "../../src/cli/hook.js";
import { runThinCli } from "../../src/cli/index.js";
import { CliSocketServer } from "../../src/node/cli-socket/server.js";
import { createBunUnixTransport, type UnixLineConnection } from "../../src/platform/socket.js";
import { readHookEnvironment, readProcessEnv } from "../../src/shared/env.js";
import { cliSocketPath } from "../../src/shared/node-socket.js";
import { posixHost } from "../support/platform.js";
import { FakeClock, FakeScheduler, FakeUnixTransport } from "./helpers.js";

test("cove send on a private socket identifies a running local session or the device owner", async () => {
  const root = mkdtempSync(join(tmpdir(), "cove-s-"));
  const socketPath = cliSocketPath(root);
  const transport = createBunUnixTransport();
  const forwarded: unknown[] = [];
  const live = new Map([["session-a", "claude-code"]]);
  const server = new CliSocketServer({
    socketPath,
    transport,
    sessionAgent: (id) => live.get(id),
    control: {
      async requestCliCall({ op, identity }) {
        forwarded.push({ op, identity });
        return { input_id: "recipient:fixture" };
      },
    },
  });
  const send = async (session?: string) => {
    const env = readProcessEnv({ COVE_NODE_DIR: root, HOME: root, ABP_SESSION_ID: session });
    let stderr = "";
    const code = await runThinCli(
      ["send", "recipient", "hello"],
      { ...env, isTTY: false },
      {
        transport,
        writeOut: () => undefined,
        writeErr: (text) => {
          stderr += text;
        },
      },
    );
    return { code, error: stderr ? JSON.parse(stderr).error.name : undefined };
  };
  try {
    chmodSync(root, 0o755);
    await server.start();
    try {
      if (posixHost) {
        const socket = lstatSync(socketPath);
        expect(socket.isSocket()).toBe(true);
        expect(socket.mode & 0o777).toBe(0o600);
        expect(statSync(root).mode & 0o777).toBe(0o700);
      } else {
        expect(existsSync(socketPath)).toBe(true);
      }

      expect(await send("session-a")).toMatchObject({ code: 0 });
      expect(await send("other-node-session")).toEqual({ code: 4, error: "invalid_credentials" });
      live.delete("session-a");
      expect(await send("session-a")).toEqual({ code: 4, error: "invalid_credentials" });
      expect(await send()).toMatchObject({ code: 0 });
      expect(forwarded).toEqual([
        { op: "session/prompt", identity: { kind: "session", session: "session-a" } },
        { op: "session/prompt", identity: { kind: "device" } },
      ]);
    } finally {
      await server.stop();
    }
    expect(existsSync(socketPath)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a global hook carries a session id over the private socket and preserves the decision", async () => {
  const root = mkdtempSync(join(tmpdir(), "cove-hook-"));
  const socketPath = cliSocketPath(root);
  try {
    const received: unknown[] = [];
    const transport = createBunUnixTransport();
    let live = true;
    const server = new CliSocketServer({
      socketPath,
      transport,
      sessionAgent: (id) => (live && id === "s1" ? "claude-code" : undefined),
      receiveHook: async (session, body) => {
        received.push([session, body]);
        return { status: 200, body: '{"decision":"allow"}' };
      },
      control: {
        requestCliCall: async () => {
          throw new Error("not a hub call");
        },
      },
    });
    await server.start();
    try {
      const body = JSON.stringify({ hook_event_name: "PermissionRequest", session_id: "native" });
      const writes: string[] = [];
      const client = new CliSocketClient({ socketPath, transport, scheduler: new FakeScheduler(new FakeClock()) });
      const env = readHookEnvironment({ COVE_NODE_DIR: root, ABP_SESSION_ID: "s1" });
      await forwardHook("claude", env, {
        read: async () => body,
        relay: (caller, agent, payload) => client.hook({ session_id: caller.session!, agent, body: payload }),
        write: (value) => {
          writes.push(value);
        },
      });
      expect(received).toEqual([["s1", body]]);
      expect(writes).toEqual(['{"decision":"allow"}']);
      expect(await client.hook({ session_id: "s1", agent: "agy", body })).toBeUndefined();
      expect(await client.hook({ session_id: "foreign", agent: "claude-code", body })).toBeUndefined();
      live = false;
      expect(await client.hook({ session_id: "s1", agent: "claude-code", body })).toBeUndefined();
      expect(received).toHaveLength(1);
    } finally {
      await server.stop();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a hook deadline includes connecting and closes a late socket without sending", async () => {
  const scheduler = new FakeScheduler(new FakeClock());
  const attempt = Promise.withResolvers<UnixLineConnection>();
  const client = new CliSocketClient({
    socketPath: "/fixture/cli.sock",
    scheduler,
    timeoutMs: 1000,
    transport: {
      connect: () => attempt.promise,
      listen: async () => {
        throw new Error("unexpected listen");
      },
    },
  });
  const reply = client.hook({ session_id: "s1", agent: "claude-code", body: "{}" });
  await scheduler.advanceBy(1000);
  expect(await reply).toBeUndefined();
  const closed = Promise.withResolvers<void>();
  let sent = false;
  attempt.resolve({
    close: closed.resolve,
    sendLine: () => {
      sent = true;
    },
    onLine: () => () => undefined,
    onClose: () => () => undefined,
  });
  await closed.promise;
  expect(sent).toBe(false);
});

for (const terminal of [false, true])
  test("ordered observation acknowledgements do not wait for processing or a pending decision, terminal=" + terminal, async () => {
    const transport = new FakeUnixTransport();
    const socketPath = "/test/cli.sock";
    const gate = Promise.withResolvers<void>();
    const decision = Promise.withResolvers<void>();
    const seen: string[] = [];
    const first = Promise.withResolvers<void>();
    const last = Promise.withResolvers<void>();
    const server = new CliSocketServer({
      socketPath,
      transport,
      sessionAgent: () => "claude-code",
      resolveTerminalHook: async () => "s",
      control: { requestCliCall: async () => null },
      receiveHook: async (session, body) => {
        const event = JSON.parse(body).hook_event_name;
        seen.push(session + "/" + event);
        if (event === "SessionStart") {
          first.resolve();
          await gate.promise;
        }
        if (event === "PermissionRequest") {
          await decision.promise;
          return { status: 200, body: "decision" };
        }
        if (event === "Stop") last.resolve();
        return { status: 200, body: "ignored" };
      },
    });
    await server.start();
    const client = new CliSocketClient({ socketPath, transport, scheduler: new FakeScheduler(new FakeClock()) });
    const send = (event: string) =>
      client.hook({ ...(terminal ? { terminal: "tty", hook_pid: 12 } : { session_id: "s" }), agent: "claude-code", body: JSON.stringify({ session_id: "native", hook_event_name: event }) });
    expect(await send("SessionStart")).toEqual({ status: 200, body: "" });
    await first.promise;
    expect(await send("PreToolUse")).toEqual({ status: 200, body: "" });
    expect(seen).toEqual(["s/SessionStart"]);
    const pending = send("PermissionRequest");
    expect(await send("Stop")).toEqual({ status: 200, body: "" });
    gate.resolve();
    await last.promise;
    expect(seen).toEqual(["s/SessionStart", "s/PreToolUse", "s/PermissionRequest", "s/Stop"]);
    decision.resolve();
    expect(await pending).toEqual({ status: 200, body: "decision" });
    await server.stop();
  });

test("the local socket uses the hook rules of the adapters loaded by the bridge", async () => {
  const transport = new FakeUnixTransport();
  const socketPath = "/test/cli.sock";
  const server = new CliSocketServer({
    socketPath,
    transport,
    adapters: [echo],
    sessionAgent: () => echo.id,
    receiveHook: async () => ({ status: 200, body: "decision" }),
    control: { requestCliCall: async () => null },
  });
  await server.start();
  try {
    const client = new CliSocketClient({ socketPath, transport, scheduler: new FakeScheduler(new FakeClock()) });
    const send = (event: string) => client.hook({ session_id: "s", agent: echo.id, body: JSON.stringify({ event }) });
    expect(await send("Stop")).toEqual({ status: 200, body: "" });
    expect(await send("PermissionRequest")).toEqual({ status: 200, body: "decision" });
    expect(await send("Unrecognized")).toBeUndefined();
  } finally {
    await server.stop();
  }
});
