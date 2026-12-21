// The node's `op_call` dispatcher (docs/architecture/api.md §6) against the local launcher and terminal layer.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { AgentProber } from "../../src/node/agents/prober.js";
import { AgentSetupManager } from "../../src/node/agents/setup.js";
import { FsOps, type FsOpsOptions } from "../../src/node/fs/ops.js";
import { PathPolicy, type PathPolicyOptions } from "../../src/node/fs/policy.js";
import { AttachmentStager } from "../../src/node/launcher/attachments.js";
import { NodeLauncher } from "../../src/node/launcher/launcher.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { createOpDispatcher } from "../../src/node/runtime-ops.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { SessionTerminals } from "../../src/node/terminal/sessions.js";
import { WorktreeOps } from "../../src/node/worktrees/ops.js";
import { RepoRegistry } from "../../src/node/worktrees/repos.js";
import { WorktreeScanner } from "../../src/node/worktrees/scanner.js";
import type { NodeHttpClient } from "../../src/platform/http.js";
import type { CommandRunner } from "../../src/platform/process.js";
import { FS_DRIVE_PROBE_TIMEOUT_MS, FS_MAX_IN_FLIGHT, FS_QUEUE_WAIT_MS, FS_SLOW_MS, FS_WATCH_COALESCE_MS } from "../../src/shared/constants.js";
import { createLogger } from "../../src/shared/log.js";
import { FakeClock, FakeScheduler } from "./helpers.js";
import { FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-runtime-ops-"));
  dirs.push(dir);
  return dir;
}

/** The real classes the dispatcher takes, on temp paths, with no terminal or agent behind them. */
async function dispatcher(options: Pick<PathPolicyOptions, "onBeforeOpen"> & Pick<NodeHttpClient, "upload"> & Partial<Pick<FsOpsOptions, "watchFactory" | "onFsChanged">> = {}) {
  const dir = makeTempDir();
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const paths = createNodePaths(join(dir, "node"));
  const runner: CommandRunner = {
    async exec() {
      return { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
    },
  };
  const terminalHost = new FakeTerminalHost(new FakeTerminalDaemon());
  const terminals = await SessionTerminals.open({
    records: new TerminalRecords(paths.terminalsFile),
    host: terminalHost,
    scheduler,
  });
  const repos = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => "ws-1" });
  const http: NodeHttpClient = {
    ...(options.upload && { upload: options.upload }),
    async download() {
      return { ok: false, status: 404 };
    },
  };
  const attachments = new AttachmentStager({ paths, http, getSource: () => undefined });
  const launcher = new NodeLauncher({
    paths,
    terminals,
    repos,
    attachments,
    fetchLaunchParams: async () => ({ env: {} }),
    isHubConnected: () => false,
    defaultCwd: dir,
  });
  const policy = new PathPolicy({ homeDir: dir, nodeDir: paths.root, ...(options.onBeforeOpen && { onBeforeOpen: options.onBeforeOpen }) });
  const scanner = new WorktreeScanner({ deviceId: "dev-1", repos, runner, worktreesDir: join(dir, "worktrees"), liveSessionsForPath: () => 0 });
  const worktreeOps = new WorktreeOps({
    repos,
    scanner,
    runner,
    ledger: new RequestLedger({ path: paths.requestsFile, clock }),
    liveSessionsForPath: (path, projectIds) => launcher.liveSessionsAt(path, projectIds),
  });
  const log: string[] = [];
  const fsOps = new FsOps({
    policy,
    runner,
    clock,
    scheduler,
    http,
    getBlobSource: () => ({ baseAddr: "example.test", bearerToken: "private" }),
    log: createLogger({ now: () => clock.now(), write: (line) => log.push(line) }),
    generateId: () => "w-1",
    resolveSessionCwd: () => undefined,
    ...(options.watchFactory && { watchFactory: options.watchFactory }),
    onFsChanged: options.onFsChanged ?? (() => undefined),
  });
  const agents = new AgentProber({ runner, clock, scheduler, onChanged: () => undefined });
  const setup = new AgentSetupManager({ terminals, prober: agents, getBridge: () => undefined, generateId: () => "s-setup", homeDir: dir, onLoginHint: () => undefined });
  return {
    terminalHost,
    paths,
    fsOps,
    log,
    dispatch: createOpDispatcher({ terminalHost, reconcileFiles: async () => [], worktreeOps, pathPolicy: policy, scheduler, fsOps, setup, runner, launcher, agents, refs: {} }),
    policy,
    scheduler,
    terminals,
    launcher,
  };
}

test("fs/browse schedules and cancels the Windows drive deadline on the node scheduler", async () => {
  const { dispatch, terminals, policy, scheduler } = await dispatcher();
  try {
    const browse = policy.browseRules.bind(policy);
    spyOn(policy, "browseRules").mockImplementation(async (...args) => ({
      ...(await browse(...args)),
      platform: "windows",
      openChild: async () => ({ ok: false, error: "not_found", message: "no drive" }),
    }));
    const pending = scheduler.pendingCount();
    const deadlines = spyOn(scheduler, "scheduleOnce");
    expect(await dispatch("fs/browse", { device: "dev-1" })).toMatchObject({ ok: true, result: { drives: [] } });
    expect(deadlines.mock.calls.filter(([, delay]) => delay === FS_DRIVE_PROBE_TIMEOUT_MS)).toHaveLength(1);
    expect(scheduler.pendingCount()).toBe(pending);
  } finally {
    terminals.close();
  }
});

test("doctor includes a host check when available and passes only an explicit fix through", async () => {
  const { dispatch, terminals, terminalHost } = await dispatcher();
  try {
    expect(await dispatch("doctor/run", {})).toEqual({ ok: true, result: { checks: [] } });
    Object.assign(terminalHost, { diagnose: async (fix: boolean) => ({ name: "hc_gui_session", ok: fix }) });
    for (const fix of [false, true]) {
      expect(await dispatch("doctor/run", fix ? { fix } : {})).toEqual({ ok: true, result: { checks: [{ scope: "node", name: "hc_gui_session", ok: fix }] } });
    }
  } finally {
    terminals.close();
  }
});

test("doctor reports missing registration alongside the login check and never tries to restart an unregistered host", async () => {
  const { dispatch, terminals, terminalHost } = await dispatcher();
  try {
    Object.assign(terminalHost, {
      registrationError: async () => ({ name: "hc_service_not_registered", action: "Run cove node service install." }),
      diagnose: async (fix: boolean) => {
        expect(fix).toBe(false);
        return { name: "hc_gui_session", ok: true };
      },
    });
    for (const fix of [false, true]) {
      expect(await dispatch("doctor/run", { fix })).toEqual({
        ok: true,
        result: {
          checks: [
            { scope: "node", name: "hc_service_not_registered", ok: false, reason: "Run cove node service install." },
            { scope: "node", name: "hc_gui_session", ok: true },
          ],
        },
      });
    }
  } finally {
    terminals.close();
  }
});

test("repo/remove counts only sessions of the selected project at a shared path", async () => {
  const { dispatch, terminals, launcher } = await dispatcher();
  try {
    const path = await realpath(makeTempDir());
    const alias = join(makeTempDir(), "project");
    await symlink(path, alias);
    const workspace = "ws-1";
    expect(await dispatch("repo/add", { device: "dev-1", path: alias })).toMatchObject({ ok: true, result: { workspace: { id: workspace, path } } });
    launcher.trackSessionCwd("own", path, workspace);
    launcher.trackSessionCwd("other", path, "other-project");
    expect(launcher.liveSessionsAt(path)).toBe(2);
    expect(await dispatch("repo/remove", { workspace })).toMatchObject({ ok: false, error: { name: "repo_has_sessions", sessions: 1 } });
    await launcher.onSessionEnded("own");
    expect(await dispatch("repo/remove", { workspace })).toEqual({ ok: true, result: {} });
    expect(launcher.cwdOf("other")).toBe(path);
  } finally {
    terminals.close();
  }
});

describe("node op_call: session/screen", () => {
  test("a session without a terminal is no_terminal", async () => {
    const { dispatch, terminals } = await dispatcher();
    try {
      const out = await dispatch("session/screen", { session: "missing-session" });
      expect(out).toEqual({ ok: false, error: { name: "no_terminal", retryable: false } });
    } finally {
      terminals.close();
    }
  });

  test("parameters without a session are invalid_params", async () => {
    const { dispatch, terminals } = await dispatcher();
    try {
      const out = await dispatch("session/screen", {});
      expect(out).toEqual({ ok: false, error: { name: "invalid_params", retryable: false } });
    } finally {
      terminals.close();
    }
  });
});

test("two blocked reads leave terminal records writable, expire only queued calls and report each slow operation once", async () => {
  const path = join(makeTempDir(), "report.txt");
  writeFileSync(path, "private file contents");
  const entered = Promise.withResolvers<void>();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let opens = 0;
  const { dispatch, paths, scheduler, terminals, log } = await dispatcher({
    onBeforeOpen() {
      opens++;
      if (opens === 1) return first.promise;
      if (opens === 2) {
        entered.resolve();
        return second.promise;
      }
    },
  });
  const read = () => dispatch("fs/read", { session: "s1", path }, "request-1");
  const reads = [read(), read()];
  try {
    await entered.promise;
    const queued = read();
    const browse = dispatch("fs/browse", { device: "dev-1" });
    const search = dispatch("fs/search", { session: "s1", query: "private query" });
    // A fake host goes through the actual atomic terminals.json write while both reads are blocked.
    const launched = await terminals.start({ session: "s2", agent: "shell", run: "run-2", program: "fixture", args: [], env: {}, cols: 80, rows: 24 });
    expect(launched.alive).toBe(true);
    expect(await new TerminalRecords(paths.terminalsFile).load()).toMatchObject([{ session: "s2", run: "run-2" }]);
    await scheduler.advanceBy(FS_SLOW_MS - 1);
    expect(log).toHaveLength(0);
    await scheduler.advanceBy(1);
    expect(log).toHaveLength(FS_MAX_IN_FLIGHT);
    for (const line of log) {
      expect(JSON.parse(line)).toMatchObject({ level: "warn", event: "file_operation_slow", op: "fs/read", path, session: "s1", request_id: "request-1", elapsed_ms: FS_SLOW_MS });
    }
    await scheduler.advanceBy(FS_QUEUE_WAIT_MS - FS_SLOW_MS - 1);
    expect(await Promise.race([queued, Promise.resolve("waiting")])).toBe("waiting");
    expect(opens).toBe(2);
    await scheduler.advanceBy(1);
    for (const result of await Promise.all([queued, browse, search])) {
      expect(result).toEqual({ ok: false, error: { name: "rate_limited", retryable: true } });
    }
    await scheduler.advanceBy(FS_QUEUE_WAIT_MS);
    expect(log).toHaveLength(2);
    expect(opens).toBe(2);

    const next = read();
    first.resolve();
    expect(await next).toMatchObject({ ok: true });
    expect(opens).toBe(3);
    expect(log).toHaveLength(3);
    expect(JSON.parse(log[2]!)).toMatchObject({ level: "info", event: "file_operation_finished", op: "fs/read", path, elapsed_ms: 2 * FS_QUEUE_WAIT_MS });
    second.resolve();
    expect(await Promise.all(reads)).toMatchObject([{ ok: true }, { ok: true }]);
    expect(log).toHaveLength(4);
    expect(log.join("")).not.toContain("private");
    expect(scheduler.pendingCount()).toBe(0);
  } finally {
    first.resolve();
    second.resolve();
    await Promise.allSettled(reads);
    terminals.close();
  }
});

test("returning a download id does not release the descriptor's slot during a detached upload", async () => {
  const path = join(makeTempDir(), "blob");
  writeFileSync(path, "bytes");
  const transfer = Promise.withResolvers<void>();
  const uploaded: string[] = [];
  const { dispatch, scheduler, terminals, fsOps } = await dispatcher({
    async upload(request) {
      await transfer.promise;
      for await (const chunk of request.body) uploaded.push(Buffer.from(chunk).toString());
      return { ok: true, status: 200 };
    },
  });
  try {
    const file = { session: "s1", path };
    for (let i = 0; i < FS_MAX_IN_FLIGHT; i++) {
      expect(await dispatch("fs/download", { ...file, download: `d${i}` })).toMatchObject({ ok: true, result: { size: 5 } });
    }
    const pending = dispatch("fs/read", file);
    await scheduler.advanceBy(FS_QUEUE_WAIT_MS);
    expect(await pending).toMatchObject({ ok: false, error: { name: "rate_limited", retryable: true } });
    transfer.resolve();
    await fsOps.idle();
    expect(uploaded).toEqual(["bytes", "bytes"]);
    expect(await dispatch("fs/read", file)).toMatchObject({ ok: true });
  } finally {
    transfer.resolve();
    await fsOps.idle();
    terminals.close();
  }
});

test("watch callbacks keep a timed-out batch, never overlap and allow immediate unwatch", async () => {
  let event!: (name?: string) => void;
  let closed = false;
  const sent: string[][] = [];
  const blocked = Promise.withResolvers<void>();
  const { dispatch, fsOps, policy, scheduler, terminals } = await dispatcher({
    watchFactory: {
      watch(_path, callback) {
        event = callback;
        return {
          close() {
            closed = true;
          },
        };
      },
    },
    onFsChanged: (_id, paths) => sent.push(paths.map((path) => basename(path))),
  });
  try {
    const path = policy.homeDir;
    expect(await dispatch("fs/watch", { session: "s1", path })).toMatchObject({ ok: true });
    const check = spyOn(policy, "isDenied").mockImplementation(async () => {
      await blocked.promise;
      return false;
    });
    const occupied = Promise.withResolvers<void>();
    const slots = Array.from({ length: FS_MAX_IN_FLIGHT }, () => fsOps.work.run({ op: "fs/read", path }, () => occupied.promise, undefined));
    event("a");
    await scheduler.advanceBy(FS_WATCH_COALESCE_MS + FS_QUEUE_WAIT_MS);
    expect(check).not.toHaveBeenCalled();
    occupied.resolve();
    await Promise.all(slots);
    await scheduler.advanceBy(FS_WATCH_COALESCE_MS);
    expect(check).toHaveBeenCalledTimes(1);
    event("b");
    await scheduler.advanceBy(FS_WATCH_COALESCE_MS);
    expect(check).toHaveBeenCalledTimes(1);
    blocked.resolve();
    await scheduler.advanceBy(0);
    await scheduler.advanceBy(FS_WATCH_COALESCE_MS);
    expect(sent).toEqual([["a"], ["b"]]);
    event("c");
    expect(await dispatch("fs/unwatch", { watch: "w-1" })).toMatchObject({ ok: true });
    expect(closed).toBe(true);
    expect(scheduler.pendingCount()).toBe(0);
  } finally {
    blocked.resolve();
    fsOps.stop();
    terminals.close();
  }
});

test("expired Windows drive probes retain only the slots that actually started", async () => {
  const { dispatch, policy, scheduler, terminals } = await dispatcher();
  const blocked = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let probes = 0;
  try {
    const browse = policy.browseRules.bind(policy);
    spyOn(policy, "browseRules").mockImplementation(async (...args) => ({
      ...(await browse(...args)),
      platform: "windows",
      openChild: async () => {
        if (++probes === FS_MAX_IN_FLIGHT) entered.resolve();
        await blocked.promise;
        return { ok: false, error: "not_found", message: "no drive" };
      },
    }));
    const page = dispatch("fs/browse", { device: "dev-1" });
    await entered.promise;
    await scheduler.advanceBy(FS_DRIVE_PROBE_TIMEOUT_MS);
    expect(await page).toMatchObject({ ok: true, result: { drives: [] } });
    expect(probes).toBe(FS_MAX_IN_FLIGHT);
    expect(scheduler.pendingCount()).toBe(FS_MAX_IN_FLIGHT);
    const queued = dispatch("fs/list", { session: "s1", path: policy.homeDir });
    await scheduler.advanceBy(FS_QUEUE_WAIT_MS);
    expect(await queued).toMatchObject({ ok: false, error: { name: "rate_limited", retryable: true } });
    blocked.resolve();
    expect(await dispatch("fs/list", { session: "s1", path: policy.homeDir })).toMatchObject({ ok: true });
    expect(probes).toBe(FS_MAX_IN_FLIGHT);
    expect(scheduler.pendingCount()).toBe(0);
  } finally {
    blocked.resolve();
    terminals.close();
  }
});
