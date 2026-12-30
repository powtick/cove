// Windows runtime with an injected platform: agent-file reconciliation uses the Windows command and
// pointer forms, and setup terminals resolve Windows program names with PATHEXT.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";

import { AGENT_CATALOG } from "../../src/node/agents/catalog.js";
import { AgentProber } from "../../src/node/agents/prober.js";
import { ProgramEnv } from "../../src/node/agents/program-env.js";
import { AgentSetupManager } from "../../src/node/agents/setup.js";
import { NodeRuntime } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { SessionTerminals } from "../../src/node/terminal/sessions.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import { NODE_LOCAL_FORMAT_VERSION } from "../../src/shared/constants.js";
import { posixHost } from "../support/platform.js";
import { FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer } from "./helpers.js";
import { type FakeProgram, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-win-runtime-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const statsReader: SystemStatsReader = {
  async read(): Promise<RawSystemSnapshot> {
    return { cpuCores: [{ busy: 1, total: 10 }], load: [0.1, 0.1, 0.1], memoryUsedBytes: 100, memoryTotalBytes: 1000, disk: { usedBytes: 10, totalBytes: 100, freeBytes: 90 }, uptimeSeconds: 10 };
  },
};

function noopProgram(): FakeProgram {
  return {
    write: () => undefined,
    resize: () => undefined,
    kill: () => undefined,
    onData: () => () => undefined,
    onExit: () => () => undefined,
    close: () => undefined,
  };
}

describe("Windows runtime platform", () => {
  test("start reconciles agent files with Windows commands, the hook pointer and a lowercase codex_home", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const homeDir = makeTempDir();
    const nodeDir = join(homeDir, "custom-node");
    mkdirSync(nodeDir, { recursive: true });
    const codexHome = join(homeDir, "custom-codex");
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(join(homeDir, ".claude"), { recursive: true });
    mkdirSync(join(homeDir, ".gemini", "config"), { recursive: true });
    const paths = createNodePaths(nodeDir);
    await new IdentityStore(paths.identityFile).save({
      format: NODE_LOCAL_FORMAT_VERSION,
      device_id: "dev-1",
      host_id: "host-1",
      credential: "cred-1",
      hub: { id: "hub-1", addrs: ["127.0.0.1:47600"], fingerprint: "fp-1" },
    });
    const runner: CommandRunner = {
      async exec() {
        return { exitCode: 127, stdout: "", stderr: "", notFound: true };
      },
    };
    const runtime = await NodeRuntime.create({
      nodeDir,
      homeDir,
      nodeVersion: "0.1.0",
      platform: "win32",
      selfBin: "C:\\Program Files\\Cove\\cove.exe",
      agentProgramExists: async () => true,
      baseEnv: { codex_home: codexHome },
      clock,
      scheduler,
      terminalHost: new FakeTerminalHost(),
      adapters: [echo],
      wsDialer: new FakeWsDialer(),
      unixTransport: new FakeUnixTransport(),
      commandRunner: runner,
      statsReader,
      readFacts: async () => ({ node_version: "0.1.0", hostname: "box", platform: "windows", arch: "x64", os_version: "10.0", install: "direct" }),
    });
    try {
      await runtime.start();
      const encoded = (agent: string) => JSON.stringify(`"C:\\Program Files\\Cove\\cove.exe" hook ${agent}`);
      const codexHooks = readFileSync(join(codexHome, "hooks.json"), "utf8");
      expect(codexHooks).toContain(encoded("codex"));
      expect(readFileSync(join(homeDir, ".claude", "settings.json"), "utf8")).toContain(encoded("claude-code"));
      expect(readFileSync(join(homeDir, ".gemini", "config", "hooks.json"), "utf8")).toContain(encoded("agy"));
      const pointer = join(homeDir, ".cove", "hook.json");
      expect(existsSync(pointer)).toBe(true);
      expect(readFileSync(pointer, "utf8")).toContain(JSON.stringify(nodeDir));
    } finally {
      await runtime.stop({ detachTerminals: false });
    }
  });

  test("setup login resolves codex to codex.cmd on PATH and refuses Windows installs without a Windows command", async () => {
    const dir = makeTempDir();
    const codex = join(dir, "codex.cmd");
    writeFileSync(codex, posixHost ? "#!/bin/sh\nexit 0\n" : "@echo off\r\n");
    if (posixHost) chmodSync(codex, 0o755);
    writeFileSync(join(dir, "codex"), "#!/bin/sh\n");
    const spawned: { program: string; args: readonly string[] }[] = [];
    const daemon = new FakeTerminalDaemon({
      spawn: (request) => {
        spawned.push({ program: request.program, args: request.args });
        return noopProgram();
      },
    });
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const terminals = await SessionTerminals.open({ records: new TerminalRecords(join(dir, "terminals.json")), host: new FakeTerminalHost(daemon), scheduler });
    const runner: CommandRunner = {
      async exec(program, args): Promise<CommandResult> {
        if (program === "codex" && args[0] === "--version") return { exitCode: 0, stdout: "codex 0.167.0\n", stderr: "" };
        if (program === "codex" && args[0] === "login" && args[1] === "status") return { exitCode: 0, stdout: "Logged in\n", stderr: "" };
        return { exitCode: 127, stdout: "", stderr: "", notFound: true };
      },
    };
    const programs = new ProgramEnv({ env: { PATH: dir, PATHEXT: ".cmd" }, homeDir: dir, platform: "win32", runner, agents: [] });
    const prober = new AgentProber({ runner, clock, scheduler, platform: "win32", programs, onChanged: () => undefined });
    await prober.probeNow();
    const bridge = {
      openSession: async () => undefined,
      engine: { session: () => undefined, lastScreen: () => undefined },
      onTerminalOutput: async () => undefined,
      onScreen: async () => undefined,
      closeSession: async () => undefined,
      forgetSession: async () => undefined,
    };
    const setup = new AgentSetupManager({
      terminals,
      prober,
      getBridge: () => bridge as never,
      generateId: () => "s-setup",
      homeDir: dir,
      programs,
      platform: "win32",
      onLoginHint: () => undefined,
    });
    try {
      const out = await setup.start({ kind: "login", agent: "codex" });
      expect(out).toMatchObject({ ok: true });
      expect(spawned[0]?.program.toLowerCase()).toBe(codex.toLowerCase());
      expect(spawned[0]?.args).toEqual(["login", "--device-auth"]);
      await setup.onSessionExited("s-setup", {});
      const { windowsInstallCommand: _windowsInstallCommand, ...codexWithoutWindowsInstall } = AGENT_CATALOG.codex!;
      const install = new AgentSetupManager({
        terminals,
        prober,
        getBridge: () => bridge as never,
        generateId: () => "s-install",
        homeDir: dir,
        programs,
        platform: "win32",
        onLoginHint: () => undefined,
        catalog: { codex: codexWithoutWindowsInstall },
      });
      expect(await install.start({ kind: "install", agent: "codex" })).toMatchObject({ ok: false, error: { name: "not_installable" } });
    } finally {
      terminals.close();
    }
  });
});
