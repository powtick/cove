// Unit tests for the `cove node` CLI runner (run, status, join) and the launch environment it forwards.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import codex from "@agent-bridge/adapter-codex";
import echo from "@agent-bridge/adapter-echo";
import { utf8Encode } from "@agent-bridge/protocol";
import * as z from "zod";

import { type NodeCommandDeps, parseNodeArgs, runNodeCommand, sanitizeChildBaseEnv } from "../../src/node/cli.js";
import type { NodeRuntime, NodeRuntimeOptions } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { HerdrCoreTerminalHost } from "../../src/node/terminal-hosts/herdr-core/adapter.js";
import { TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_INCOMPATIBLE, TERMINAL_HOST_UNAVAILABLE, type TerminalHost, TerminalHostError } from "../../src/node/terminal-hosts/host.js";
import type { NodeJsonPoster } from "../../src/platform/node-join.js";
import { HC_LAUNCHD_LABEL, NODE_LOCAL_FORMAT_VERSION } from "../../src/shared/constants.js";
import { noopLogger } from "../../src/shared/log.js";
import { AgentFileStatusSchema } from "../../src/shared/schemas/device.js";
import { ids } from "../contract/fixtures.js";
import { HUB_VERSION } from "../contract/hub-fixture.js";
import { FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer } from "./helpers.js";
import { RealHubNodeFixture } from "./real-hub-fixture.js";
import { FakeByteTransport } from "./terminal-hosts/fake-bytes.js";
import { FakeHcServer } from "./terminal-hosts/fake-hc.js";
import { type FakeProgram, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-node-cli-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A node runtime that touches nothing outside the test: fake transports, a fixed stats reader and facts. */
function runtimeOverrides(extra: Partial<NodeRuntimeOptions> = {}): Partial<NodeRuntimeOptions> {
  return {
    adapters: [echo],
    wsDialer: new FakeWsDialer(),
    unixTransport: new FakeUnixTransport(),
    commandRunner: { exec: async () => ({ exitCode: 127, stdout: "", stderr: "", notFound: true }) },
    statsReader: {
      read: async () => ({
        cpuCores: [{ busy: 10, total: 100 }],
        load: [0, 0, 0],
        memoryUsedBytes: 100,
        memoryTotalBytes: 1000,
        disk: { usedBytes: 1, totalBytes: 10, freeBytes: 9 },
        uptimeSeconds: 10,
      }),
    },
    readFacts: async () => ({ node_version: "0.1.0", hostname: "h", platform: "macos", arch: "arm64", os_version: "26.0", install: "direct" }),
    ...extra,
  };
}

async function diagnosticDaemon() {
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, "node");
  const paths = createNodePaths(nodeDir);
  await new IdentityStore(paths.identityFile).save({
    format: NODE_LOCAL_FORMAT_VERSION,
    device_id: "dev",
    host_id: "host",
    credential: "cvn_test_cred",
    hub: { id: "hub", addrs: ["127.0.0.1:47600"], fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
  });
  const clock = new FakeClock();
  const events: Record<string, unknown>[] = [];
  const run = (hooks: Pick<NodeCommandDeps, "registerSignals" | "onRuntimeCreated">) =>
    runNodeCommand(
      ["run"],
      { nodeDir, homeDir },
      {
        nodeVersion: "0.1.0",
        selfBin: "/usr/local/bin/cove",
        clock,
        scheduler: new FakeScheduler(clock),
        runtimeOverrides: runtimeOverrides({ terminalHost: new FakeTerminalHost(new FakeTerminalDaemon()) }),
        writeErr: (line) => events.push(JSON.parse(line)),
        ...hooks,
      },
    );
  return { clock, events, file: paths.runFile, run };
}

describe("node/cli", () => {
  test("each graceful signal logs the parent, finishes the run and releases its listener", async () => {
    const { clock, file, events, run } = await diagnosticDaemon();
    for (const signal of ["SIGHUP", "SIGINT", "SIGTERM"] as const) {
      events.length = 0;
      const started = new Date(clock.now()).toISOString();
      const ready = Promise.withResolvers<void>();
      const listeners = process.listeners(signal);
      const running = run({ onRuntimeCreated: () => ready.resolve() });
      await ready.promise;
      const handle = process.listeners(signal).find((listener) => !listeners.includes(listener));
      // Call only this daemon's handler, without signaling the test process.
      const marker = JSON.parse(readFileSync(file, "utf8"));
      clock.advance(1000);
      expect(handle).toBeDefined();
      handle?.(signal);
      expect(await running).toBe(0);
      expect(process.listeners(signal)).toEqual(listeners);
      expect(marker).toEqual({ format: NODE_LOCAL_FORMAT_VERSION, pid: process.pid, started_at: started });
      const stopped = new Date(clock.now()).toISOString();
      expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ...marker, stopped_at: stopped });
      expect(events.some(({ event }) => event === "node_previous_unclean_exit")).toBe(false);
      expect(events.filter(({ event }) => event === "node_signal")).toEqual([{ at: stopped, level: "info", event: "node_signal", signal, pid: process.pid, ppid: process.ppid }]);
      expect(JSON.stringify(events)).not.toContain("cvn_test_cred");
    }
  });

  test("an interrupted stop is reported once at next startup with the previous start time and no guessed cause", async () => {
    const { clock, events, run } = await diagnosticDaemon();
    const registerSignals = (stop: () => void) => {
      stop();
      return () => undefined;
    };
    const started = new Date(clock.now()).toISOString();
    await expect(
      run({
        registerSignals,
        onRuntimeCreated(runtime) {
          const stop = runtime.stop.bind(runtime);
          runtime.stop = async () => {
            await stop();
            throw new Error("interrupted cleanup");
          };
        },
      }),
    ).rejects.toThrow("interrupted cleanup");
    clock.advance(1500);
    const restarted = new Date(clock.now()).toISOString();
    expect(await run({ registerSignals })).toBe(0);
    clock.advance(2000);
    expect(await run({ registerSignals })).toBe(0);
    expect(events.filter(({ event }) => event === "node_previous_unclean_exit")).toEqual([
      { at: restarted, level: "warn", event: "node_previous_unclean_exit", previous_pid: process.pid, previous_started_at: started },
    ]);
  });

  test("a corrupt diagnostic file neither prevents startup nor leaks its contents", async () => {
    const { file, events, run } = await diagnosticDaemon();
    writeFileSync(file, "bad private data");
    expect(
      await run({
        registerSignals(stop) {
          stop();
          return () => undefined;
        },
      }),
    ).toBe(0);
    expect(events).toContainEqual(expect.objectContaining({ event: "node_run_record_failed", operation: "read" }));
    expect(events.some(({ event }) => event === "node_previous_unclean_exit")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("bad private data");
  });

  test("agent-files install and uninstall report each file as JSON and return the matching exit code", async () => {
    const homeDir = makeTempDir();
    const codexHome = join(homeDir, "custom");
    mkdirSync(codexHome);
    const path = join(codexHome, "hooks.json");
    const userHook = { type: "command", command: "my-script" };
    const user = { hooks: { Stop: [{ hooks: [userHook] }] } };
    writeFileSync(path, JSON.stringify(user));
    const invoke = async (...args: string[]) => {
      let out = "";
      let err = "";
      const code = await runNodeCommand(
        ["agent-files", ...args],
        { nodeDir: join(homeDir, "node"), homeDir },
        {
          nodeVersion: "test",
          clock: new FakeClock(),
          selfBin: join(homeDir, "cove"),
          baseEnv: { CODEX_HOME: codexHome },
          writeOut: (line) => {
            out += line;
          },
          writeErr: (line) => {
            err += line;
          },
        },
      );
      const files = out === "" ? [] : AgentFileStatusSchema.array().parse(JSON.parse(out));
      if (out) expect(out.split("\n")).toEqual([expect.anything(), ""]);
      return { code, err, files };
    };
    writeFileSync(join(homeDir, "cove"), "", { mode: 0o755 });
    const installed = await invoke("install");
    expect(installed).toMatchObject({ code: 0, err: "" });
    expect(installed.files.map(({ agent, kind, state }) => [agent, kind, state])).toEqual([
      ["claude-code", "hooks", "skipped"],
      ["claude-code", "skill", "skipped"],
      ["codex", "hooks", "repaired"],
      ["codex", "skill", "repaired"],
      ["agy", "hooks", "skipped"],
      ["agy", "skill", "skipped"],
    ]);
    expect(installed.files[2]?.manual_trust).toBeUndefined();
    const removed = await invoke("uninstall");
    expect(removed.code).toBe(0);
    expect(removed.files.filter(({ agent }) => agent === "codex").map(({ state }) => state)).toEqual(["repaired", "repaired"]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(user);

    const invalidBin = await invoke("install", "--bin", "relative");
    expect(invalidBin).toMatchObject({ code: 1, files: expect.arrayContaining([expect.objectContaining({ kind: "hooks", state: "error" })]) });
    await invoke("uninstall");
    mkdirSync(join(codexHome, "skills", "cove"));
    writeFileSync(path, "{");
    for (const mode of ["install", "uninstall"]) {
      const result = await invoke(mode);
      expect(result).toMatchObject({ code: 1, err: "" });
      expect(result.files.filter(({ agent }) => agent === "codex")).toMatchObject([
        { kind: "hooks", state: "corrupt", reason: expect.any(String) },
        { kind: "skill", state: "conflict", reason: expect.any(String) },
      ]);
      expect(readFileSync(path, "utf8")).toBe("{");
    }
    expect(await invoke("invalid")).toMatchObject({ code: 2, files: [], err: expect.stringContaining("usage:") });
  });

  test("parses run/status/join flags and runs join, status, and graceful daemon stop", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const nodeDir = makeTempDir();
    const homeDir = makeTempDir();

    const parsedRun = parseNodeArgs(["run", "--home", homeDir], { nodeDir, homeDir });
    expect(parsedRun.ok).toBe(true);
    if (parsedRun.ok && parsedRun.command.action === "run") {
      expect(parsedRun.command.homeDir).toBe(homeDir);
    }

    // `cove node join` rejects tokens passed in argv (positional or --token).
    const postedTokens: string[] = [];
    const outputs: string[] = [];
    const errors: string[] = [];
    const fakePoster: NodeJsonPoster = {
      async postJson(req) {
        expect(req.url).toBe("https://hub.local:47600/node/join");
        const body = z.object({ token: z.string() }).parse(req.body);
        postedTokens.push(body.token);
        return {
          ok: true,
          status: 200,
          body: {
            credential: "node-cred-joined",
            device_id: "dev-joined",
            host_id: "host-joined",
            hub: { id: "hub-1", addrs: ["hub.local:47600"], fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
          },
        };
      },
    };
    const baseJoinDeps = {
      nodeVersion: "0.1.0",
      selfBin: "/usr/local/bin/cove",
      clock,
      scheduler,
      joinPoster: fakePoster,
      runner: { exec: async () => ({ exitCode: 1, stdout: "", stderr: "" }) },
      writeOut: (t: string) => outputs.push(t),
      writeErr: (t: string) => errors.push(t),
    };
    for (const badArgs of [
      ["join", "tok-argv", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
      ["join", "--token", "tok-argv", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
      ["join", "--token=tok-argv", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
    ]) {
      const code = await runNodeCommand(badArgs, { nodeDir, homeDir }, baseJoinDeps);
      expect(code).toBe(2);
    }
    expect(postedTokens).toEqual([]);
    expect(errors.join("")).toContain("argv");

    // Interactive TTY without --token-stdin or COVE_JOIN_TOKEN fails fast with exit 2.
    expect(await runNodeCommand(["join", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="], { nodeDir, homeDir }, { ...baseJoinDeps, isStdinTTY: true })).toBe(2);
    expect(postedTokens).toEqual([]);

    // `cove node join --token-stdin` reads one-time token from stdin and saves identity.json.
    const stdinCode = await runNodeCommand(
      ["join", "--token-stdin", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
      { nodeDir, homeDir },
      { ...baseJoinDeps, readStdin: async () => "tok-stdin-123\n" },
    );
    expect(stdinCode).toBe(0);

    // `COVE_JOIN_TOKEN` via defaults.joinToken and implicit non-TTY stdin both work.
    const envCode = await runNodeCommand(["join", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="], { nodeDir, homeDir, joinToken: "tok-env-456" }, baseJoinDeps);
    expect(envCode).toBe(0);
    const pipedCode = await runNodeCommand(
      ["join", "--hub", "hub.local:47600", "--fp", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="],
      { nodeDir, homeDir },
      { ...baseJoinDeps, isStdinTTY: false, readStdin: async () => "  tok-pipe-789  \r\n" },
    );
    expect(pipedCode).toBe(0);
    expect(postedTokens).toEqual(["tok-stdin-123", "tok-env-456", "tok-pipe-789"]);

    const saved = await new IdentityStore(createNodePaths(nodeDir).identityFile).load();
    expect(saved?.device_id).toBe("dev-joined");

    // `cove node status` prints joined summary.
    outputs.length = 0;
    const statusCode = await runNodeCommand(["status"], { nodeDir, homeDir }, { nodeVersion: "0.1.0", selfBin: "/usr/local/bin/cove", writeOut: (t) => outputs.push(t) });
    expect(statusCode).toBe(0);
    const statusJson = z.object({ joined: z.boolean(), device_id: z.string() }).parse(JSON.parse(outputs.join("")));
    expect(statusJson).toEqual({ joined: true, device_id: "dev-joined" });

    // `cove node run` starts runtime and stops cleanly on signal.
    let resolveReady: ((stop: () => void) => void) | undefined;
    const ready = new Promise<() => void>((resolve) => {
      resolveReady = resolve;
    });
    const runPromise = runNodeCommand(
      ["run"],
      { nodeDir, homeDir },
      {
        nodeVersion: "0.1.0",
        selfBin: "/usr/local/bin/cove",
        clock,
        scheduler,
        registerSignals: (onStop) => {
          resolveReady?.(onStop);
          return () => undefined;
        },
        runtimeOverrides: runtimeOverrides({ terminalHost: new FakeTerminalHost(new FakeTerminalDaemon()) }),
      },
    );
    const triggerStop = await ready;
    triggerStop();
    expect(await runPromise).toBe(0);
  });

  test("Ctrl+C drains overlapping transcript watches and detaches three live terminals while linked to the hub", async () => {
    const f = await RealHubNodeFixture.create();
    const dialer = new FakeByteTransport();
    const hc = new FakeHcServer(dialer);
    const host = new HerdrCoreTerminalHost({ socketPath: hc.path, dialer, scheduler: f.scheduler });
    const started = Promise.withResolvers<NodeRuntime>();
    const signal = Promise.withResolvers<() => void>();
    const stopping = Promise.withResolvers<void>();
    const overflow = Promise.withResolvers<string[]>();
    const scans: string[] = [];
    try {
      await f.startHub();
      const exitCode = runNodeCommand(
        ["run"],
        { nodeDir: f.paths.root, homeDir: f.homeDir },
        {
          nodeVersion: HUB_VERSION,
          selfBin: f.selfBin,
          clock: f.clock,
          scheduler: f.scheduler,
          log: {
            ...noopLogger,
            info: (event) => {
              if (event === "node_stopping") stopping.resolve();
            },
          },
          onRuntimeCreated: started.resolve,
          registerSignals(stop) {
            signal.resolve(stop);
            return () => undefined;
          },
          runtimeOverrides: runtimeOverrides({
            adapters: [codex],
            wsDialer: f.wire,
            terminalHost: host,
            agentFs: {
              read: async () => undefined,
              write: async () => undefined,
              async list(path) {
                scans.push(path);
                // Two directories, one listing and at most one pending rescan each. Stop feeding a loop on failure.
                if (scans.length > 4) {
                  overflow.resolve(scans);
                  return new Promise<never>(() => undefined);
                }
                await stopping.promise;
                return [];
              },
            },
          }),
        },
      );
      const node = await started.promise;
      await f.waitForLinks(node);
      for (const id of [ids.session, ids.secondSession, ids.inFlightSession]) {
        const run = `${id}.1`;
        const { cols, rows } = await node.terminals.start({ session: id, agent: codex.id, run, program: "codex", args: [], env: {}, cols: 80, rows: 24 });
        await node.bridge.openSession({ id, agent: codex.id, source: "terminal", run, terminal: { cols, rows, writable: true, screen: true } });
      }
      const sessions = join(f.homeDir, ".codex/sessions/2030/01");
      const transcriptPath = join(sessions, "06", `rollout-2030-01-06T23-59-59-${ids.session}.jsonl`);
      for (const hookEventName of ["SessionStart", "PreModelRequest"]) {
        const reply = await node.bridge.onSessionHook(ids.session, utf8Encode(JSON.stringify({ hook_event_name: hookEventName, session_id: ids.session, transcript_path: transcriptPath })));
        expect(reply.status).toBe(200);
      }
      expect(node.control.connected).toBe(true);
      expect(hc.terminals.size).toBe(3);
      for (const terminal of hc.terminals.values()) expect(terminal.streams.size).toBe(1);
      const interrupt = await signal.promise;
      interrupt();
      expect(await Promise.race([exitCode, overflow.promise])).toBe(0);
      expect(scans.sort()).toEqual(["06", "06", "07", "07"].map((day) => join(sessions, day)));
      expect(node.links.activeCount).toBe(0);
      expect(hc.terminals.size).toBe(3);
      for (const terminal of hc.terminals.values()) {
        expect(terminal.state).toBe("live");
        expect(terminal.streams.size).toBe(0);
      }
      // The caller can reuse its host. A reconnect must not wake the stopped daemon's old subscription.
      hc.dropConnections();
      expect(await host.list()).toHaveLength(3);
      await node.terminals.idle();
      for (const terminal of hc.terminals.values()) expect(terminal.streams.size).toBe(0);
    } finally {
      host.close();
      hc.stop();
      await f.close();
    }
  });

  test("manual node run reports an unregistered macOS hc job before becoming ready for doctor", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const homeDir = makeTempDir();
    const nodeDir = join(homeDir, "node");
    await new IdentityStore(createNodePaths(nodeDir).identityFile).save({
      format: 1,
      device_id: "dev",
      host_id: "host",
      credential: "cvn_test_cred",
      hub: { id: "hub", addrs: ["127.0.0.1:47600"], fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
    });
    const calls: string[][] = [];
    const terminalHost = new HerdrCoreTerminalHost({
      launchd: { uid: 501, homeDir },
      scheduler,
      socketPath: "/test/hc.sock",
      dialer: new FakeByteTransport(),
      runner: {
        async exec(program, args) {
          calls.push([program, ...args]);
          return { exitCode: 113, stdout: "", stderr: "private launchctl output" };
        },
      },
    });
    let stderr = "";
    const code = await runNodeCommand(
      ["run"],
      { nodeDir, homeDir },
      {
        nodeVersion: "test",
        selfBin: "/test/cove",
        clock,
        scheduler,
        runtimeOverrides: runtimeOverrides({ terminalHost }),
        writeErr: (text) => {
          stderr += text;
        },
        registerSignals: (stop) => {
          stop();
          return () => undefined;
        },
      },
    );
    expect(code).toBe(0);
    expect(calls).toEqual([["launchctl", "print", `gui/501/${HC_LAUNCHD_LABEL}`]]);
    expect(stderr).not.toContain("private launchctl output");
    const events = stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const failure = events.findIndex((event) => event.event === "hc_service_not_registered");
    expect(events[failure]).toMatchObject({ level: "error", action: expect.stringContaining("cove node service install") });
    expect(failure).toBeLessThan(events.findIndex((event) => event.event === "node_started"));
  });

  test("sanitizeChildBaseEnv preserves PATH/HOME, defaults TERM/COLORTERM, upgrades TERM=dumb, and strips Cove bootstrap secrets", () => {
    const clean = sanitizeChildBaseEnv(
      {
        PATH: "/Users/me/.local/bin:/usr/bin",
        HOME: "/Users/me",
        COVE_NODE_DIR: "/Users/me/.cove/node",
        COVE_JOIN_TOKEN: "secret-join",
        ABP_SESSION_ID: "parent-session",
        COVE_DATABASE_URL: "postgres://secret",
        COVE_HUB_INIT_PASSWORD: "secret-password",
      },
      "linux",
    );
    expect(clean).toEqual({
      PATH: "/Users/me/.local/bin:/usr/bin",
      HOME: "/Users/me",
      COVE_NODE_DIR: "/Users/me/.cove/node",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
    });
    expect(sanitizeChildBaseEnv({ PATH: "/bin", TERM: "vt100" }, "linux").TERM).toBe("vt100");
    expect(sanitizeChildBaseEnv({ PATH: "/bin", TERM: "dumb" }, "linux").TERM).toBe("xterm-256color");
  });

  test("starts without a usable terminal host, and reports the fixed error names when a session is started", async () => {
    for (const code of [TERMINAL_HOST_UNAVAILABLE, TERMINAL_HOST_ACCESS_DENIED, TERMINAL_HOST_INCOMPATIBLE]) {
      const clock = new FakeClock();
      const scheduler = new FakeScheduler(clock);
      const dir = makeTempDir();
      const nodeDir = join(dir, "node");
      const homeDir = join(dir, "home");
      const paths = createNodePaths(nodeDir);
      await new IdentityStore(paths.identityFile).save({
        format: 1,
        device_id: "dev-broken",
        host_id: "host-broken",
        credential: "cvn_test_cred",
        hub: { id: "hub-broken", addrs: ["127.0.0.1:47600"], fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
      });
      writeFileSync(paths.terminalsFile, JSON.stringify({ format: 1, terminals: [{ session: "s-old", terminal: "t1", pid: 42, agent: "echo", run: "s-old.1" }] }));
      const broken = brokenTerminalHost(code);
      const started = Promise.withResolvers<NodeRuntime>();
      const signal = Promise.withResolvers<() => void>();
      const runPromise = runNodeCommand(
        ["run"],
        { nodeDir, homeDir },
        {
          nodeVersion: "0.1.0",
          selfBin: "/usr/local/bin/cove",
          clock,
          scheduler,
          runtimeOverrides: { ...runtimeOverrides(), terminalHost: broken },
          onRuntimeCreated: started.resolve,
          registerSignals: (onStop) => {
            signal.resolve(onStop);
            return () => undefined;
          },
        },
      );
      const runtimeRef = await started.promise;
      const stop = await signal.promise;
      expect(runtimeRef.reattachedTerminals).toEqual([]);
      const outcome = await runtimeRef.launcher.launch("s-new", { abp_session: "s-new", mode: "new" }, { program: "agy", args: [], env: {} }, {});
      expect(outcome).toEqual({ ok: false, reason: code });
      stop();
      expect(await runPromise).toBe(0);
    }
  });

  test("cove node run starts a fresh terminal without the parent pane or bootstrap secrets", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const dir = makeTempDir();
    const nodeDir = join(dir, "node");
    const homeDir = join(dir, "home");
    await new IdentityStore(createNodePaths(nodeDir).identityFile).save({
      format: 1,
      device_id: "dev-env",
      host_id: "host-env",
      credential: "cvn_test_cred",
      hub: { id: "hub-env", addrs: ["127.0.0.1:47600"], fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
    });
    const parent = {
      HERDR_PANE_ID: "w1:p1",
      HERDR_SOCKET: "/parent.sock",
      TMUX: "/tmp/tmux,1,0",
      TMUX_PANE: "%1",
      ZELLIJ: "0",
      ZELLIJ_SESSION_NAME: "outer",
      STY: "123.shell",
      WINDOW: "2",
      HC_TERMINAL_ID: "old",
      WEZTERM_PANE: "1",
      KITTY_WINDOW_ID: "2",
      TERM_SESSION_ID: "outer",
      ITERM_SESSION_ID: "external",
    };
    const spawnedEnvs: Record<string, string>[] = [];
    const noopProgram: FakeProgram = { write: () => undefined, resize: () => undefined, kill: () => undefined, onData: () => () => undefined, onExit: () => () => undefined, close: () => undefined };
    const daemon = new FakeTerminalDaemon({
      spawn: (request) => {
        spawnedEnvs.push({ ...request.env });
        return noopProgram;
      },
    });
    const terminalHost = new FakeTerminalHost(daemon);
    const started = Promise.withResolvers<NodeRuntime>();
    const signal = Promise.withResolvers<() => void>();
    const runPromise = runNodeCommand(
      ["run"],
      { nodeDir, homeDir },
      {
        nodeVersion: "0.1.0",
        platform: "linux",
        selfBin: "/usr/local/bin/cove",
        baseEnv: { ...parent, PATH: "/custom/bin:/usr/bin", HOME: homeDir, COVE_JOIN_TOKEN: "must-strip", HC_SOCKET: "/core.sock", STYLE: "kept" },
        clock,
        scheduler,
        onRuntimeCreated: started.resolve,
        registerSignals: (onStop) => {
          signal.resolve(onStop);
          return () => undefined;
        },
        runtimeOverrides: runtimeOverrides({ terminalHost }),
      },
    );
    const runtimeRef = await started.promise;
    const stop = await signal.promise;
    await runtimeRef.launcher.launch("s-env", { abp_session: "s-env", mode: "new" }, { program: "agy", args: [], env: { ABP_SESSION: "s-env" } }, {});
    expect(spawnedEnvs).toHaveLength(1);
    // Installers put agents in ~/.local/bin; it comes after what the node already has.
    expect(spawnedEnvs[0]?.PATH).toBe(`/custom/bin:/usr/bin:${homeDir}/.local/bin`);
    expect(spawnedEnvs[0]?.HOME).toBe(homeDir);
    expect(spawnedEnvs[0]?.TERM).toBe("xterm-256color");
    expect(spawnedEnvs[0]?.ABP_SESSION).toBe("s-env");
    expect(spawnedEnvs[0]?.ABP_SESSION_ID).toBe("s-env");
    expect(spawnedEnvs[0]?.COVE_JOIN_TOKEN).toBeUndefined();
    stop();
    expect(await runPromise).toBe(0);
    expect(spawnedEnvs[0]).toMatchObject({ HC_SOCKET: "/core.sock", STYLE: "kept", COVE_NODE_DIR: nodeDir });
    expect(Object.keys(parent).filter((name) => Object.hasOwn(spawnedEnvs[0] ?? {}, name))).toEqual([]);
  });
});

/** A terminal host whose every terminal operation fails with one of the fixed error names. */
function brokenTerminalHost(code: string): TerminalHost {
  const fail = (): never => {
    throw new TerminalHostError(code, "fixture");
  };
  return {
    online: false,
    capabilities: { queryAnswers: "none", writesStartupEnv: false, survivesNodeRestart: true, survivesHostRestart: true, firstScreen: false },
    start: async () => fail(),
    list: async () => fail(),
    attach: async () => fail(),
    end: async () => fail(),
    read: async () => fail(),
    removeFinished: async () => fail(),
    onEvent: () => () => undefined,
    recognize: () => undefined,
    close: () => undefined,
  };
}
