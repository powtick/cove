// The node's terminal layer against the in-memory host: the screen, input order, restart reattach and
// repair after the host's connection drops.
import { afterEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { createNodePaths, type NodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { SessionTerminals, type StartedTerminal } from "../../src/node/terminal/sessions.js";
import { TERMINAL_HOST_INCOMPATIBLE, TERMINAL_HOST_UNAVAILABLE, TerminalHostError } from "../../src/node/terminal-hosts/host.js";
import { noopLogger } from "../../src/shared/log.js";
import { FakeClock, FakeScheduler } from "./helpers.js";
import { type FakeProgram, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makePaths(): NodePaths {
  const dir = mkdtempSync(join(tmpdir(), "cove-terminal-"));
  dirs.push(dir);
  return createNodePaths(dir);
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function openTerminals(paths: NodePaths, daemon: FakeTerminalDaemon, callbacks = {}) {
  const host = new FakeTerminalHost(daemon);
  const terminals = await SessionTerminals.open({ records: new TerminalRecords(paths.terminalsFile), host, callbacks, scheduler: new FakeScheduler(new FakeClock()) });
  return { host, terminals };
}

function startParams(session = "s-1") {
  return {
    session,
    agent: "echo",
    run: `${session}.1`,
    program: "echo-agent",
    args: [],
    cwd: "/work",
    env: { ABP_SESSION_ID: session },
    cols: 80,
    rows: 24,
  };
}

const text = (bytes: Uint8Array | undefined): string => utf8Decode(bytes ?? new Uint8Array());

test("starts, shows live output, writes input in order, resizes and closes", async () => {
  const paths = makePaths();
  const daemon = new FakeTerminalDaemon();
  const exits: string[] = [];
  const { terminals } = await openTerminals(paths, daemon, { onExited: (session: string) => exits.push(session) });
  try {
    const started: StartedTerminal = await terminals.start(startParams());
    expect(started.alive).toBe(true);
    expect(started.cols).toBe(80);
    expect(started.rows).toBe(24);
    const address = daemon.addressOf("s-1");
    daemon.output(address, utf8Encode("$ ready\r\n"));
    await terminals.settled("s-1");
    expect(terminals.snapshot("s-1")?.lines.slice(0, 1)).toEqual(["$ ready"]);

    await terminals.write("s-1", utf8Encode("hello"));
    await terminals.write("s-1", utf8Encode(" world"));
    expect(daemon.terminal(address).inputs.map((input) => text(input.bytes))).toEqual(["hello", " world"]);

    terminals.resize("s-1", 120, 40);
    await terminals.settled("s-1");
    expect(terminals.snapshot("s-1")).toMatchObject({ cols: 120, rows: 40 });
    expect(daemon.terminal(address)).toMatchObject({ cols: 120, rows: 40 });

    await terminals.end("s-1");
    await terminals.idle();
    expect(exits).toEqual(["s-1"]);
    expect(terminals.snapshot("s-1")).toBeUndefined();
    expect(await new TerminalRecords(paths.terminalsFile).load()).toEqual([]);
  } finally {
    terminals.close();
  }
});

test("answers the queries the host leaves to the node, and never the probe", async () => {
  const paths = makePaths();
  const daemon = new FakeTerminalDaemon();
  const { terminals } = await openTerminals(paths, daemon);
  try {
    await terminals.start(startParams());
    const address = daemon.addressOf("s-1");
    daemon.output(address, utf8Encode("\x1b[6n"));
    await terminals.settled("s-1");
    expect(text(terminals.takeReplies("s-1"))).toBe("\x1b[1;1R");
    await terminals.end("s-1");
    await terminals.idle();
  } finally {
    terminals.close();
  }
});

test("reattaches the program after a node restart, screen and records intact", async () => {
  const paths = makePaths();
  const daemon = new FakeTerminalDaemon();
  const first = await openTerminals(paths, daemon);
  try {
    await first.terminals.start(startParams("s-keep"));
    daemon.output(daemon.addressOf("s-keep"), utf8Encode("before restart\r\n"));
    await first.terminals.settled("s-keep");
    first.terminals.detachAll();
  } finally {
    first.terminals.close();
  }

  const second = await openTerminals(paths, daemon);
  try {
    const reattached = await second.terminals.reattachAll();
    expect(reattached).toHaveLength(1);
    expect(reattached[0]).toMatchObject({ session: "s-keep", alive: true, cols: 80, rows: 24 });
    expect(text(reattached[0]?.firstScreen)).toContain("before restart");
    expect(reattached[0]?.snapshot?.lines[0]).toBe("before restart");
    await second.terminals.write("s-keep", utf8Encode("after"));
    expect(text(daemon.terminal(daemon.addressOf("s-keep")).inputs.at(-1)?.bytes)).toBe("after");
  } finally {
    second.terminals.close();
  }
});

test("closes a session that ended while the node was down", async () => {
  const paths = makePaths();
  const daemon = new FakeTerminalDaemon();
  const first = await openTerminals(paths, daemon);
  await first.terminals.start(startParams("s-gone"));
  first.terminals.detachAll();
  daemon.exit(daemon.addressOf("s-gone"), 3);
  first.terminals.close();

  const second = await openTerminals(paths, daemon);
  const remove = spyOn(second.host, "removeFinished");
  try {
    const reattached = await second.terminals.reattachAll();
    expect(reattached).toHaveLength(1);
    expect(reattached[0]).toMatchObject({ session: "s-gone", alive: false, exitCode: 3 });
    expect(await new TerminalRecords(paths.terminalsFile).load()).toEqual([]);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(daemon.terminals.size).toBe(0);
  } finally {
    second.terminals.close();
  }
});

test.each(["exit", "startup"])("a different PID at a finished address is protected during %s cleanup", async (path) => {
  const daemon = new FakeTerminalDaemon();
  const { terminals, host } = await openTerminals(makePaths(), daemon);
  const remove = spyOn(host, "removeFinished");
  try {
    await terminals.start(startParams());
    const address = daemon.addressOf("s-1");
    if (path === "startup") terminals.detachAll();
    const current = daemon.terminal(address);
    current.keep = true;
    current.pid++;
    daemon.exit(address);
    if (path === "startup") await terminals.reattachAll();
    await terminals.idle();
    expect(terminals.recordedSessions()).toEqual([]);
    expect(remove).not.toHaveBeenCalled();
    expect(daemon.terminal(address).state).toBe("finished");
  } finally {
    terminals.close();
  }
});

test("closing with no stream left detects a changed PID without waiting for a restart event", async () => {
  const daemon = new FakeTerminalDaemon();
  const exits: string[] = [];
  const { terminals } = await openTerminals(makePaths(), daemon, { onExited: (session: string) => exits.push(session) });
  try {
    await terminals.start(startParams());
    const current = daemon.terminal(daemon.addressOf("s-1"));
    daemon.dropStreams();
    current.keep = true;
    current.pid++;
    await terminals.end("s-1");
    await terminals.idle();
    expect(exits).toEqual(["s-1"]);
    expect(current.signals).toEqual([]);
    expect(daemon.terminal(current.address).state).toBe("live");
  } finally {
    terminals.close();
  }
});

test("a host without inspect distinguishes a live terminal with a changed label from a missing terminal", async () => {
  const daemon = new FakeTerminalDaemon();
  const { terminals } = await openTerminals(makePaths(), daemon);
  try {
    await terminals.start(startParams());
    terminals.detachAll();
    const current = daemon.terminal(daemon.addressOf("s-1"));
    Object.assign(current.labels, { "cove.session": "other" });
    await terminals.endAll();
    expect(terminals.recordedSessions()).toEqual(["s-1"]);
    expect(current.signals).toEqual([]);
    expect(daemon.terminal(current.address).state).toBe("live");
  } finally {
    terminals.close();
  }
});

test("rebuilds the screen from the host's paint after a dropped connection", async () => {
  const paths = makePaths();
  const daemon = new FakeTerminalDaemon();
  const screens: number[] = [];
  const { terminals } = await openTerminals(paths, daemon, { onSnapshot: () => screens.push(1) });
  try {
    await terminals.start(startParams("s-repair"));
    const address = daemon.addressOf("s-repair");
    daemon.output(address, utf8Encode("line one\r\n"));
    await terminals.settled("s-repair");
    screens.length = 0;
    daemon.dropStreams();
    daemon.emit({ type: "restart" });
    await terminals.idle();
    expect(screens).toHaveLength(1);
    expect(terminals.snapshot("s-repair")?.lines[0]).toBe("line one");
    // A restart notice with the stream still open does not disturb a healthy session (a missed event).
    daemon.emit({ type: "restart" });
    await terminals.idle();
    expect(screens).toHaveLength(1);
    daemon.output(address, utf8Encode("line two\r\n"));
    await terminals.settled("s-repair");
    expect(terminals.snapshot("s-repair")?.lines.slice(0, 2)).toEqual(["line one", "line two"]);
    await terminals.end("s-repair");
    await terminals.idle();
  } finally {
    terminals.close();
  }
});

test("an empty node reports a failed inventory only on change and once on recovery", async () => {
  const host = new FakeTerminalHost();
  const events: unknown[] = [];
  const terminals = await SessionTerminals.open({
    records: new TerminalRecords(makePaths().terminalsFile),
    host,
    scheduler: new FakeScheduler(new FakeClock()),
    log: { ...noopLogger, warn: (event, fields) => events.push({ event, ...fields }), info: (event) => events.push({ event }) },
  });
  const list = spyOn(host, "list");
  const unavailable = new TerminalHostError(TERMINAL_HOST_UNAVAILABLE);
  const incompatible = new TerminalHostError(TERMINAL_HOST_INCOMPATIBLE);
  try {
    list.mockRejectedValue(unavailable);
    await terminals.reattachAll();
    await terminals.retryStartupInventory();
    list.mockRejectedValue(incompatible);
    await terminals.retryStartupInventory();
    await terminals.retryStartupInventory();
    expect(terminals.startupInventory).toBeUndefined();
    list.mockResolvedValue([]);
    await terminals.retryStartupInventory();
    expect(terminals.startupInventory?.live.size).toBe(0);
    host.daemon.emit({ type: "restart" });
    await terminals.idle();
    list.mockRejectedValue(incompatible);
    host.daemon.emit({ type: "restart" });
    await terminals.idle();
    expect(events).toEqual([
      { event: "terminal_reattach_deferred", code: TERMINAL_HOST_UNAVAILABLE },
      { event: "terminal_repair_failed", code: TERMINAL_HOST_INCOMPATIBLE },
      { event: "terminal_inventory_recovered" },
      { event: "terminal_repair_failed", code: TERMINAL_HOST_INCOMPATIBLE },
    ]);
  } finally {
    list.mockRestore();
    terminals.close();
    host.close();
  }
});

test("a program that ignores input records it all, in order, once attached", async () => {
  const paths = makePaths();
  const writes: string[] = [];
  const program: FakeProgram = {
    write: (bytes) => writes.push(text(bytes)),
    resize: () => undefined,
    kill: () => undefined,
    onData: () => () => undefined,
    onExit: () => () => undefined,
    close: () => undefined,
  };
  const daemon = new FakeTerminalDaemon({ spawn: () => program });
  const { terminals } = await openTerminals(paths, daemon);
  try {
    await terminals.start(startParams("s-prog"));
    await terminals.write("s-prog", utf8Encode("a"));
    await terminals.write("s-prog", utf8Encode("b"));
    expect(writes).toEqual(["a", "b"]);
    await terminals.end("s-prog");
    await terminals.idle();
  } finally {
    terminals.close();
  }
});
