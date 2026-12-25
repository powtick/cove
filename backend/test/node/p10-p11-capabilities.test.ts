// End-to-end node tests for ABP P10 (Bridge.updateCapabilities -> hosts/changed on probe/install/login)
// and ABP P11 (bridge.lifecycle@1 external_auth bypassing auth_required when hub supplies third-party credentials).
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import agy from "@agent-bridge/adapter-agy";
import claudeCode from "@agent-bridge/adapter-claude-code";
import codex from "@agent-bridge/adapter-codex";
import shell from "@agent-bridge/adapter-shell";
import { ClientEngine, type ClientOutput } from "@agent-bridge/client";
import { type HostInfo, type JsonObject, type JsonValue, utf8Encode } from "@agent-bridge/protocol";
import * as z from "zod";

import { NodeRuntime } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import type { WsConnection } from "../../src/platform/socket.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import { posixHost } from "../support/platform.js";
import { createFakeWsPair, FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer } from "./helpers.js";
import { type FakeProgram, type FakeProgramExit, type FakeStartRequest, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-p10-p11-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class FakePty implements FakeProgram {
  readonly pid: number;
  readonly #exitListeners = new Set<(exit: FakeProgramExit) => void>();
  #onData: ((bytes: Uint8Array) => void) | undefined;
  #exited = false;

  constructor(pid: number) {
    this.pid = pid;
  }

  exit(exitCode = 0): void {
    if (this.#exited) return;
    this.#exited = true;
    for (const listener of this.#exitListeners) listener({ exitCode });
  }

  write(): void {
    // No-op test double.
  }

  resize(): void {
    // No-op test double.
  }

  kill(): void {
    this.exit(0);
  }

  emit(text: string): void {
    this.#onData?.(utf8Encode(text));
  }

  onData(listener: (bytes: Uint8Array) => void): () => void {
    this.#onData = listener;
    return () => {
      this.#onData = undefined;
    };
  }

  onExit(listener: (exit: FakeProgramExit) => void): () => void {
    this.#exitListeners.add(listener);
    return () => {
      this.#exitListeners.delete(listener);
    };
  }

  close(): void {
    // No-op test double.
  }
}

const LifecycleCapSchema = z.object({
  agents: z.array(
    z.object({
      id: z.string(),
      version: z.string().optional(),
      external_auth: z.boolean().optional(),
      command: z.boolean().optional(),
      unavailable: z.object({ reasons: z.array(z.string()) }).optional(),
    }),
  ),
});

function readLifecycleAgents(capabilities: Record<string, unknown> | undefined) {
  const raw = capabilities?.["bridge.lifecycle@1"];
  return LifecycleCapSchema.parse(raw).agents;
}

interface RpcOutcome {
  readonly result?: JsonValue;
  readonly error?: { readonly code: number; readonly message: string; readonly data?: JsonValue };
}

class TrackingBridgeClient {
  readonly #ws: WsConnection;
  readonly #engine: ClientEngine;
  readonly #pending = new Map<string, (outcome: RpcOutcome) => void>();
  readonly hostChanges: HostInfo[] = [];
  readonly #hostChangeWaiters: { predicate: (host: HostInfo) => boolean; resolve: (host: HostInfo) => void }[] = [];

  constructor(ws: WsConnection, nowMs: number) {
    this.#ws = ws;
    this.#engine = new ClientEngine({ capabilities: {} });
    this.#engine.tick(nowMs);
    ws.onBinary((bytes) => this.#dispatch(this.#engine.onBytes(bytes)));
  }

  get initializedCapabilities(): Record<string, unknown> | undefined {
    return this.#engine.initialized?.capabilities;
  }

  waitForHostChange(predicate: (host: HostInfo) => boolean): Promise<HostInfo> {
    return new Promise((resolve) => {
      this.#hostChangeWaiters.push({ predicate, resolve });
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
      } else if (out.type === "host_changed") {
        this.hostChanges.push(out.host);
        for (let i = this.#hostChangeWaiters.length - 1; i >= 0; i -= 1) {
          if (this.#hostChangeWaiters[i]?.predicate(out.host)) {
            const [w] = this.#hostChangeWaiters.splice(i, 1);
            w?.resolve(out.host);
          }
        }
      }
    }
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<RpcOutcome> {
    const outputs = this.#engine.request(method, params as JsonObject);
    const sent = outputs.find((o): o is Extract<ClientOutput, { type: "send" }> => o.type === "send" && o.request !== undefined);
    if (!sent) throw new Error(`no request frame emitted for ${method}`);
    const reply = new Promise<RpcOutcome>((resolve) => {
      this.#pending.set(String(sent.request), resolve);
    });
    this.#dispatch(outputs);
    return reply;
  }

  async initialize(): Promise<void> {
    const outputs = this.#engine.initialize({ name: "test-hub", version: "0.1.0" });
    const sent = outputs.find((o): o is Extract<ClientOutput, { type: "send" }> => o.type === "send" && o.request !== undefined);
    if (!sent) throw new Error("initialize emitted no frame");
    const reply = new Promise<RpcOutcome>((resolve) => {
      this.#pending.set(String(sent.request), resolve);
    });
    this.#dispatch(outputs);
    expect((await reply).error).toBeUndefined();
  }
}

const STATIC_STATS: SystemStatsReader = {
  async read(): Promise<RawSystemSnapshot> {
    return { cpuCores: [{ busy: 1, total: 10 }], load: [0, 0, 0], memoryUsedBytes: 10, memoryTotalBytes: 100, disk: { usedBytes: 10, totalBytes: 100, freeBytes: 90 }, uptimeSeconds: 1 };
  },
};

const COVE_EXT_KEY = "_cove";

async function createHarness(options: {
  readonly runner: CommandRunner;
  readonly onSpawn?: (program: FakePty) => void;
  readonly launchParams?: (launchId: string | undefined) => Record<string, unknown>;
}) {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const homeDir = makeTempDir();
  const nodeDir = join(homeDir, ".cove", "node");
  const paths = createNodePaths(nodeDir);

  await new IdentityStore(paths.identityFile).save({
    format: 1,
    device_id: "dev-p10",
    host_id: "host-p10",
    credential: "cred-p10",
    hub: { id: "hub-1", addrs: ["127.0.0.1:47600"], fingerprint: "fp-1" },
  });

  const unixTransport = new FakeUnixTransport();
  const spawnedReqs: FakeStartRequest[] = [];
  const ptys = new Map<string, FakePty>();
  const daemon = new FakeTerminalDaemon({
    spawn: (request) => {
      spawnedReqs.push(request);
      const pty = new FakePty(8000 + spawnedReqs.length);
      if (request.session !== undefined) ptys.set(request.session, pty);
      if (options.onSpawn) queueMicrotask(() => options.onSpawn?.(pty));
      return pty;
    },
  });

  let controlServer: WsConnection | undefined;
  let bridgeClient: TrackingBridgeClient | undefined;
  let resolveBridgeReady: (() => void) | undefined;
  const bridgeReady = new Promise<void>((resolve) => {
    resolveBridgeReady = resolve;
  });
  const waiters: { predicate: (m: NodeToHub) => boolean; resolve: (m: NodeToHub) => void }[] = [];
  const waitForNextHub = (predicate: (m: NodeToHub) => boolean): Promise<NodeToHub> =>
    new Promise((resolve) => {
      waiters.push({ predicate, resolve });
    });

  const dialer = new FakeWsDialer((opts) => {
    const pair = createFakeWsPair(opts);
    const pathname = new URL(opts.url).pathname;
    if (pathname === "/node") {
      controlServer = pair.server;
      pair.server.onText((text) => {
        const msg = NodeToHubSchema.parse(JSON.parse(text));
        for (let i = waiters.length - 1; i >= 0; i -= 1) {
          if (waiters[i]?.predicate(msg)) {
            const [w] = waiters.splice(i, 1);
            w?.resolve(msg);
          }
        }
        if (msg.type === "hello") {
          pair.server.sendText(
            JSON.stringify({
              type: "welcome",
              protocol: 1,
              device_id: "dev-p10",
              device_name: "Fixture node",
              host_id: "host-p10",
              hub_version: "0.1.0",
              addrs: ["127.0.0.1:47600"],
              resources_interval_s: 60,
            }),
          );
          pair.server.sendText(JSON.stringify({ type: "link_open", link: "bridge-1", kind: "bridge" }));
        } else if (msg.type === "launch_params") {
          const result = options.launchParams?.(msg.launch_id) ?? { env: {} };
          pair.server.sendText(JSON.stringify({ type: "launch_params_result", id: msg.id, ok: true, result }));
        }
      });
    } else if (pathname === "/node/link/bridge-1") {
      bridgeClient = new TrackingBridgeClient(pair.server, clock.now());
      queueMicrotask(() => {
        queueMicrotask(() => resolveBridgeReady?.());
      });
    }
    return pair.client;
  });

  const runtime = await NodeRuntime.create({
    nodeDir,
    homeDir,
    nodeVersion: "0.1.0",
    clock,
    scheduler,
    terminalHost: new FakeTerminalHost(daemon),
    adapters: [claudeCode, codex, agy, shell],
    wsDialer: dialer,
    unixTransport,
    commandRunner: options.runner,
    statsReader: STATIC_STATS,
  });

  await runtime.start();
  await bridgeReady;
  await Promise.resolve();
  if (!bridgeClient) throw new Error("bridge client not opened");
  await bridgeClient.initialize();

  const callSetup = async (id: string, params: Record<string, unknown>) => {
    const replyP = waitForNextHub((m) => m.type === "op_call_result" && m.id === id);
    controlServer?.sendText(JSON.stringify({ type: "op_call", id, op: "agent/setup", params }));
    const reply = await replyP;
    if (reply.type !== "op_call_result") throw new Error("expected op_call_result");
    return reply;
  };

  const cleanup = async () => {
    await runtime.stop({ detachTerminals: false });
  };

  /** The launch files are removed first, on the real disk, so microtasks alone do not reach the exit. */
  const exited = async (session: string) => {
    while (runtime.bridge.engine.session(session)?.state.presence !== "exited") await new Promise<void>((resolve) => setImmediate(resolve));
  };

  return { runtime, paths, bridgeClient, spawnedReqs, ptys, callSetup, cleanup, exited };
}

describe("node P10 (updateCapabilities -> hosts/changed) and P11 (external_auth)", () => {
  test("advertises external_auth on supported agents, updates bridge capabilities on install/login/probe, and bypasses auth_required for third-party launches", async () => {
    let claudeInstalled = false;
    let claudeLoggedIn = false;
    let codexInstalled = false;
    let agyInstalled = true;

    const runner: CommandRunner = {
      async exec(program, args): Promise<CommandResult> {
        if (program === "claude" && args[0] === "--version") {
          return claudeInstalled ? { exitCode: 0, stdout: "2.1.336\n", stderr: "", notFound: false } : { exitCode: 127, stdout: "", stderr: "", notFound: true };
        }
        if (program === "claude" && args[0] === "auth" && args[1] === "status") {
          return claudeLoggedIn ? { exitCode: 0, stdout: "Logged in\n", stderr: "", notFound: false } : { exitCode: 1, stdout: "Not logged in\n", stderr: "", notFound: false };
        }
        if (program === "codex" && args[0] === "--version") {
          return codexInstalled ? { exitCode: 0, stdout: "0.174.0\n", stderr: "", notFound: false } : { exitCode: 127, stdout: "", stderr: "", notFound: true };
        }
        if (program === "codex" && args[0] === "login" && args[1] === "status") {
          return { exitCode: 1, stdout: "Not logged in\n", stderr: "", notFound: false };
        }
        if (program === "agy" && args[0] === "--version") {
          return agyInstalled ? { exitCode: 0, stdout: "1.0.0\n", stderr: "", notFound: false } : { exitCode: 127, stdout: "", stderr: "", notFound: true };
        }
        return { exitCode: 127, stdout: "", stderr: "", notFound: true };
      },
    };

    const harness = await createHarness({
      runner,
      launchParams: (launchId) => {
        if (launchId === "launch-third-party") {
          return {
            env: {},
            settings_file: {
              env: {
                ANTHROPIC_BASE_URL: "https://api.deepseek.com/anthropic",
                ANTHROPIC_AUTH_TOKEN: "fixture-ext-auth-key",
                ANTHROPIC_API_KEY: "",
              },
            },
          };
        }
        return { env: {} };
      },
    });

    try {
      // 1. Initial capabilities: claude-code & codex advertise external_auth: true; agy & shell do not.
      const initAgents = readLifecycleAgents(harness.bridgeClient.initializedCapabilities);
      expect(initAgents.find((a) => a.id === "claude-code")).toEqual({ id: "claude-code", unavailable: { reasons: ["not_installed"] }, external_auth: true });
      expect(initAgents.find((a) => a.id === "codex")).toEqual({ id: "codex", unavailable: { reasons: ["not_installed"] }, external_auth: true });
      expect(initAgents.find((a) => a.id === "agy")?.external_auth).toBeUndefined();
      expect(initAgents.find((a) => a.id === "shell")?.external_auth).toBeUndefined();

      // Still refused when not_installed even with external_auth: true; agy rejects external_auth with invalid_params.
      expect((await harness.bridgeClient.call("session/create", { agent: "claude-code", idempotency_key: "k-not-installed", external_auth: true })).error).toBeDefined();
      expect((await harness.bridgeClient.call("session/create", { agent: "agy", idempotency_key: "k-agy-ext", external_auth: true })).error?.code).toBe(-32602);

      // No-op probe pushes zero hosts/changed notifications.
      await harness.runtime.agents.probeNow();
      expect(harness.bridgeClient.hostChanges).toHaveLength(0);

      // 2. agent/install completes -> probeNow -> Bridge.updateCapabilities -> hosts/changed with auth_required + external_auth!
      const installRes = await harness.callSetup("op-install", { kind: "install", agent: "claude-code" });
      expect(installRes.ok).toBe(true);
      if (!installRes.ok) return;
      const installSession = z.object({ session: z.string() }).parse(installRes.result).session;
      claudeInstalled = true;
      const afterInstallHostP = harness.bridgeClient.waitForHostChange((h) => readLifecycleAgents(h.capabilities).some((a) => a.id === "claude-code" && a.version === "2.1.336"));
      harness.ptys.get(installSession)?.exit(0);
      const afterInstallHost = await afterInstallHostP;
      expect(readLifecycleAgents(afterInstallHost.capabilities).find((a) => a.id === "claude-code")).toEqual({
        id: "claude-code",
        version: "2.1.336",
        unavailable: { reasons: ["auth_required"] },
        external_auth: true,
      });

      // 3. P11: subscription create (no external_auth) still blocked by auth_required, while external_auth: true succeeds!
      const subBlocked = await harness.bridgeClient.call("session/create", { agent: "claude-code", idempotency_key: "k-sub-blocked" });
      expect(subBlocked.error).toBeDefined();

      const extCreate = await harness.bridgeClient.call("session/create", {
        agent: "claude-code",
        idempotency_key: "k-ext-ok",
        external_auth: true,
        ext: { [COVE_EXT_KEY]: { launch: "launch-third-party" } },
      });
      expect(extCreate.error).toBeUndefined();
      const extSession = z.object({ session: z.object({ id: z.string() }) }).parse(extCreate.result).session.id;
      await harness.runtime.bridge.idle();
      expect(harness.runtime.bridge.engine.session(extSession)?.state.presence).toBe("live");
      const settingsPath = harness.paths.launchSettingsFile(extSession);
      expect(existsSync(settingsPath)).toBe(true);
      if (posixHost) expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
      expect(readFileSync(settingsPath, "utf8")).toContain("fixture-ext-auth-key");

      // Without product credentials, the create reply reports the refusal rather than a starting session.
      const spawnsBefore = harness.spawnedReqs.length;
      const engine = harness.runtime.bridge.engine;
      const sessionsBefore = new Set(engine.sessions());
      const extNoCreds = await harness.bridgeClient.call("session/create", {
        agent: "claude-code",
        idempotency_key: "k-ext-empty",
        external_auth: true,
        ext: { [COVE_EXT_KEY]: { launch: "launch-empty" } },
      });
      expect(extNoCreds.result).toBeUndefined();
      expect(extNoCreds.error).toMatchObject({ message: "auth_required", data: { name: "launch_failed", retryable: true } });
      await harness.runtime.bridge.idle();
      expect(
        engine
          .sessions()
          .filter((session) => !sessionsBefore.has(session))
          .map((session) => engine.session(session)?.state.presence),
      ).toEqual(["exited"]);
      expect(harness.spawnedReqs.length).toBe(spawnsBefore);

      // 4. agent/login completes -> probeNow -> Bridge.updateCapabilities -> hosts/changed clears unavailable!
      const loginRes = await harness.callSetup("op-login", { kind: "login", agent: "claude-code" });
      expect(loginRes.ok).toBe(true);
      if (!loginRes.ok) return;
      const loginSession = z.object({ session: z.string() }).parse(loginRes.result).session;
      claudeLoggedIn = true;
      const afterLoginHostP = harness.bridgeClient.waitForHostChange((h) => readLifecycleAgents(h.capabilities).some((a) => a.id === "claude-code" && a.unavailable === undefined));
      harness.ptys.get(loginSession)?.exit(0);
      const afterLoginHost = await afterLoginHostP;
      expect(readLifecycleAgents(afterLoginHost.capabilities).find((a) => a.id === "claude-code")).toEqual({
        id: "claude-code",
        version: "2.1.336",
        external_auth: true,
      });

      // Subscription create now succeeds without external_auth!
      const subOk = await harness.bridgeClient.call("session/create", { agent: "claude-code", idempotency_key: "k-sub-ok" });
      expect(subOk.error).toBeUndefined();
      const subSession = z.object({ session: z.object({ id: z.string() }) }).parse(subOk.result).session.id;
      await harness.runtime.bridge.idle();
      expect(harness.runtime.bridge.engine.session(subSession)?.state.presence).toBe("live");

      // 5. Periodic probe discovering a new agent (codex) also pushes hosts/changed via P10.
      codexInstalled = true;
      const afterCodexP = harness.bridgeClient.waitForHostChange((h) => readLifecycleAgents(h.capabilities).some((a) => a.id === "codex" && a.version === "0.174.0"));
      await harness.runtime.agents.probeNow();
      const afterCodexHost = await afterCodexP;
      expect(readLifecycleAgents(afterCodexHost.capabilities).find((a) => a.id === "codex")).toEqual({
        id: "codex",
        version: "0.174.0",
        unavailable: { reasons: ["auth_required"] },
        external_auth: true,
      });

      // Uninstall agy -> probe updates capabilities cleanly too.
      agyInstalled = false;
      const afterAgyP = harness.bridgeClient.waitForHostChange((h) => readLifecycleAgents(h.capabilities).some((a) => a.id === "agy" && a.unavailable?.reasons.includes("not_installed")));
      await harness.runtime.agents.probeNow();
      await afterAgyP;
    } finally {
      await harness.cleanup();
    }
  });
});

describe("a shell session that runs one command", () => {
  const runner: CommandRunner = { exec: async () => ({ exitCode: 127, stdout: "", stderr: "", notFound: true }) };
  const create = async (harness: Awaited<ReturnType<typeof createHarness>>, command: string) => {
    const created = await harness.bridgeClient.call("session/create", { agent: "shell", idempotency_key: command, config: { command } });
    return z.object({ session: z.object({ id: z.string() }) }).parse(created.result).session.id;
  };

  test("ends with the command and keeps its exit code and last line", async () => {
    const harness = await createHarness({ runner });
    try {
      expect(readLifecycleAgents(harness.bridgeClient.initializedCapabilities).filter((agent) => agent.command)).toEqual([{ id: "shell", command: true }]);
      const session = await create(harness, "npm test");
      expect(harness.spawnedReqs.at(-1)?.args).toEqual(["-l", "-c", "npm test"]);
      const program = harness.ptys.get(session);
      program?.emit("running\r\n2 tests failed\r\n\r\n");
      const exited = harness.exited(session);
      program?.exit(3);
      await exited;
      expect(harness.runtime.bridge.engine.session(session)).toMatchObject({ state: { presence: "exited" }, exit: { code: 3, last_line: "2 tests failed" } });
    } finally {
      await harness.cleanup();
    }
  });

  test("is not a failed launch when the command is over before the node attached", async () => {
    const harness = await createHarness({
      runner,
      onSpawn: (program) => {
        program.emit("hi\r\n");
        program.exit(0);
      },
    });
    try {
      const session = await create(harness, "echo hi");
      await harness.exited(session);
      expect(harness.runtime.bridge.engine.session(session)).toMatchObject({ state: { presence: "exited" }, exit: { code: 0, last_line: "hi" } });
    } finally {
      await harness.cleanup();
    }
  });
});
