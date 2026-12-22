// M2b B6 node-side acceptance tests (`docs/architecture/models.md`):
// 1. Pure LoginHintScanner (ANSI stripping, chunk-split URL/device code, dedup).
// 2. Pure launch argument/settings assembly (merging caller-supplied settings with service settings_file, key redaction).
// 3. `agent/setup` (`agent/install`, `agent/login`) temporary terminal, `login_hint`, auto-close & re-probe.
// 4. Service launch params secret hygiene (0600 file, no key in argv/logs/disk, immediate cleanup & stale purge).
// 5. `session/switch_service` node-side lifecycle (`session/close` -> `session/resume` with `--resume` / `codex resume`,
//    cwd/subdir preservation, switch back to subscription, and failure rollback to original service).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import claudeCode, { mergeLaunchSettings } from "@agent-bridge/adapter-claude-code";
import codex from "@agent-bridge/adapter-codex";
import shell from "@agent-bridge/adapter-shell";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { type JsonObject, type JsonValue, utf8Encode } from "@agent-bridge/protocol";
import * as z from "zod";

import { runExecCommand } from "../../src/cli/exec.js";
import { LoginHintScanner, stripAnsi } from "../../src/node/agents/login-hints.js";
import { assembleLaunchArgs, extractLoggableLaunchKeyNames, mergeSettingsObjects } from "../../src/node/launcher/assemble.js";
import { NodeRuntime } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { TOML_PROFILE } from "../../src/ops/model-profile.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import type { WsConnection } from "../../src/platform/socket.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import { NODE_PROTOCOL_MIN } from "../../src/shared/constants.js";
import type { Logger } from "../../src/shared/log.js";
import { posixHost } from "../support/platform.js";
import { createFakeWsPair, createFixtureCove, FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer } from "./helpers.js";
import { type FakeProgram, type FakeProgramExit, type FakeStartRequest, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makeTempDir(prefix = "cove-b6-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class ControllablePty implements FakeProgram {
  readonly signals: string[] = [];
  readonly #dataListeners = new Set<(bytes: Uint8Array) => void>();
  readonly #exitListeners = new Set<(exit: FakeProgramExit) => void>();
  #exited = false;

  emit(text: string): void {
    const bytes = utf8Encode(text);
    for (const listener of this.#dataListeners) listener(bytes);
  }

  exit(exitCode?: number, signal?: string): void {
    if (this.#exited) return;
    this.#exited = true;
    const info: FakeProgramExit = { ...(exitCode === undefined ? {} : { exitCode }), ...(signal === undefined ? {} : { signal }) };
    for (const listener of this.#exitListeners) listener(info);
  }

  write(): void {
    // No-op in test double.
  }

  resize(): void {
    // No-op in test double.
  }

  kill(signal: "SIGHUP" | "SIGTERM" | "SIGKILL" = "SIGTERM"): void {
    this.signals.push(signal);
    this.exit(0, signal);
  }

  onData(listener: (bytes: Uint8Array) => void): () => void {
    this.#dataListeners.add(listener);
    return () => {
      this.#dataListeners.delete(listener);
    };
  }

  onExit(listener: (exit: FakeProgramExit) => void): () => void {
    this.#exitListeners.add(listener);
    return () => {
      this.#exitListeners.delete(listener);
    };
  }

  close(): void {
    // No-op in test double.
  }
}

interface LogRecord {
  readonly level: string;
  readonly event: string;
  readonly fields?: Record<string, unknown>;
}

function createCaptureLogger(records: LogRecord[]): Logger {
  const push = (level: string, event: string, fields?: Record<string, unknown>) => {
    records.push({ level, event, ...(fields === undefined ? {} : { fields }) });
  };
  const logger: Logger = {
    debug: (e, f) => push("debug", e, f),
    info: (e, f) => push("info", e, f),
    warn: (e, f) => push("warn", e, f),
    error: (e, f) => push("error", e, f),
    child: () => logger,
  };
  return logger;
}

const STATIC_STATS: SystemStatsReader = {
  async read(): Promise<RawSystemSnapshot> {
    return { cpuCores: [{ busy: 1, total: 10 }], load: [0.1, 0.1, 0.1], memoryUsedBytes: 100, memoryTotalBytes: 1000, disk: { usedBytes: 10, totalBytes: 100, freeBytes: 90 }, uptimeSeconds: 10 };
  },
};

const SettingsFileSchema = z.object({
  env: z.record(z.string(), z.string()).optional(),
  hooks: z.record(z.string(), z.unknown()).optional(),
});

interface RpcOutcome {
  readonly result?: JsonValue;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: JsonValue };
}

class TestBridgeRpcClient {
  readonly #ws: WsConnection;
  readonly #engine: ClientEngine;
  readonly #pending = new Map<string, (outcome: RpcOutcome) => void>();

  constructor(ws: WsConnection, nowMs: number) {
    this.#ws = ws;
    this.#engine = new ClientEngine({ capabilities: {} });
    this.#engine.tick(nowMs);
    ws.onBinary((bytes) => {
      this.#dispatch(this.#engine.onBytes(bytes));
    });
  }

  #dispatch(outputs: readonly ClientOutput[]): void {
    for (const out of outputs) {
      if (out.type === "send") {
        this.#ws.sendBinary(out.bytes);
      } else if (out.type === "response") {
        const key = String(out.request);
        const resolve = this.#pending.get(key);
        this.#pending.delete(key);
        resolve?.(out.outcome.ok ? { result: out.outcome.value } : { error: out.outcome.error });
      }
    }
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<RpcOutcome> {
    const outputs = this.#engine.request(method, params as JsonObject);
    const sent = outputs.find((o): o is Extract<ClientOutput, { type: "send" }> => o.type === "send" && o.request !== undefined);
    if (!sent) throw new Error(`ClientEngine did not emit request for ${method}`);
    const reply = new Promise<RpcOutcome>((resolve) => {
      this.#pending.set(String(sent.request), resolve);
    });
    this.#dispatch(outputs);
    return reply;
  }

  async initialize(): Promise<void> {
    const outputs = this.#engine.initialize({ name: "test-hub", version: "0.1.0" });
    const sent = outputs.find((o): o is Extract<ClientOutput, { type: "send" }> => o.type === "send" && o.request !== undefined);
    if (!sent) throw new Error("initialize did not emit request");
    const reply = new Promise<RpcOutcome>((resolve) => {
      this.#pending.set(String(sent.request), resolve);
    });
    this.#dispatch(outputs);
    const res = await reply;
    expect(res.error).toBeUndefined();
  }
}

type LaunchParamsStub = (
  launchId: string | undefined,
) => { readonly ok: true; readonly result: Record<string, unknown> } | { readonly ok: false; readonly error: { readonly name: string; readonly retryable: boolean; readonly message: string } };

async function createB6Harness(options: { readonly runner: CommandRunner; readonly launchParams?: LaunchParamsStub; readonly seedFiles?: (paths: ReturnType<typeof createNodePaths>) => void }) {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, ".cove", "node");
  const paths = createNodePaths(nodeDir);

  await new IdentityStore(paths.identityFile).save({
    format: 1,
    device_id: "dev-1",
    host_id: "host-1",
    credential: "cred-1",
    hub: { id: "hub-1", addrs: ["127.0.0.1:47600"], fingerprint: "fp-1" },
  });
  options.seedFiles?.(paths);

  const unixTransport = new FakeUnixTransport();
  const spawnedReqs: FakeStartRequest[] = [];
  const ptys = new Map<string, ControllablePty>();
  let crashNextSpawn = false;
  const daemon = new FakeTerminalDaemon({
    spawn: (request) => {
      spawnedReqs.push(request);
      const pty = new ControllablePty();
      if (request.session !== undefined) ptys.set(request.session, pty);
      if (crashNextSpawn) {
        crashNextSpawn = false;
        queueMicrotask(() => pty.exit(1));
      }
      return pty;
    },
  });

  const hubRx: NodeToHub[] = [];
  const waiters: { predicate: (m: NodeToHub) => boolean; resolve: (m: NodeToHub) => void }[] = [];
  const waitForNextHub = (predicate: (m: NodeToHub) => boolean): Promise<NodeToHub> =>
    new Promise((resolve) => {
      waiters.push({ predicate, resolve });
    });

  let controlServer: WsConnection | undefined;
  let bridgeClient: TestBridgeRpcClient | undefined;
  let resolveBridgeReady: (() => void) | undefined;
  const bridgeReady = new Promise<void>((r) => {
    resolveBridgeReady = r;
  });

  const dialer = new FakeWsDialer((opts) => {
    const pair = createFakeWsPair(opts);
    const pathname = new URL(opts.url).pathname;
    if (pathname === "/node") {
      controlServer = pair.server;
      pair.server.onText((text) => {
        const msg = NodeToHubSchema.parse(JSON.parse(text));
        hubRx.push(msg);
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          if (waiters[i]?.predicate(msg)) {
            const w = waiters.splice(i, 1)[0];
            w?.resolve(msg);
          }
        }
        if (msg.type === "hello") {
          pair.server.sendText(
            JSON.stringify({
              type: "welcome",
              protocol: NODE_PROTOCOL_MIN,
              device_id: "dev-1",
              device_name: "Fixture node",
              host_id: "host-1",
              hub_version: "0.1.0",
              addrs: ["127.0.0.1:47600"],
              resources_interval_s: 60,
            }),
          );
          pair.server.sendText(JSON.stringify({ type: "link_open", link: "link-b1", kind: "bridge" }));
        } else if (msg.type === "launch_params") {
          const resp = options.launchParams ? options.launchParams(msg.launch_id) : { ok: true as const, result: { env: {} } };
          pair.server.sendText(
            JSON.stringify(resp.ok ? { type: "launch_params_result", id: msg.id, ok: true, result: resp.result } : { type: "launch_params_result", id: msg.id, ok: false, error: resp.error }),
          );
        }
      });
    } else if (pathname.startsWith("/node/link/")) {
      bridgeClient = new TestBridgeRpcClient(pair.server, clock.now());
      // Resolve after LinkManager.open() finishes attaching `conn.onBinary` on the next microtask.
      queueMicrotask(() => {
        queueMicrotask(() => resolveBridgeReady?.());
      });
    }
    return pair.client;
  });

  const logs: LogRecord[] = [];
  const runtime = await NodeRuntime.create({
    nodeDir,
    homeDir,
    nodeVersion: "0.1.0",
    platform: "linux",
    selfCommand: [createFixtureCove(homeDir)],
    clock,
    scheduler,
    terminalHost: new FakeTerminalHost(daemon),
    adapters: [claudeCode, codex, shell],
    wsDialer: dialer,
    unixTransport,
    commandRunner: options.runner,
    statsReader: STATIC_STATS,
    log: createCaptureLogger(logs),
    readFacts: async () => ({ node_version: "0.1.0", hostname: "box", platform: "macos", arch: "arm64", os_version: "26.0", install: "direct" }),
  });

  const startAndConnect = async () => {
    const hello = waitForNextHub((m) => m.type === "hello");
    await runtime.start();
    await hello;
    await bridgeReady;
    if (!bridgeClient) throw new Error("bridge link did not connect");
    await bridgeClient.initialize();
    return bridgeClient;
  };

  return {
    homeDir,
    paths,
    runtime,
    hubRx,
    logs,
    spawnedReqs,
    ptys,
    waitForNextHub,
    startAndConnect,
    sendControl: (frame: Record<string, unknown>) => controlServer?.sendText(JSON.stringify(frame)),
    setCrashNextSpawn: () => {
      crashNextSpawn = true;
    },
    async cleanup() {
      await runtime.stop({ detachTerminals: false });
    },
  };
}

describe("B6 pure logic: login hint scanner and launch settings assembly", () => {
  test("LoginHintScanner strips ANSI, handles split chunks, pairs URL + device code, and deduplicates", () => {
    expect(stripAnsi("\u001b[1;34mOpen\u001b[0m \u001b]8;;https://a.test\u0007link\u001b]8;;\u0007")).toBe("Open link");

    const scanner = new LoginHintScanner();
    expect(scanner.feed("\u001b[32m1. Visit https://auth.openai.com/co")).toEqual([]);
    expect(scanner.feed("dex/device\u001b[0m\r\n")).toEqual([{ kind: "url", url: "https://auth.openai.com/codex/device" }]);
    expect(scanner.feed("2. Enter this one-time code: \u001b[1mWDJB-MJHT\u001b[0m\r\n")).toEqual([{ kind: "device_code", url: "https://auth.openai.com/codex/device", code: "WDJB-MJHT" }]);
    // Repeated screen redraw emits nothing.
    expect(scanner.feed("1. Visit https://auth.openai.com/codex/device\r\n2. Enter this one-time code: WDJB-MJHT\r\n")).toEqual([]);
    // Loopback callback & dates ignored; Chinese prompt detected.
    expect(scanner.feed("Listening on https://localhost:1455/callback on 2026-1207\r\n设备码：COVE-4829\r\n")).toEqual([
      { kind: "device_code", url: "https://auth.openai.com/codex/device", code: "COVE-4829" },
    ]);
    // Single line carrying both URL and code emits one combined device_code hint.
    const single = new LoginHintScanner();
    expect(single.feed("Open https://auth.example.test/device and enter code ABCD-5678\n")).toEqual([{ kind: "device_code", url: "https://auth.example.test/device", code: "ABCD-5678" }]);
  });

  test("assembleLaunchArgs merges caller-supplied inline settings with service settings_file, and redacts keys", () => {
    const inlineSettings = { hooks: { SessionStart: [{ hooks: [{ type: "command", command: "curl ..." }] }], Stop: [{ hooks: [{ type: "http", url: "https://example.invalid/user-hook" }] }] } };
    const serviceSettings = {
      env: {
        ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
        ANTHROPIC_AUTH_TOKEN: "sk-secret-value-never-log",
        ANTHROPIC_API_KEY: "",
        ANTHROPIC_MODEL: "deepseek-chat",
      },
      hooks: { Stop: [{ hooks: [{ type: "http", url: "http://custom.local/stop" }] }] },
    };

    const assembled = assembleLaunchArgs({
      specArgs: ["--settings", JSON.stringify(inlineSettings), "--resume", "11111111-1111-4111-8111-111111111111", "--model", "claude-sonnet-4-6"],
      settingsFlag: "--settings",
      settingsPath: "/home/u/.cove/node/launch/s1.json",
      settingsFile: serviceSettings,
      stagedDir: "/home/u/.cove/node/staged/s1",
      extraArgs: ["--model", "deepseek-chat"],
      overrideFlags: ["--model"],
      adapterMergeSettings: mergeLaunchSettings,
    });

    expect(assembled.ok).toBe(true);
    if (!assembled.ok) return;
    expect(assembled.args.filter((a) => a === "--settings")).toHaveLength(1);
    expect(assembled.args).toContain("/home/u/.cove/node/launch/s1.json");
    expect(assembled.args).toContain("--resume");
    expect(assembled.args).not.toContain("--add-dir");
    expect(assembled.mergedSettings?.permissions).toEqual({ additionalDirectories: ["/home/u/.cove/node/staged/s1"] });
    expect(assembled.args).toContain("--model");
    expect(assembled.args).toContain("deepseek-chat");
    expect(assembled.args).not.toContain("claude-sonnet-4-6");
    expect(assembled.mergedSettings?.env).toEqual(serviceSettings.env);
    const mergedHooks = assembled.mergedSettings?.hooks as Record<string, unknown[]> | undefined;
    expect(mergedHooks?.SessionStart).toHaveLength(1);
    expect(mergedHooks?.Stop).toHaveLength(2);

    let customMergerCalls = 0;
    const viaEquals = assembleLaunchArgs({
      specArgs: [`--settings=${JSON.stringify({ env: { A: "1" }, hooks: { Stop: [] } })}`, "--verbose"],
      settingsFlag: "--settings",
      settingsPath: "/tmp/s2.json",
      settingsFile: { env: { B: "2" } },
      mergeSettings: (base, extra) => {
        customMergerCalls += 1;
        return mergeSettingsObjects(base, extra);
      },
    });
    expect(viaEquals.ok).toBe(true);
    if (!viaEquals.ok) return;
    expect(customMergerCalls).toBe(2);
    expect(viaEquals.args).toEqual(["--settings", "/tmp/s2.json", "--verbose"]);
    expect(viaEquals.mergedSettings).toEqual({ env: { A: "1", B: "2" }, hooks: { Stop: [] } });

    const keyNames = extractLoggableLaunchKeyNames({ COVE_KEY: "sk-never" }, serviceSettings);
    expect(keyNames).toEqual({
      env_keys: ["COVE_KEY"],
      settings_env_keys: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL"],
    });
    expect(JSON.stringify(keyNames)).not.toContain("sk-");
  });
});

describe("B6 agent/setup temporary terminals over NodeRuntime", () => {
  test("validates errors, runs install/login in a temporary terminal, emits login_hint, auto-closes & forgets, and re-probes agents", async () => {
    let claudeInstalled = false;
    let claudeLoggedIn = false;
    const harness = await createB6Harness({
      runner: {
        async exec(program, args): Promise<CommandResult> {
          if (program === "claude" && args[0] === "--version") {
            return claudeInstalled ? { exitCode: 0, stdout: "2.1.336\n", stderr: "", notFound: false } : { exitCode: 127, stdout: "", stderr: "", notFound: true };
          }
          if (program === "claude" && args[0] === "auth" && args[1] === "status") {
            return claudeLoggedIn ? { exitCode: 0, stdout: "Logged in (subscription)\n", stderr: "", notFound: false } : { exitCode: 1, stdout: "Not logged in\n", stderr: "", notFound: false };
          }
          return { exitCode: 127, stdout: "", stderr: "", notFound: true };
        },
      },
    });

    const bridgeClient = await harness.startAndConnect();
    const callSetup = async (id: string, params: Record<string, unknown>) => {
      const replyPromise = harness.waitForNextHub((m) => m.type === "op_call_result" && m.id === id);
      harness.sendControl({ type: "op_call", id, op: "agent/setup", params });
      const reply = await replyPromise;
      if (reply.type !== "op_call_result") throw new Error("unexpected");
      return reply;
    };

    // 1. Validation errors match ops/errors.ts. A kind this node does not know (from a newer hub) is refused, not guessed at.
    expect(await callSetup("op-1", { kind: "install", agent: "nonexistent" })).toMatchObject({ ok: false, error: { name: "not_found" } });
    expect(await callSetup("op-1b", { kind: "uninstall", agent: "claude-code" })).toMatchObject({ ok: false, error: { name: "invalid_params" } });
    expect(await callSetup("op-2", { kind: "install", agent: "shell" })).toMatchObject({ ok: false, error: { name: "not_installable" } });
    expect(await callSetup("op-2b", { kind: "update", agent: "claude-code" })).toMatchObject({ ok: false, error: { name: "not_installed" } });
    expect(await callSetup("op-3", { kind: "login", agent: "shell" })).toMatchObject({ ok: false, error: { name: "login_not_supported" } });
    expect(await callSetup("op-4", { kind: "login", agent: "claude-code" })).toMatchObject({ ok: false, error: { name: "not_installed" } });

    // 2. Start `agent/install` -> reuses a terminal without ABP_SESSION_ID, supports terminal/attach, reports `setup`.
    const installRes = await callSetup("op-5", { kind: "install", agent: "claude-code" });
    expect(installRes.ok).toBe(true);
    if (!installRes.ok) return;
    const installSession = (installRes.result as { session: string }).session;
    expect(harness.runtime.setup.isSetupSession(installSession)).toBe(true);
    expect(harness.spawnedReqs[0]?.program).toBe("/bin/sh");
    expect(harness.spawnedReqs[0]?.env.ABP_SESSION_ID).toBeUndefined();
    expect(await callSetup("op-6", { kind: "install", agent: "claude-code" })).toMatchObject({ ok: false, error: { name: "setup_in_progress", session: installSession } });
    expect((await bridgeClient.call("terminal/attach", { session: installSession })).error).toBeUndefined();

    const duringInstall = harness.hubRx.filter((m): m is Extract<NodeToHub, { type: "agents_probed" }> => m.type === "agents_probed").at(-1);
    expect(duringInstall?.agents.find((a) => a.agent === "claude-code")?.setup).toEqual({ kind: "install", session: installSession });

    // Exit auto-closes & forgets temp terminal and re-probes installed version.
    claudeInstalled = true;
    const afterInstall = harness.waitForNextHub(
      (m) => m.type === "agents_probed" && m.agents.some((a) => a.agent === "claude-code" && a.installed && a.version === "2.1.336" && a.setup === undefined),
    );
    harness.ptys.get(installSession)?.exit(0);
    await afterInstall;
    expect(harness.runtime.setup.isSetupSession(installSession)).toBe(false);
    expect(harness.runtime.bridge.engine.sessions()).not.toContain(installSession);

    // 3. `agent/login` emits `login_hint` (url + device_code), auto-closes on exit, re-probes `ok`, refreshes lifecycle.
    const loginRes = await callSetup("op-7", { kind: "login", agent: "claude-code" });
    expect(loginRes.ok).toBe(true);
    if (!loginRes.ok) return;
    const loginSession = (loginRes.result as { session: string }).session;
    expect(harness.spawnedReqs[1]?.program).toBe("claude");
    expect(harness.spawnedReqs[1]?.args).toEqual(["auth", "login"]);

    const urlHintP = harness.waitForNextHub((m) => m.type === "login_hint" && m.session === loginSession && m.kind === "url");
    const codeHintP = harness.waitForNextHub((m) => m.type === "login_hint" && m.session === loginSession && m.kind === "device_code");
    harness.ptys.get(loginSession)?.emit("\u001b[36mOpen https://claude.ai/oauth/device\u001b[0m\r\n");
    harness.ptys.get(loginSession)?.emit("Enter device code: CLAU-9921\r\n");
    expect(await urlHintP).toMatchObject({ type: "login_hint", session: loginSession, kind: "url", url: "https://claude.ai/oauth/device" });
    expect(await codeHintP).toMatchObject({ type: "login_hint", session: loginSession, kind: "device_code", url: "https://claude.ai/oauth/device", code: "CLAU-9921" });

    claudeLoggedIn = true;
    const afterLogin = harness.waitForNextHub((m) => m.type === "agents_probed" && m.agents.some((a) => a.agent === "claude-code" && a.login.state === "ok" && a.setup === undefined));
    harness.ptys.get(loginSession)?.exit(0);
    await afterLogin;
    expect(harness.runtime.bridge.engine.sessions()).not.toContain(loginSession);
    expect(harness.runtime.agents.lifecycleAgents().find((a) => a.id === "claude-code")?.unavailable).toBeUndefined();

    // 4. Early cancel via `session/close { mode: "terminate" }` stops the terminal, forgets session, and clears setup.
    // It ends the program with a signal, and yet a stopped update is not reported as one that failed.
    const cancelRes = await callSetup("op-8", { kind: "update", agent: "claude-code" });
    expect(cancelRes.ok).toBe(true);
    if (!cancelRes.ok) return;
    const cancelSession = (cancelRes.result as { session: string }).session;
    const cleared = harness.waitForNextHub((m) => m.type === "agents_probed" && m.agents.some((a) => a.agent === "claude-code" && a.setup === undefined && a.failed_setup === undefined));
    expect((await bridgeClient.call("session/close", { session: cancelSession, mode: "terminate" })).error).toBeUndefined();
    await cleared;
    expect(harness.ptys.get(cancelSession)?.signals).toContain("SIGTERM");
    expect(harness.runtime.bridge.engine.sessions()).not.toContain(cancelSession);

    await harness.cleanup();
  });
});

describe("B6 service launch params hygiene & session/switch_service node lifecycle", () => {
  test("Claude Code & Codex service launch, zero secret leaks, switch_service with --resume, subscription revert, and failure rollback", async () => {
    const SECRET_A = "sk-deepseek-ALPHA-9999";
    const SECRET_B = "sk-openrouter-BETA-8888";
    const SECRET_CODEX_A = "sk-codex-A-7777";
    const SECRET_CODEX_B = "sk-codex-B-6666";

    const launchTable: Record<string, ReturnType<LaunchParamsStub>> = {
      "launch-a": {
        ok: true,
        result: {
          subdir: "packages/api",
          env: {},
          settings_file: {
            env: {
              ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
              ANTHROPIC_AUTH_TOKEN: SECRET_A,
              ANTHROPIC_API_KEY: "",
              ANTHROPIC_MODEL: "deepseek-chat",
            },
          },
        },
      },
      "launch-b-ok": {
        ok: true,
        result: {
          env: {},
          settings_file: {
            env: {
              ANTHROPIC_BASE_URL: "https://openrouter.ai/api/v1",
              ANTHROPIC_AUTH_TOKEN: SECRET_B,
              ANTHROPIC_API_KEY: "",
              ANTHROPIC_MODEL: "anthropic/claude-sonnet-4",
            },
          },
        },
      },
      "launch-b-crash": {
        ok: true,
        result: { env: {}, settings_file: { env: { ANTHROPIC_BASE_URL: "https://broken.example/api", ANTHROPIC_AUTH_TOKEN: "sk-broken-bad-key", ANTHROPIC_API_KEY: "" } } },
      },
      "launch-b-removed": { ok: false, error: { name: "service_removed", retryable: false, message: "service was removed" } },
      "launch-sub": { ok: true, result: { env: {} } },
      "launch-codex-a": {
        ok: true,
        result: {
          subdir: "packages/api",
          env: { COVE_SVC_KEY: SECRET_CODEX_A },
          scrub: [...TOML_PROFILE.scrub, "COVE_SVC_KEY"],
          model_catalog: { models: [{ slug: "gpt-5-a", context_window: 65536, input_modalities: ["text", "image"] }] },
          args: ["-c", "model_provider=cove_a", "-c", "model_providers.cove_a.base_url=https://a.example/v1", "-c", "model_providers.cove_a.env_key=COVE_SVC_KEY", "-m", "gpt-5-a"],
        },
      },
      "launch-codex-b": {
        ok: true,
        result: {
          env: { COVE_SVC_KEY: SECRET_CODEX_B },
          scrub: [...TOML_PROFILE.scrub, "COVE_SVC_KEY"],
          model_catalog: { models: [{ slug: "gpt-5-b", context_window: 65536, input_modalities: ["text", "image"] }] },
          args: ["-c", "model_provider=cove_b", "-c", "model_providers.cove_b.base_url=https://b.example/v1", "-c", "model_providers.cove_b.env_key=COVE_SVC_KEY", "-m", "gpt-5-b"],
        },
      },
    };

    let staleSettings = "";
    let staleEnvFile = "";
    const harness = await createB6Harness({
      runner: {
        async exec(program, args): Promise<CommandResult> {
          if (program === "claude" && args[0] === "--version") return { exitCode: 0, stdout: "2.1.336\n", stderr: "", notFound: false };
          if (program === "claude" && args[0] === "auth") return { exitCode: 0, stdout: "Logged in\n", stderr: "", notFound: false };
          if (program === "codex" && args[0] === "--version") return { exitCode: 0, stdout: "0.167.0\n", stderr: "", notFound: false };
          if (program === "codex" && args[0] === "login") return { exitCode: 0, stdout: "Logged in\n", stderr: "", notFound: false };
          return { exitCode: 127, stdout: "", stderr: "", notFound: true };
        },
      },
      launchParams: (id) => (id && launchTable[id] ? launchTable[id] : { ok: true, result: { env: {} } }),
      seedFiles: (paths) => {
        mkdirSync(paths.launchDir, { recursive: true });
        staleSettings = paths.launchSettingsFile("dead-session-1");
        staleEnvFile = paths.launchEnvFile("dead-session-1");
        writeFileSync(staleSettings, '{"env":{"SECRET":"old"}}', { mode: 0o600 });
        writeFileSync(staleEnvFile, '{"env":{"SECRET":"old"}}', { mode: 0o600 });
      },
    });

    const repoDir = join(harness.homeDir, "my-repo");
    const subdirPath = join(repoDir, "packages", "api");
    mkdirSync(subdirPath, { recursive: true });
    await harness.runtime.repos.register(repoDir, "added", "ws-repo-1");
    const bridgeClient = await harness.startAndConnect();

    // Startup purged stale 0600 settings and env files!
    expect(existsSync(staleSettings)).toBe(false);
    expect(existsSync(staleEnvFile)).toBe(false);

    const waitPresence = (sid: string, target: "live" | "exited"): Promise<void> =>
      new Promise((resolve) => {
        if (harness.runtime.bridge.engine.session(sid)?.state.presence === target) {
          resolve();
          return;
        }
        const unsub = harness.runtime.bridge.onOutput(() => {
          if (harness.runtime.bridge.engine.session(sid)?.state.presence === target) {
            unsub();
            resolve();
          }
        });
      });

    const closeAndWaitExited = async (sid: string) => {
      const pty = harness.ptys.get(sid);
      const exited = waitPresence(sid, "exited");
      expect((await bridgeClient.call("session/close", { session: sid, mode: "terminate" })).error).toBeUndefined();
      pty?.exit(0);
      await exited;
      expect(harness.runtime.bridge.engine.session(sid)?.archived_at).toBeUndefined();
      expect(harness.runtime.bridge.engine.session(sid)?.resumable).toBe(true);
    };

    const COVE_EXT = "_cove";
    const coveExt = (data: Record<string, unknown>) => ({ [COVE_EXT]: data });

    // 1. Create Claude Code session on Service A in `ws-repo-1` + `packages/api`.
    const createRes = await bridgeClient.call("session/create", {
      agent: "claude-code",
      workspace: "ws-repo-1",
      idempotency_key: "req-c1",
      ext: coveExt({ launch: "launch-a", service: "svc-a" }),
    });
    expect(createRes.error).toBeUndefined();
    const sessionId = (createRes.result as { session: { id: string } }).session.id;
    await waitPresence(sessionId, "live");
    const settingsPath = harness.paths.launchSettingsFile(sessionId);

    expect(existsSync(settingsPath)).toBe(true);
    if (posixHost) expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
    const settingsA = SettingsFileSchema.parse(JSON.parse(readFileSync(settingsPath, "utf8")));
    expect(settingsA.env?.ANTHROPIC_AUTH_TOKEN).toBe(SECRET_A);
    expect(settingsA.env?.ANTHROPIC_API_KEY).toBe("");
    expect(settingsA.env).not.toHaveProperty("CLAUDE_CODE_SUBPROCESS_ENV_SCRUB");
    expect(settingsA.hooks).toBeUndefined();
    expect(harness.spawnedReqs[0]?.cwd).toBe(subdirPath);
    expect(harness.spawnedReqs[0]?.args.join(" ")).not.toContain(SECRET_A);

    const nativeUuid = "22222222-2222-4222-8222-222222222222";
    await harness.runtime.bridge.sessionFacts(sessionId, { native_id: nativeUuid });

    // 2. Switch Service A -> B: old 0600 file deleted before exited, new launch uses `--resume <uuid>` in SAME subdir!
    await closeAndWaitExited(sessionId);
    expect(existsSync(settingsPath)).toBe(false);

    const switchOk = await bridgeClient.call("session/resume", {
      session: sessionId,
      idempotency_key: "sw-1",
      ext: coveExt({ launch: "launch-b-ok", service: "svc-b" }),
    });
    expect(switchOk.error).toBeUndefined();
    expect(harness.runtime.bridge.engine.session(sessionId)?.state.presence).toBe("live");
    const spawnB = harness.spawnedReqs.at(-1);
    expect(spawnB?.cwd).toBe(subdirPath);
    expect(spawnB?.args).toContain("--resume");
    expect(spawnB?.args).toContain(nativeUuid);
    const settingsB = SettingsFileSchema.parse(JSON.parse(readFileSync(settingsPath, "utf8")));
    expect(settingsB.env?.ANTHROPIC_AUTH_TOKEN).toBe(SECRET_B);
    expect(settingsB.env?.ANTHROPIC_MODEL).toBe("anthropic/claude-sonnet-4");
    expect(settingsB.hooks).toBeUndefined();

    // 3. Switch failure (immediate exit on startup AND `service_removed`) -> cleans up failed settings & rolls back to A!
    await closeAndWaitExited(sessionId);
    harness.setCrashNextSpawn();
    expect((await bridgeClient.call("session/resume", { session: sessionId, idempotency_key: "sw-2-crash", ext: coveExt({ launch: "launch-b-crash" }) })).error).toBeDefined();
    expect(existsSync(settingsPath)).toBe(false);
    expect(harness.runtime.bridge.engine.session(sessionId)?.resumable).toBe(true);

    expect((await bridgeClient.call("session/resume", { session: sessionId, idempotency_key: "sw-2-removed", ext: coveExt({ launch: "launch-b-removed" }) })).error).toBeDefined();
    expect(harness.runtime.bridge.engine.session(sessionId)?.resumable).toBe(true);

    const rollbackA = await bridgeClient.call("session/resume", { session: sessionId, idempotency_key: "sw-2-rollback", ext: coveExt({ launch: "launch-a", service: "svc-a" }) });
    expect(rollbackA.error).toBeUndefined();
    expect(harness.runtime.bridge.engine.session(sessionId)?.state.presence).toBe("live");
    expect(harness.spawnedReqs.at(-1)?.cwd).toBe(subdirPath);
    expect(SettingsFileSchema.parse(JSON.parse(readFileSync(settingsPath, "utf8"))).env?.ANTHROPIC_AUTH_TOKEN).toBe(SECRET_A);

    // 4. Switch from Service A back to Subscription -> removes 0600 file, loads global hooks with the subscription.
    await closeAndWaitExited(sessionId);
    expect((await bridgeClient.call("session/resume", { session: sessionId, idempotency_key: "sw-3-sub", ext: coveExt({ launch: "launch-sub" }) })).error).toBeUndefined();
    expect(existsSync(settingsPath)).toBe(false);
    const spawnSub = harness.spawnedReqs.at(-1);
    expect(spawnSub?.cwd).toBe(subdirPath);
    const subscriptionSettings = { permissions: { additionalDirectories: [harness.paths.stagedSessionDir(sessionId)] } };
    expect(spawnSub?.args).toEqual(["--resume", nativeUuid, "--settings", JSON.stringify(subscriptionSettings)]);

    // 5. Codex third-party launch & service switch: `-c` provider args, key ONLY in PTY env, preserved subdir!
    const codexCreate = await bridgeClient.call("session/create", {
      agent: "codex",
      workspace: "ws-repo-1",
      idempotency_key: "req-codex-1",
      config: { mode: "full-access" },
      ext: coveExt({ launch: "launch-codex-a", service: "svc-codex-a" }),
    });
    expect(codexCreate.error).toBeUndefined();
    const codexSid = (codexCreate.result as { session: { id: string } }).session.id;
    await waitPresence(codexSid, "live");
    const codexSpawnA = harness.spawnedReqs.at(-1);
    expect(codexSpawnA?.cwd).toBe(subdirPath);
    if (!codexSpawnA) throw new Error("No Codex launch");
    const catalogFile = harness.paths.launchCatalogFile(codexSid);
    expect(codexSpawnA.program).toBe(join(harness.homeDir, "cove"));
    expect(codexSpawnA.env.COVE_SVC_KEY).toBeUndefined();
    expect(codexSpawnA.args).toContain("model_catalog_json=" + JSON.stringify(catalogFile));
    if (posixHost) expect(statSync(catalogFile).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(catalogFile, "utf8")).models).toEqual([{ slug: "gpt-5-a", context_window: 65536, input_modalities: ["text", "image"] }]);
    if (posixHost) expect(statSync(harness.paths.launchEnvFile(codexSid)).mode & 0o777).toBe(0o600);
    const errors: string[] = [];
    let finalEnv: Readonly<Record<string, string>> | undefined;
    await runExecCommand(
      codexSpawnA.args,
      { OPENAI_API_KEY: "inherited", OPENAI_BASE_URL: "https://wrong.invalid", COVE_SVC_KEY: "old", KEEP_OPTION: "yes" },
      {
        exec: (_program, _args, env) => {
          finalEnv = env;
          throw new Error(SECRET_CODEX_A);
        },
        writeErr: (line) => errors.push(line),
      },
    );
    expect(finalEnv).toEqual({ COVE_SVC_KEY: SECRET_CODEX_A, KEEP_OPTION: "yes" });
    expect(errors.join("")).not.toContain(SECRET_CODEX_A);
    expect(codexSpawnA?.args).toContain("model_provider=cove_a");
    expect(codexSpawnA?.args.join(" ")).not.toContain(SECRET_CODEX_A);
    expect(existsSync(harness.paths.launchSettingsFile(codexSid))).toBe(false);

    await harness.runtime.bridge.sessionFacts(codexSid, { native_id: "thread-codex-01" });
    await closeAndWaitExited(codexSid);
    expect(existsSync(catalogFile)).toBe(false);
    expect(existsSync(harness.paths.launchEnvFile(codexSid))).toBe(false);
    expect((await bridgeClient.call("session/resume", { session: codexSid, idempotency_key: "sw-codex-b", ext: coveExt({ launch: "launch-codex-b" }) })).error).toBeUndefined();
    const codexSpawnB = harness.spawnedReqs.at(-1);
    expect(codexSpawnB?.cwd).toBe(subdirPath);
    expect(codexSpawnB?.args.slice(codexSpawnB.args.indexOf("resume"), codexSpawnB.args.indexOf("resume") + 2)).toEqual(["resume", "thread-codex-01"]);
    expect(codexSpawnB?.args).toContain("model_provider=cove_b");
    expect(codexSpawnB?.args).toContain("gpt-5-b");
    const approval = codexSpawnB?.args.indexOf("-a") ?? -1;
    expect(codexSpawnB?.args.slice(approval, approval + 4)).toEqual(["-a", "never", "-s", "danger-full-access"]);
    expect(codexSpawnB?.env.COVE_SVC_KEY).toBeUndefined();
    expect(JSON.parse(readFileSync(harness.paths.launchEnvFile(codexSid), "utf8")).env.COVE_SVC_KEY).toBe(SECRET_CODEX_B);
    expect(codexSpawnB?.args.join(" ")).not.toContain(SECRET_CODEX_B);

    // 6. Secret hygiene audit: keys stay out of logs and terminal records.
    const serializedLogs = JSON.stringify(harness.logs);
    const persistedRegistry = existsSync(harness.paths.terminalsFile) ? readFileSync(harness.paths.terminalsFile, "utf8") : "";
    for (const secret of [SECRET_A, SECRET_B, SECRET_CODEX_A, SECRET_CODEX_B, "sk-broken-bad-key"]) {
      expect(serializedLogs).not.toContain(secret);
      expect(persistedRegistry).not.toContain(secret);
    }

    await harness.cleanup();
  });
});
