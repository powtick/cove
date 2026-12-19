import { CliSocketClient } from "../../src/cli/client.js";
// A real node and hub: closing lost terminals goes through Bridge, the outbox, and the hosted archive.

import { expect, spyOn, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { METHODS, utf8Encode } from "@agent-bridge/protocol";

import { archiveSession } from "../../src/hub/db/repos/session-writes.js";
import type { NodeRuntime } from "../../src/node/runtime.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { TERMINAL_SESSION_LABEL } from "../../src/node/terminal-hosts/host.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import { readResult } from "../contract/case.js";
import { ids } from "../contract/fixtures.js";
import type { Subscriber } from "../contract/topics.js";
import { probeAgent, RealHubNodeFixture } from "./real-hub-fixture.js";
import type { FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const sessions = [ids.session, ids.secondSession];

async function launchAndAsk(node: NodeRuntime, session: string) {
  const launch = await node.launcher.launch(session, { abp_session: session, mode: "new" }, { program: probeAgent, args: [], env: {} }, {});
  if (!launch.ok || launch.run === undefined || launch.terminal === undefined) throw new Error("fixture terminal did not start");
  await node.bridge.openSession({ id: session, source: "terminal", agent: probeAgent, run: launch.run, terminal: launch.terminal });
  const asked = await node.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event: "PermissionRequest", session_id: session, id: "permission", tool: "fixture", subagent: true })));
  expect(asked.status).toBe(200);
}

async function publishSummaries(f: RealHubNodeFixture, node: NodeRuntime): Promise<void> {
  await node.bridge.idle();
  await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
  await node.bridge.idle();
  await f.wire.settled();
  await f.hub.idle();
}

async function list(client: Subscriber, archived = false) {
  return readResult(await client.call(opMethod("session/list"), { device: ids.personalDevice, archived }), OPS["session/list"].result).items;
}

async function reboot(f: RealHubNodeFixture, client: Subscriber, surviving: readonly string[], keepRecord: boolean): Promise<string[]> {
  // These two terminal sessions run directly in the node's home directory.
  await f.db.query("update sessions set worktree_id = null where id in ($1, $2)", sessions);
  const first = await f.startNode();
  await f.waitForLinks(first);
  for (const id of sessions) await launchAndAsk(first, id);
  await publishSummaries(f, first);
  const active = await list(client);
  for (const id of sessions) expect(active.find((item) => item.summary.id === id)?.summary).toMatchObject({ state: { presence: "live" }, pending_interactions: 1 });

  await first.stop();
  first.terminals.close();
  await f.wire.settled();
  const records = new TerminalRecords(f.paths.terminalsFile);
  await records.load();
  const lost = sessions.filter((id) => !surviving.includes(id));
  for (const id of lost) {
    f.exitTerminal(id);
    if (!keepRecord) expect(await records.remove(id)).toBe(true);
  }
  expect((await list(client)).map((item) => item.summary.id).sort()).toEqual([...sessions].sort());
  return lost;
}

function closeTrace(lost: readonly string[]) {
  const closed = Promise.withResolvers<void>();
  const pending = new Set(lost);
  const calls: string[] = [];
  return {
    closed: closed.promise,
    calls,
    listen(node: NodeRuntime) {
      node.bridge.onInput((input) => {
        if (input.type !== "close_session") return;
        calls.push(input.session);
        if (pending.delete(input.session) && pending.size === 0) closed.resolve();
      });
    },
  };
}

async function expectArchived(client: Subscriber, lost: readonly string[], surviving: readonly string[]): Promise<void> {
  const remaining = await list(client);
  expect(remaining.map((item) => item.summary.id)).toEqual([...surviving]);
  for (const item of remaining) expect(item.summary.state.presence).toBe("live");
  const archived = await list(client, true);
  for (const id of lost) {
    const summary = archived.find((item) => item.summary.id === id)?.summary;
    expect(summary).toMatchObject({ state: { presence: "exited", activity: "idle" }, pending_interactions: 0 });
    expect(summary?.archived_at).toBeDefined();
    const snapshot = readResult(await client.call("session/subscribe", { session: id }), METHODS["session/subscribe"].result);
    expect(snapshot).toMatchObject({ mode: "snapshot", snapshot: { interactions: [{ id: "permission", state: "cancelled" }] } });
  }
}

async function withHub(run: (f: RealHubNodeFixture, client: Subscriber) => Promise<void>): Promise<void> {
  const f = await RealHubNodeFixture.create();
  try {
    await f.startHub();
    const client = await f.openOwner();
    try {
      await run(f, client);
    } finally {
      await client.peer.close();
    }
  } finally {
    await f.close();
  }
}

test("startup ends a labelled terminal left behind by an orphan close and the one with a local record", async () =>
  withHub(async (f, client) => {
    await reboot(f, client, sessions, true);
    const records = new TerminalRecords(f.paths.terminalsFile);
    await records.load();
    expect(await records.remove(ids.session)).toBe(true);
    const missing = await f.startNode();
    await f.waitForLinks(missing);
    await publishSummaries(f, missing);
    expect(missing.bridge.engine.session(ids.session)).toBeUndefined();
    readResult(await client.call("session/close", { session: ids.session, mode: "terminate", idempotency_key: "orphan-close" }), METHODS["session/close"].result);
    expect((await list(client, true)).map((row) => row.summary.id)).toContain(ids.session);
    await missing.stop({ detachTerminals: true });
    await f.wire.settled();
    // The hub row can be archived even when updating the ABP summary failed.
    await archiveSession(f.db, ids.secondSession, new Date(f.clock.now()));
    let host!: FakeTerminalHost;
    const next = await f.startNode({
      wrapTerminalHost(h) {
        host = h;
        return h;
      },
    });
    await f.waitForLinks(next);
    await publishSummaries(f, next);
    await next.terminals.idle();
    expect(await host.list({ all: true })).toEqual([]);
    expect(await list(client)).toEqual([]);
  }));

test("startup checks labels without a local checkpoint and leaves active and unowned terminals alone", async () =>
  withHub(async (f) => {
    await archiveSession(f.db, ids.session, new Date(f.clock.now()));
    let host!: FakeTerminalHost;
    await archiveSession(f.db, ids.otherSession, new Date(f.clock.now()));
    const keep = [ids.secondSession, ids.otherSession, ids.archivedSession, "unowned"];
    let reported: string[] | undefined;
    const node = await f.startNode({
      wrapTerminalHost(h) {
        host = h;
        return h;
      },
      configure: async (runtime) => {
        for (const session of [ids.session, ...keep]) {
          await host.start({ command: [probeAgent], env: {}, labels: { [TERMINAL_SESSION_LABEL]: session }, cols: 80, rows: 24 });
        }
        const query = runtime.control.archivedSessions.bind(runtime.control);
        spyOn(runtime.control, "archivedSessions").mockImplementation(async (page) => {
          const archived = await query(page);
          reported = archived;
          host.daemon.replaceWithRecoveryShell(host.daemon.addressOf(ids.archivedSession));
          return archived;
        });
      },
    });
    await f.waitForLinks(node);
    await publishSummaries(f, node);
    expect(reported?.sort()).toEqual([ids.session, ids.archivedSession]);
    expect((await host.list()).map((t) => t.labels[TERMINAL_SESSION_LABEL])).toEqual(keep);
  }));

const scenarios = [
  { name: "only one terminal survives", surviving: [ids.secondSession] },
  { name: "no terminal survives", surviving: [] },
].flatMap((scenario) => [true, false].map((keepRecord) => ({ ...scenario, keepRecord })));

test.each(scenarios)("node startup reconciles hosted sessions when $name (keepRecord=$keepRecord)", ({ surviving, keepRecord }) =>
  withHub(async (f, client) => {
    const lost = await reboot(f, client, surviving, keepRecord);
    const trace = closeTrace(lost);
    const restarted = await f.startNode({
      configure: async (next) => trace.listen(next),
    });
    await f.waitForLinks(restarted);
    await trace.closed;
    await publishSummaries(f, restarted);
    expect(restarted.reattachedTerminals.filter((entry) => entry.alive).map((entry) => entry.session)).toEqual([...surviving]);
    expect(
      restarted.reattachedTerminals
        .filter((entry) => !entry.alive)
        .map((entry) => entry.session)
        .sort(),
    ).toEqual(keepRecord ? [...lost].sort() : []);
    await expectArchived(client, lost, surviving);
    expect(trace.calls.sort()).toEqual([...lost].sort());
  }),
);

test("startup retries each tick without reconnecting and logs only changes to each failure", () =>
  withHub(async (f, client) => {
    const lost = await reboot(f, client, [], false);
    const trace = closeTrace(lost);
    const readStarted = Promise.withResolvers<void>();
    const heldRead = Promise.withResolvers<never>();
    const readFailed = Promise.withResolvers<void>();
    const closeFailed = Promise.withResolvers<void>();
    const secondClosed = Promise.withResolvers<void>();
    const events: unknown[] = [];
    const log = createLogger({
      now: () => f.clock.now(),
      write: (line) => {
        const fields: { event: string } = JSON.parse(line);
        if (fields.event.startsWith("session_startup_") || ["terminal_reattach_deferred", "terminal_repair_failed", "terminal_inventory_recovered"].includes(fields.event)) {
          events.push(fields);
        }
        if (fields.event === "session_startup_reconcile_failed") readFailed.resolve();
        if (fields.event === "session_startup_close_failed") closeFailed.resolve();
      },
    });
    let inventories = 0;
    let reads = 0;
    let finalizations = 0;
    try {
      const restarted = await f.startNode({
        log,
        wrapTerminalHost: (host) => {
          const listTerminals = host.list.bind(host);
          spyOn(host, "list").mockImplementation(async (filter) => {
            if (++inventories <= 2) throw Object.assign(new Error("fixture terminal listing timed out"), { code: "ETIMEDOUT" });
            return listTerminals(filter);
          });
          return host;
        },
        configure: async (next) => {
          trace.listen(next);
          next.bridge.onInput((input) => {
            if (input.type === "close_session" && input.session === ids.secondSession) secondClosed.resolve();
          });
          const listSummaries = next.store.listSummaries.bind(next.store);
          spyOn(next.store, "listSummaries").mockImplementation((query) => {
            if (++reads === 1) {
              readStarted.resolve();
              return heldRead.promise;
            }
            if (reads === 2) return Promise.reject(Object.assign(new Error("fixture still unavailable"), { code: "ETIMEDOUT" }));
            if (reads === 3) return Promise.reject(Object.assign(new Error("fixture disconnected"), { code: "ECONNRESET" }));
            return listSummaries(query);
          });
          const cleanup = next.launcher.onSessionEnded.bind(next.launcher);
          spyOn(next.launcher, "onSessionEnded").mockImplementation(async (session, run) => {
            if (session === ids.session && ++finalizations <= 2) throw new Error("fixture cleanup failed after opening the session");
            await cleanup(session, run);
          });
        },
      });
      await f.waitForLinks(restarted);
      expect(restarted.terminals.startupInventory).toBeUndefined();
      expect(inventories).toBe(1);
      const hellos = f.wire.up.filter((frame) => frame.type === "hello").length;
      const tick = () => f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);

      await tick();
      await restarted.terminals.idle();
      expect(inventories).toBe(2);
      expect(reads).toBe(0);
      await tick();
      await readStarted.promise;
      expect(restarted.terminals.startupInventory?.live).toEqual(new Set());
      expect(inventories).toBe(3);
      await f.scheduler.advanceBy(3 * NODE_TICK_INTERVAL_MS);
      expect(reads).toBe(1);
      heldRead.reject(Object.assign(new Error("fixture summary read timed out"), { code: "ETIMEDOUT" }));
      await readFailed.promise;
      await f.wire.settled();

      await tick();
      expect(reads).toBe(2);
      await tick();
      expect(reads).toBe(3);
      await tick();
      await closeFailed.promise;
      await secondClosed.promise;
      expect(restarted.bridge.engine.session(ids.session)).toBeDefined();
      expect(trace.calls).toEqual([ids.secondSession]);
      await f.wire.settled();

      await tick();
      expect(finalizations).toBe(2);
      expect(trace.calls).toEqual([ids.secondSession]);
      await tick();
      await trace.closed;
      await publishSummaries(f, restarted);
      expect(finalizations).toBe(3);
      expect(events).toMatchObject([
        { event: "terminal_reattach_deferred", level: "warn", code: "ETIMEDOUT" },
        { event: "terminal_inventory_recovered", level: "info" },
        { event: "session_startup_reconcile_failed", level: "warn", code: "ETIMEDOUT" },
        { event: "session_startup_reconcile_failed", level: "warn", code: "ECONNRESET" },
        { event: "session_startup_close_failed", level: "warn", code: "session_startup_close_failed", session: ids.session },
        { event: "session_startup_reconcile_recovered", level: "info" },
        { event: "session_startup_close_recovered", level: "info", session: ids.session },
      ]);
      expect(trace.calls.sort()).toEqual([...lost].sort());
      expect(f.wire.up.filter((frame) => frame.type === "hello")).toHaveLength(hellos);
      await expectArchived(client, lost, []);
    } finally {
      // Do not keep stop() waiting if an assertion fails while the first read is held.
      if (reads > 0) heldRead.reject(new Error("fixture release"));
    }
  }));

test("node start publishes the freshly reconciled integration states through device/get", async () =>
  withHub(async (f, client) => {
    await mkdir(join(f.homeDir, ".claude"));
    const node = await f.startNode();
    await f.waitForLinks(node);
    await f.wire.settled();
    const result = readResult(await client.call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result);
    expect(result.device.node).not.toHaveProperty("login_keychain");
    expect(result.device.node?.agent_files).toEqual(
      expect.arrayContaining([
        { agent: "claude-code", kind: "hooks", state: "repaired" },
        { agent: "claude-code", kind: "skill", state: "repaired" },
        { agent: "agy", kind: "hooks", state: "skipped" },
      ]),
    );
  }));

test.each(["unverified", "readable"])("a late first terminal inventory rechecks only a failed login check (initially %s)", (initial) =>
  withHub(async (f, owner) => {
    const checks: boolean[] = [];
    const node = await f.startNode({
      wrapTerminalHost(host) {
        spyOn(host, "list").mockRejectedValueOnce(new Error("terminal host not listening yet"));
        return Object.assign(host, {
          async diagnose(fix: boolean) {
            checks.push(fix);
            const state = checks.length === 1 ? initial : "readable";
            return { name: "hc_gui_session", ok: state === "readable", login_keychain: { state } };
          },
        });
      },
    });
    async function keychainState() {
      await f.wire.settled();
      const { device } = readResult(await owner.call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result);
      return device.node?.login_keychain?.state;
    }
    await f.waitForLinks(node);
    expect(node.terminals.startupInventory).toBeUndefined();
    expect(await keychainState()).toBe(initial);
    expect(checks).toEqual([false]);
    await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
    await node.terminals.idle();
    expect(node.terminals.startupInventory).toBeDefined();
    expect(await keychainState()).toBe("readable");
    node.control.stop();
    await f.wire.settled();
    node.control.start();
    await f.waitForLinks(node);
    expect(await keychainState()).toBe("readable");
    expect(checks).toEqual(initial === "unverified" ? [false, false] : [false]);
  }),
);

test("the live device reports login keychain access once and refreshes it when the owner runs doctor", async () =>
  withHub(async (f, owner) => {
    const checks: boolean[] = [];
    const problem = { state: "unreadable", action: "Unlock the login keychain." };
    const node = await f.startNode({
      wrapTerminalHost(host) {
        return Object.assign(host, {
          async diagnose(fix: boolean) {
            checks.push(fix);
            return { name: "hc_gui_session", ok: fix, reason: fix ? "repaired" : problem.action, login_keychain: fix ? { state: "readable" } : problem };
          },
        });
      },
    });
    await f.waitForLinks(node);
    await f.wire.settled();
    async function deviceNode() {
      return readResult(await owner.call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result).device.node;
    }
    expect(await deviceNode()).toMatchObject({ online: true, login_keychain: problem });
    const page = readResult(await owner.call(opMethod("device/list"), {}), OPS["device/list"].result);
    expect(page.items.find((item) => item.id === ids.personalDevice)?.node).toMatchObject({ login_keychain: problem });
    expect(checks).toEqual([false]);
    const cli = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const reply = await cli.call({ op: "doctor/run", params: { fix: true } });
    if (!reply.ok) throw Error(reply.error.name);
    expect(OPS["doctor/run"].result.parse(reply.result).checks).toContainEqual({ scope: "node", name: "hc_gui_session", ok: true, reason: "repaired" });
    expect(await deviceNode()).toMatchObject({ login_keychain: { state: "readable" } });
    node.control.stop();
    await f.wire.settled();
    expect(await deviceNode()).not.toHaveProperty("login_keychain");
    node.control.start();
    await f.waitForLinks(node);
    await f.wire.settled();
    expect(await deviceNode()).toMatchObject({ online: true, login_keychain: { state: "readable" } });
    expect(checks).toEqual([false, true]);
  }));

test("doctor defaults to the agent's device and honors an explicit device", async () =>
  withHub(async (f) => {
    await f.db.query("update sessions set worktree_id = null where id = $1", [ids.otherSession]);
    const node = await f.startNode({ identity: { device: ids.otherDevice, host: ids.otherHost } });
    await f.waitForLinks(node);
    await launchAndAsk(node, ids.otherSession);
    const cli = new CliSocketClient({ socketPath: node.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    async function doctor(params: { device?: string }) {
      const reply = await cli.call({ op: "doctor/run", sessionId: ids.otherSession, params });
      if (!reply.ok) throw Error(reply.error.name);
      return OPS["doctor/run"].result.parse(reply.result).checks;
    }
    expect(await doctor({})).toContainEqual({ scope: ids.otherDevice, name: "connection", ok: true });
    expect(await doctor({ device: ids.personalDevice })).toContainEqual({ scope: ids.personalDevice, name: "connection", ok: false, reason: "host_unreachable" });
  }));

test("CLI doctor inspects then repairs the calling device through the hub", async () =>
  withHub(async (f, owner) => {
    const dir = join(f.homeDir, ".claude");
    await mkdir(dir);
    const node = await f.startNode();
    await f.waitForLinks(node);
    const path = join(dir, "settings.json");
    const raw = '{"model":"custom"}';
    await writeFile(path, raw);
    const cli = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    async function doctor(params: { device?: string; fix?: boolean }) {
      const reply = await cli.call({ op: "doctor/run", params });
      if (!reply.ok) throw Error(reply.error.name);
      return OPS["doctor/run"].result.parse(reply.result).checks;
    }
    const skill = join(dir, "skills", "cove", "SKILL.md");
    const original = await readFile(skill, "utf8");
    await writeFile(skill, original + "local edit");
    const inspected = await doctor({});
    expect(inspected).toContainEqual({ scope: "node", name: "skill/claude-code", ok: false, reason: "needs_repair" });
    expect(inspected).toContainEqual({ scope: "node", name: "hooks/claude-code", ok: false, reason: "needs_repair" });
    expect(await readFile(path, "utf8")).toBe(raw);
    expect(await doctor({ device: ids.personalDevice, fix: true })).toContainEqual({ scope: "node", name: "hooks/claude-code", ok: true, reason: "repaired" });
    const repaired = await readFile(path, "utf8");
    expect(repaired).toContain('"model":"custom"');
    expect(JSON.parse(repaired).hooks.Stop[0].hooks[0].command).toContain(f.selfBin);
    expect(await readFile(skill, "utf8")).toBe(original);
    const denied = await cli.call({ op: "device/rename", params: { device: ids.personalDevice, name: "blocked", version: 1 } });
    expect(denied).toMatchObject({ ok: false, error: { name: "forbidden" } });
    const device = readResult(await owner.call(opMethod("device/get"), { device: ids.personalDevice }), OPS["device/get"].result).device;
    expect(device.node?.agent_files).toContainEqual({ agent: "claude-code", kind: "hooks", state: "repaired" });
  }));
