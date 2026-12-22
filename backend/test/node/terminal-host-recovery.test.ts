// The terminal layer with the real herdr-core adapter over a fake hc: what happens when hc is unreachable,
// restarts quickly or slowly, is too old, replaces a lost program with a keep shell, or ends a program.
import { expect, onTestFinished, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TerminalDisplay, utf8Decode, utf8Encode } from "@agent-bridge/protocol";
import { createNodePaths, type NodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { type ReattachedTerminal, SessionTerminals } from "../../src/node/terminal/sessions.js";
import { type HerdrCoreHostOptions, HerdrCoreTerminalHost } from "../../src/node/terminal-hosts/herdr-core/adapter.js";
import { TERMINAL_HOST_INCOMPATIBLE, TERMINAL_HOST_UNAVAILABLE, type TerminalHost } from "../../src/node/terminal-hosts/host.js";
import type { ByteStream, ByteStreamDialer } from "../../src/platform/socket.js";
import { TERMINAL_FOREGROUND_GRACE_MS, TERMINAL_HOST_RECONNECT_INITIAL_MS } from "../../src/shared/constants.js";
import { createLogger, type Logger } from "../../src/shared/log.js";
import { FakeClock, FakeScheduler, flushMicrotasks } from "./helpers.js";
import { FakeByteTransport } from "./terminal-hosts/fake-bytes.js";
import { FakeHcServer } from "./terminal-hosts/fake-hc.js";

class FlakyDialer implements ByteStreamDialer {
  down = false;
  attempts = 0;

  constructor(readonly inner: ByteStreamDialer) {}

  async dial(path: string): Promise<ByteStream> {
    this.attempts++;
    if (this.down) throw Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
    return this.inner.dial(path);
  }
}

interface Harness {
  readonly paths: NodePaths;
  readonly clock: FakeClock;
  readonly scheduler: FakeScheduler;
  readonly server: FakeHcServer;
  readonly dialer: FlakyDialer;
  readonly host: TerminalHost;
  readonly terminals: SessionTerminals;
  readonly outputs: string[];
  readonly inputs: string[];
  readonly exited: { session: string; run?: string; exitCode?: number; signal?: number | string }[];
  readonly reattached: ReattachedTerminal[];
  address(session: string): string;
  close(): Promise<void>;
}

interface RecoveryPaths extends NodePaths {
  readonly cleanup: AsyncDisposableStack;
}

async function openLayer(
  paths: RecoveryPaths,
  options: {
    server?: FakeHcServer;
    dialer?: FlakyDialer;
    clock?: FakeClock;
    scheduler?: FakeScheduler;
    log?: Logger;
    signalProcess?: HerdrCoreHostOptions["signalProcess"];
    handleExit?: () => Promise<void>;
  } = {},
): Promise<Harness> {
  const clock = options.clock ?? new FakeClock();
  const scheduler = options.scheduler ?? new FakeScheduler(clock);
  const transport = new FakeByteTransport();
  const server = options.server ?? new FakeHcServer(transport, { nowMs: () => clock.now() });
  const dialer = options.dialer ?? new FlakyDialer(transport);
  const host = new HerdrCoreTerminalHost({ socketPath: server.path, dialer, scheduler, ...(options.signalProcess && { signalProcess: options.signalProcess }) });
  let terminals: SessionTerminals | undefined;
  let closing: Promise<void> | undefined;
  const close = () =>
    (closing ??= (async () => {
      terminals?.close();
      host.close();
      server.stop();
      await terminals?.idle();
    })());
  paths.cleanup.defer(close);
  const outputs: string[] = [];
  const inputs: string[] = [];
  const exited: Harness["exited"] = [];
  const reattached: ReattachedTerminal[] = [];
  terminals = await SessionTerminals.open({
    records: new TerminalRecords(paths.terminalsFile),
    scheduler,
    host,
    ...(options.log && { log: options.log }),
    callbacks: {
      onOutput: (_session, bytes) => outputs.push(utf8Decode(bytes)),
      onExited: (session, { tail: _tail, ...info }) => {
        exited.push({ session, ...info });
        return options.handleExit?.();
      },
      onReattached: (terminal) => reattached.push(terminal),
    },
  });
  server.onInput((_terminal, input) => inputs.push(utf8Decode(input.bytes)));
  const address = (session: string) => {
    for (const terminal of server.terminals.values()) {
      if (terminal.labels["cove.session"] === session) return terminal.address;
    }
    throw new Error(`no hc terminal for ${session}`);
  };
  return {
    paths,
    clock,
    scheduler,
    server,
    dialer,
    host,
    terminals,
    outputs,
    inputs,
    exited,
    reattached,
    address,
    close,
  };
}

function makePaths(): RecoveryPaths {
  const cleanup = new AsyncDisposableStack();
  const dir = mkdtempSync(join(tmpdir(), "cove-recovery-"));
  cleanup.defer(() => rm(dir, { recursive: true, force: true }));
  onTestFinished(() => cleanup.disposeAsync());
  return { ...createNodePaths(dir), cleanup };
}

function startParams(session = "s-1") {
  return { session, agent: "echo", run: `${session}.1`, program: "echo-agent", args: [], cwd: "/work", env: {}, cols: 80, rows: 24 };
}

async function recover(t: Harness, delayMs: number): Promise<void> {
  t.dialer.down = false;
  await t.scheduler.advanceBy(delayMs);
  await flushMicrotasks(30);
  await t.terminals.idle();
}

async function adoptShell(t: Harness) {
  const shell = await t.host.start({ command: ["/bin/sh"], cwd: "/work", env: {}, labels: {}, cols: 80, rows: 24 });
  const terminal = t.server.terminal(shell.terminal);
  terminal.foreground = { pid: 201, name: "echo", cwd: "/work" };
  const current = (await t.host.inspect!(shell.terminal))!;
  const record = { session: "external", terminal: shell.terminal, pid: terminal.pid, foreground_pid: terminal.foreground.pid, agent: "echo" };
  expect((await t.terminals.takeOver(record, current))?.alive).toBe(true);
  return { terminal, record };
}

test("closing a claimed session removes its finished hc terminal after the local record", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.server.keepTerminal(address);
  const remove = t.host.removeFinished.bind(t.host);
  const recordsAtRemoval: string[][] = [];
  spyOn(t.host, "removeFinished").mockImplementation(async (terminal) => {
    recordsAtRemoval.push((await new TerminalRecords(t.paths.terminalsFile).load()).map((r) => r.session));
    await remove(terminal);
  });
  await t.terminals.end("s-1");
  await t.terminals.idle();
  expect(t.exited).toMatchObject([{ session: "s-1" }]);
  expect(recordsAtRemoval).toEqual([[]]);
  expect(t.server.calls.filter((c) => c.method === "terminal.rm")).toEqual([{ method: "terminal.rm", params: { terminal: address } }]);
  expect(t.server.terminals.size).toBe(0);
});

test("releasing an adopted agent leaves its external shell alone", async () => {
  const t = await openLayer(makePaths());
  const { terminal } = await adoptShell(t);
  delete terminal.foreground;
  await t.terminals.checkForegrounds();
  await t.terminals.idle();
  expect(t.exited).toEqual([{ session: "external" }]);
  expect(t.server.terminal(terminal.address).state).toBe("live");
  expect(t.server.calls.some((c) => c.method === "terminal.rm")).toBe(false);
});

test("an immediate exit removes the terminal and preserves the launch result", async () => {
  const t = await openLayer(makePaths());
  t.server.onRun(({ address }) => t.server.exit(address, 3));
  expect(await t.terminals.start({ ...startParams(), allowImmediateExit: true })).toMatchObject({ alive: false, exitCode: 3 });
  expect(t.server.terminals.size).toBe(0);
});

test("a close during recovery cannot kill or remove the replacement shell", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.server.replaceWithRecoveryShell(address);
  await t.terminals.end("s-1");
  await t.terminals.idle();
  expect(t.server.calls.some((c) => c.method === "terminal.kill" || c.method === "terminal.rm")).toBe(false);
  expect(t.server.terminal(address).state).toBe("live");
});

for (const reason of ["signaled", "holder_lost", "stopped_by_restart", "server_stop", "host_shutdown", "spawn_pending", "unknown_reason", undefined]) {
  test(`exit leaves a kept terminal available for recovery with reason ${reason ?? "missing"}`, async () => {
    const t = await openLayer(makePaths());
    await t.terminals.start(startParams());
    const address = t.address("s-1");
    t.server.keepTerminal(address);
    t.server.finish(address, reason);
    await t.terminals.idle();
    expect(t.exited).toMatchObject([{ session: "s-1" }]);
    expect(t.server.calls.some((c) => c.method === "terminal.rm")).toBe(false);
    expect(t.server.terminal(address).state).toBe("finished");
  });

  test(`the startup sweep spares only the kept terminal with reason ${reason ?? "missing"}`, async () => {
    const t = await openLayer(makePaths());
    const start = (session: string) => t.host.start({ command: ["sh"], env: {}, labels: { "cove.session": session }, cols: 80, rows: 24 });
    const kept = await start("kept");
    const ordinary = await start("ordinary");
    t.server.keepTerminal(kept.terminal);
    t.server.finish(kept.terminal, reason);
    t.server.finish(ordinary.terminal, reason);
    await t.terminals.reattachAll();
    expect(t.server.calls.filter((c) => c.method === "terminal.rm").map((c) => c.params.terminal)).toEqual([ordinary.terminal]);
    expect([...t.server.terminals.keys()]).toEqual([kept.terminal]);
  });
}

test("reattachment skips a kept terminal in recovery even before its PID changes", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.terminals.detachAll();
  t.server.keepTerminal(address);
  t.server.terminal(address).reason = "holder_lost";
  expect(await t.terminals.reattachAll()).toMatchObject([{ session: "s-1", alive: false }]);
  expect(t.server.terminal(address).state).toBe("live");
  expect(t.server.calls.some((c) => c.method === "terminal.kill" || c.method === "terminal.rm")).toBe(false);
});

test("ending detached programs keeps the record while hc may still recover the terminal", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.terminals.detachAll();
  t.server.keepTerminal(address);
  t.server.finish(address, "stopped_by_restart");
  await t.terminals.endAll();
  expect(t.terminals.recordedSessions()).toEqual(["s-1"]);
  expect(t.server.calls.some((c) => c.method === "terminal.kill" || c.method === "terminal.rm")).toBe(false);
});

test("a close before the old stream sends CLOSE spares the replacement and waits for the stream", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.server.keepTerminal(address);
  t.server.terminal(address).pid++;
  await t.terminals.end("s-1");
  expect(t.exited).toEqual([]);
  t.server.replaceWithRecoveryShell(address);
  await t.terminals.idle();
  expect(t.exited).toMatchObject([{ session: "s-1" }]);
  expect(t.server.calls.some((c) => c.method === "terminal.kill" || c.method === "terminal.rm")).toBe(false);
});

test("a kept program entering recovery during archive lookup cannot be killed", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.server.keepTerminal(address);
  t.terminals.detachAll();
  expect(await t.terminals.reattachAll()).toMatchObject([{ alive: true }]);
  await t.terminals.startupInventory!.endArchived(async (sessions) => {
    t.server.terminal(address).reason = "holder_lost";
    return sessions;
  });
  await t.terminals.idle();
  expect(t.server.calls.some((c) => c.method === "terminal.kill" || c.method === "terminal.rm")).toBe(false);
  expect(t.server.terminal(address)).toMatchObject({ state: "live", reason: "holder_lost" });
});

test("the startup sweep retries a failed removal after reattachment clears the record", async () => {
  const warnings: unknown[] = [];
  const t = await openLayer(makePaths(), { log: createLogger({ minLevel: "warn", now: () => 0, write: (line) => warnings.push(JSON.parse(line)) }) });
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  t.terminals.detachAll();
  t.server.exit(address);
  const remove = spyOn(t.host, "removeFinished").mockRejectedValueOnce(new Error("fixture"));
  await t.terminals.reattachAll();
  expect(warnings).toMatchObject([{ event: "terminal_remove_failed", session: "s-1", terminal: address, code: "terminal_remove_failed" }]);
  expect(remove).toHaveBeenCalledTimes(2);
  expect(t.server.terminals.size).toBe(0);
});

test("an archive confirmed after a failed reattach still cleans up the saved terminal", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.start(startParams());
  t.terminals.detachAll();
  spyOn(t.host, "attach").mockRejectedValueOnce(new Error("fixture attach failed"));
  expect(await t.terminals.reattachAll()).toEqual([]);
  expect(t.terminals.recordedSessions()).toEqual(["s-1"]);
  await t.terminals.startupInventory!.endArchived(async () => ["s-1"]);
  await t.terminals.idle();
  expect(t.terminals.recordedSessions()).toEqual([]);
  expect(t.server.terminals.size).toBe(0);
});

test("reconnect discovers a missed exit and drains its cleanup", async () => {
  const t = await openLayer(makePaths());
  await t.terminals.reattachAll();
  await t.terminals.start(startParams());
  t.server.dropConnections();
  t.server.exit(t.address("s-1"), 9);
  await recover(t, TERMINAL_HOST_RECONNECT_INITIAL_MS);
  expect(t.exited).toMatchObject([{ session: "s-1", exitCode: 9 }]);
  expect(t.server.terminals.size).toBe(0);
});

test("the first successful inventory sweeps every untracked finished Cove terminal, preserving live sessions and unrelated tabs", async () => {
  const t = await openLayer(makePaths());
  const start = async (session?: string) => (await t.host.start({ command: ["sh"], env: {}, labels: session === undefined ? {} : { "cove.session": session }, cols: 80, rows: 24 })).terminal;
  await t.terminals.start(startParams("active"));
  const active = t.address("active");
  t.terminals.detachAll();
  const old = await start("active");
  const orphan = await start("orphan");
  const unlabelled = await start();
  const empty = await start("");
  const closed = [await start("closed"), await start("closed")];
  t.server.keepTerminal(closed[0]!);
  for (const address of [old, unlabelled, empty, ...closed]) t.server.exit(address);

  t.server.terminalListResult = { invalid: true };
  await t.terminals.reattachAll();
  expect(t.server.calls.some((c) => c.method === "terminal.rm")).toBe(false);
  t.server.terminalListResult = undefined;
  await t.terminals.retryStartupInventory();
  expect(t.reattached).toMatchObject([{ session: "active", alive: true, record: { terminal: active } }]);
  expect(t.server.calls.filter((c) => c.method === "terminal.rm").map((c) => c.params.terminal)).toEqual(closed);
  expect([...t.server.terminals.keys()]).toEqual([active, old, orphan, unlabelled, empty]);
});

test("hc removal failures are logged without undoing exit or blocking cleanup of other sessions", async () => {
  const warnings: unknown[] = [];
  const t = await openLayer(makePaths(), { log: createLogger({ minLevel: "warn", now: () => 0, write: (line) => warnings.push(JSON.parse(line)) }) });
  await t.terminals.start(startParams());
  const address = t.address("s-1");
  spyOn(t.host, "removeFinished").mockRejectedValueOnce(Object.assign(new Error("fixture"), { code: "EIO" }));
  t.server.exit(address);
  await t.terminals.idle();
  expect(t.terminals.recordedSessions()).toEqual([]);
  expect(t.exited).toMatchObject([{ session: "s-1", exitCode: 0 }]);
  expect(warnings).toMatchObject([{ event: "terminal_remove_failed", session: "s-1", terminal: address, code: "EIO" }]);
  await t.terminals.start(startParams("second"));
  await t.terminals.end("second");
  await t.terminals.idle();
  expect([...t.server.terminals.keys()]).toEqual([address]);
});

test("a passive foreground poll neither logs failed listings nor dials during host backoff", async () => {
  const warnings: string[] = [];
  const t = await openLayer(makePaths(), { log: createLogger({ minLevel: "warn", now: () => 0, write: (line) => warnings.push(line) }) });
  const { terminal, record } = await adoptShell(t);
  t.server.terminalListResult = { invalid: true };
  await t.terminals.checkForegrounds();
  await t.terminals.checkForegrounds();
  expect(warnings).toEqual([]);
  t.server.terminalListResult = undefined;
  t.dialer.down = true;
  t.server.dropConnections();
  expect(t.host.online).toBe(false);
  const before = t.dialer.attempts;
  await t.terminals.checkForegrounds();
  expect(t.dialer.attempts).toBe(before);
  await t.scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
  expect(t.dialer.attempts).toBe(before + 1);
  await t.terminals.checkForegrounds();
  await t.terminals.checkForegrounds();
  expect(t.dialer.attempts).toBe(before + 1);
  expect(t.terminals.recordAt(terminal.address)).toEqual(record);
  expect(warnings).toEqual([]);
});

test("retirement verifies an unattached foreground again at the deadline and spares its replacement", async () => {
  const sent = Promise.withResolvers<void>();
  const signals: [number, string][] = [];
  const t = await openLayer(makePaths(), {
    signalProcess: (pid, signal) => {
      signals.push([pid, signal]);
      sent.resolve();
    },
  });
  const { terminal, record } = await adoptShell(t);
  t.terminals.detachAll();
  const ending = t.terminals.endAll();
  await sent.promise;
  expect(t.terminals.recordedSessions()).toContain(record.session);
  terminal.foreground = { pid: 301, name: "echo", cwd: "/work" };
  await t.scheduler.advanceBy(TERMINAL_FOREGROUND_GRACE_MS);
  await ending;
  expect(signals).toEqual([[201, "SIGTERM"]]);
  expect(terminal.state).toBe("live");
  expect(await new TerminalRecords(t.paths.terminalsFile).load()).toEqual([]);
});

test("input written while hc is being repaired is delivered once the stream is back", async () => {
  const t = await openLayer(makePaths());
  try {
    await t.terminals.start(startParams());
    t.dialer.down = true;
    t.server.dropConnections();
    await t.terminals.write("s-1", utf8Encode("typed-during-repair"));
    await t.terminals.idle();
    await recover(t, TERMINAL_HOST_RECONNECT_INITIAL_MS);
    await t.terminals.write("s-1", utf8Encode("typed-after"));
    const address = t.address("s-1");
    t.server.output(address, utf8Encode("output-after\r\n"));
    await t.terminals.settled("s-1");
    expect(t.outputs.join("")).toContain("output-after");
    expect(t.inputs).toContain("typed-after");
    expect(t.inputs).toEqual(expect.arrayContaining(["typed-during-repair", "typed-after"]));
  } finally {
    await t.close();
  }
});

test("hc back within the first retry (a normal hc update): the session keeps its output and input", async () => {
  const t = await openLayer(makePaths());
  try {
    await t.terminals.start(startParams());
    t.dialer.down = true;
    t.server.dropConnections();
    await t.terminals.idle();
    await recover(t, TERMINAL_HOST_RECONNECT_INITIAL_MS);
    t.server.output(t.address("s-1"), utf8Encode("output-after-update\r\n"));
    await t.terminals.write("s-1", utf8Encode("typed-after-update"));
    await t.terminals.settled("s-1");
    expect(t.outputs.join("")).toContain("output-after-update");
    expect(t.inputs).toContain("typed-after-update");
  } finally {
    await t.close();
  }
});

test("hc gone for longer than the first retry: retries continue until it is back, then the session reattaches", async () => {
  const t = await openLayer(makePaths());
  try {
    await t.terminals.start(startParams());
    t.dialer.down = true;
    t.server.dropConnections();
    await t.scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS);
    await t.scheduler.advanceBy(TERMINAL_HOST_RECONNECT_INITIAL_MS * 2);
    await t.terminals.idle();
    expect(t.inputs).toEqual([]);
    await recover(t, 10 * 60_000);
    t.server.output(t.address("s-1"), utf8Encode("output-long-gap\r\n"));
    await t.terminals.write("s-1", utf8Encode("typed-long-gap"));
    await t.terminals.settled("s-1");
    expect(t.outputs.join("")).toContain("output-long-gap");
    expect(t.inputs).toContain("typed-long-gap");
  } finally {
    await t.close();
  }
});

test("run and attach inherit node facts until a controller reports its own, including after restart", async () => {
  const paths = makePaths();
  const first = await openLayer(paths);
  const { terminals, server, address } = first;
  const calls = (method: string) => server.calls.filter((call) => call.method === method);
  const light = { fg: "#25272c", bg: "#ffffff", cursor: "#25272c", cell: [10, 20] };
  const dark: TerminalDisplay = { fg: "#d2d4d9", bg: "#17191d", cursor: "#eeeeee", cell: [16, 36] };
  await terminals.start(startParams("desktop"));
  await terminals.start(startParams("phone"));
  expect(calls("terminal.run")[0]?.params.display).toEqual(light);
  expect(calls("terminal.attach")[0]?.params.display).toEqual(light);

  terminals.display("desktop", dark);
  terminals.display("desktop", { ...dark, cell: [16, 36] });
  expect(server.facts).toEqual([
    { terminal: address("desktop"), display: dark },
    { terminal: address("phone"), display: dark },
  ]);
  await terminals.start(startParams("other"));
  expect(calls("terminal.run").at(-1)?.params.display).toEqual(dark);
  expect(calls("terminal.attach").at(-1)?.params.display).toEqual(dark);
  terminals.display("other", dark);
  const bigger: TerminalDisplay = { ...dark, cell: [19, 40] };
  terminals.display("desktop", bigger);
  expect(server.facts.slice(2)).toEqual([
    { terminal: address("desktop"), display: bigger },
    { terminal: address("phone"), display: bigger },
  ]);
  expect(server.terminal(address("desktop")).inputs).toEqual([]);
  terminals.close();
  await terminals.idle();
  first.host.close();

  const second = await openLayer(paths, first);
  await second.terminals.reattachAll();
  const resumed = calls("terminal.attach")
    .slice(3)
    .map(({ params }) => [params.terminal, params.display]);
  expect(Object.fromEntries(resumed)).toEqual({ [address("desktop")]: bigger, [address("other")]: dark, [address("phone")]: bigger });
  await second.terminals.start(startParams("cli"));
  expect(calls("terminal.run").at(-1)?.params.display).toEqual(bigger);
});

test("an incompatible or unreachable hc defers reattach instead of failing the node, and the session reattaches when it is usable", async () => {
  const paths = makePaths();
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const transport = new FakeByteTransport();
  const server = new FakeHcServer(transport, { nowMs: () => clock.now() });
  const first = await openLayer(paths, { server, dialer: new FlakyDialer(transport), clock, scheduler });
  await first.terminals.start(startParams());
  first.terminals.detachAll();
  first.terminals.close();

  // Too old: reattach is deferred, the record stays, and start reports the fixed error name.
  server.version = "0.1.0";
  const second = await openLayer(paths, { server, dialer: new FlakyDialer(transport), clock, scheduler });
  expect(await second.terminals.reattachAll()).toEqual([]);
  expect(second.terminals.startupInventory).toBeUndefined();
  expect(await new TerminalRecords(paths.terminalsFile).load()).toHaveLength(1);
  await expect(second.terminals.start(startParams("s-new"))).rejects.toMatchObject({ code: TERMINAL_HOST_INCOMPATIBLE });
  expect(second.exited).toEqual([]);

  // hc is updated; the next retry connects, the deferred session attaches and is handed to the runtime.
  server.version = "0.1.23";
  second.dialer.down = false;
  await recover(second, TERMINAL_HOST_RECONNECT_INITIAL_MS);
  expect(second.reattached.map((terminal) => terminal.session)).toEqual(["s-1"]);
  expect(second.terminals.startupInventory?.live).toEqual(new Set(["s-1"]));
  expect(second.terminals.snapshot("s-1")).toBeDefined();
  second.terminals.close();
  second.host.close();
  server.stop();
});

test("ending every terminal ends those not attached yet too; one hc cannot end keeps its record", async () => {
  const paths = makePaths();
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const transport = new FakeByteTransport();
  const server = new FakeHcServer(transport, { nowMs: () => clock.now() });
  const restart = async (down: boolean) => {
    const dialer = new FlakyDialer(transport);
    dialer.down = down;
    return openLayer(paths, { server, dialer, clock, scheduler });
  };
  const first = await restart(false);
  await first.terminals.start(startParams());
  first.terminals.detachAll();
  first.terminals.close();

  // Restarts that have not attached the record yet: one while hc is out of reach, one after it is back.
  const unreachable = await restart(true);
  await unreachable.terminals.endAll();
  expect(unreachable.terminals.recordedSessions()).toEqual(["s-1"]);
  unreachable.terminals.close();

  const back = await restart(false);
  await back.terminals.endAll();
  expect(back.terminals.recordedSessions()).toEqual([]);
  expect(server.terminals.size).toBe(0);
  expect(back.exited).toEqual([]);
  await back.close();
});

test("ending every terminal resolves once the attached ones' exits were handled", async () => {
  const reported = Promise.withResolvers<void>();
  const handled = Promise.withResolvers<void>();
  const t = await openLayer(makePaths(), {
    handleExit: () => {
      reported.resolve();
      return handled.promise;
    },
  });
  try {
    await t.terminals.start(startParams());
    let ended = false;
    const ending = t.terminals.endAll().then(() => {
      ended = true;
    });
    await reported.promise;
    // A round trip to hc after the end: its answer is in.
    await t.host.list({ all: true });
    await flushMicrotasks(30);
    expect(ended).toBe(false);
    handled.resolve();
    await ending;
    expect(t.exited.map((exit) => exit.session)).toEqual(["s-1"]);
  } finally {
    handled.resolve();
    await t.close();
  }
});

test("an unreachable hc reports terminal_host_unavailable when a session is started", async () => {
  const paths = makePaths();
  const transport = new FakeByteTransport();
  const scheduler = new FakeScheduler(new FakeClock());
  const host = new HerdrCoreTerminalHost({ socketPath: "/fake/herdr-core/default.sock", dialer: transport, scheduler });
  paths.cleanup.defer(() => host.close());
  const terminals = await SessionTerminals.open({ records: new TerminalRecords(paths.terminalsFile), host, scheduler });
  try {
    await expect(terminals.start(startParams())).rejects.toMatchObject({ code: TERMINAL_HOST_UNAVAILABLE });
    expect(await terminals.reattachAll()).toEqual([]);
  } finally {
    terminals.close();
    host.close();
    await terminals.idle();
  }
});

test("a malformed hc terminal.list response is not an empty startup inventory", async () => {
  const t = await openLayer(makePaths());
  try {
    await t.terminals.start(startParams());
    t.terminals.detachAll();
    t.server.terminalListResult = { terminals: [{ address: t.address("s-1") }] };
    expect(await t.terminals.reattachAll()).toEqual([]);
    expect(t.terminals.startupInventory).toBeUndefined();
    expect(t.terminals.recordedSessions()).toEqual(["s-1"]);

    t.server.terminalListResult = undefined;
    await t.terminals.retryStartupInventory();
    expect(t.terminals.startupInventory?.live).toEqual(new Set(["s-1"]));
    expect(t.reattached).toMatchObject([{ session: "s-1", alive: true }]);
  } finally {
    await t.close();
  }
});

test("a keep recovery shell is not reattached as the agent after a node restart", async () => {
  const paths = makePaths();
  const t = await openLayer(paths);
  try {
    await t.terminals.start(startParams());
    const address = t.address("s-1");
    t.terminals.detachAll();
    t.terminals.close();
    t.server.replaceWithRecoveryShell(address);

    const next = await openLayer(paths, { server: t.server, dialer: t.dialer, clock: t.clock, scheduler: t.scheduler });
    const reattached = await next.terminals.reattachAll();
    expect(reattached).toHaveLength(1);
    expect(reattached[0]).toMatchObject({ session: "s-1", alive: false });
    expect(await new TerminalRecords(paths.terminalsFile).load()).toEqual([]);
    // The recovery shell stays in hc; Cove only stops treating it as the session.
    await next.terminals.startupInventory!.endArchived(async () => ["s-1"]);
    expect(t.server.terminal(address).state).toBe("live");
    expect(t.server.calls.some((c) => c.method === "terminal.rm")).toBe(false);
    next.terminals.close();
    next.host.close();
  } finally {
    t.host.close();
    t.server.stop();
  }
});

test("a keep recovery shell that replaces a live session also closes it", async () => {
  const t = await openLayer(makePaths());
  try {
    await t.terminals.start(startParams());
    t.server.replaceWithRecoveryShell(t.address("s-1"));
    await flushMicrotasks(20);
    await t.terminals.idle();
    expect(t.exited.map((entry) => entry.session)).toEqual(["s-1"]);
    expect(t.terminals.snapshot("s-1")).toBeUndefined();
    expect(t.server.terminals.size).toBe(1);
    expect(t.server.calls.some((c) => c.method === "terminal.rm")).toBe(false);
  } finally {
    await t.close();
  }
});

test("the last output before exit is delivered even when the exit event arrives first", async () => {
  const t = await openLayer(makePaths());
  try {
    await t.terminals.start(startParams());
    t.server.exitInParts(t.address("s-1"), 7, utf8Encode("last-bytes\r\n"));
    await flushMicrotasks(20);
    await t.terminals.idle();
    expect(t.outputs.join("")).toContain("last-bytes");
    expect(t.exited).toEqual([{ session: "s-1", run: "s-1.1", exitCode: 7 }]);
    expect(t.server.terminals.size).toBe(0);
  } finally {
    await t.close();
  }
});
