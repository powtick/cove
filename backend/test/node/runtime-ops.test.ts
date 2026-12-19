// The node's `op_call` dispatcher (docs/architecture/api.md §6) against the local launcher and terminal layer.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { realpath, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentProber } from "../../src/node/agents/prober.js";
import { AgentSetupManager } from "../../src/node/agents/setup.js";
import { FsOps } from "../../src/node/fs/ops.js";
import { PathPolicy } from "../../src/node/fs/policy.js";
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
import { FS_DRIVE_PROBE_TIMEOUT_MS } from "../../src/shared/constants.js";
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
async function dispatcher() {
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
  const policy = new PathPolicy({ homeDir: dir, nodeDir: paths.root });
  const scanner = new WorktreeScanner({ deviceId: "dev-1", repos, runner, worktreesDir: join(dir, "worktrees"), liveSessionsForPath: () => 0 });
  const worktreeOps = new WorktreeOps({
    repos,
    scanner,
    runner,
    ledger: new RequestLedger({ path: paths.requestsFile, clock }),
    liveSessionsForPath: (path, projectIds) => launcher.liveSessionsAt(path, projectIds),
  });
  const fsOps = new FsOps({ policy, runner, clock, scheduler, generateId: () => "w-1", resolveSessionCwd: () => undefined, onFsChanged: () => undefined });
  const agents = new AgentProber({ runner, clock, scheduler, onChanged: () => undefined });
  const setup = new AgentSetupManager({ terminals, prober: agents, getBridge: () => undefined, generateId: () => "s-setup", homeDir: dir, onLoginHint: () => undefined });
  return {
    terminalHost,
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
    expect(deadlines.mock.calls.map(([, delay]) => delay)).toEqual([FS_DRIVE_PROBE_TIMEOUT_MS]);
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
