// End-to-end B2 acceptance test under fake clock covering the outbox and reattach criteria (docs/architecture/storage.md):
// 1. Hub stops -> sessions on node keep running & write to FileOutbox -> hub returns & backfills, trimming acked records.
// 2. On restart the node reattaches surviving terminals with the screen intact and recognizes their session ids.
// 3. Live resource subscription (`resources_rate` = 5s) -> switches to 5s; unsubscribed -> switches back to 60s.
// 4. Agent probe result changes -> `agents_probed` emitted only on change.
// 5. Hub reconnect `request_status` -> node answers from `requests.json` with `request_status_result`.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";
import { MemoryStore } from "@agent-bridge/conformance";
import { utf8Decode, utf8Encode } from "@agent-bridge/protocol";

import { NodeRuntime } from "../../src/node/runtime.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import type { WsConnection } from "../../src/platform/socket.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import { NODE_RECONNECT_INITIAL_MS, RESOURCES_INTERVAL_S, RESOURCES_LIVE_INTERVAL_S } from "../../src/shared/constants.js";
import { runDetached } from "../../src/shared/detached.js";
import { CliSocketResponseSchema } from "../../src/shared/schemas/cli-socket.js";
import { createFakeWsPair, FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer } from "./helpers.js";
import { type FakeProgram, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-b2-accept-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class LiveFakeProgram implements FakeProgram {
  readonly writes: Uint8Array[] = [];
  readonly #dataListeners = new Set<(bytes: Uint8Array) => void>();

  emit(text: string): void {
    const bytes = utf8Encode(text);
    for (const listener of this.#dataListeners) listener(bytes);
  }

  write(bytes: Uint8Array): void {
    this.writes.push(new Uint8Array(bytes));
  }

  resize() {
    // Sizes are checked through the terminal host.
  }

  kill() {
    // Kept running in this acceptance test.
  }

  onData(listener: (bytes: Uint8Array) => void): () => void {
    this.#dataListeners.add(listener);
    return () => {
      this.#dataListeners.delete(listener);
    };
  }

  onExit() {
    return () => undefined;
  }

  close() {
    // No-op fake program close.
  }
}

describe("B2 node acceptance", () => {
  test("offline outbox backfill, restart terminal reattach and CLI identity, live resource rate 5s<->60s, agent probe diff, request_status", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const nodeDir = makeTempDir();
    const homeDir = makeTempDir();
    const paths = createNodePaths(nodeDir);

    // Pre-seed node identity as written by `cove hub setup` / `POST /node/join`.
    const seededId = new IdentityStore(paths.identityFile);
    await seededId.save({
      format: 1,
      device_id: "dev-1",
      host_id: "host-1",
      credential: "node-cred-1",
      hub: { id: "hub-1", addrs: ["https://hub.local:47600"], fingerprint: "sha256:aa" },
    });

    // The terminal manager and its programs survive node restarts, like hc.
    const unixTransport = new FakeUnixTransport();
    const ptys = new Map<string, LiveFakeProgram>();
    const daemon = new FakeTerminalDaemon({
      spawn: (request) => {
        const program = new LiveFakeProgram();
        if (request.session !== undefined) ptys.set(request.session, program);
        return program;
      },
    });

    // Fake hub hosting control WS + real Aggregator for /node/link/{link} (store + bridge).
    let hubOnline = true;
    const hubStore = new MemoryStore();
    let controlServer: WsConnection | undefined;
    const hubRx: NodeToHub[] = [];
    const linkSockets = new Map<string, WsConnection>();
    const pendingLinks = new Map<string, { resolve: () => void; kind: "bridge" | "store" }>();
    const waiting = new Set<() => void>();
    const observe = () => {
      for (const check of waiting) check();
    };
    const waitFor = (ready: () => boolean) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (!ready()) return;
          waiting.delete(check);
          resolve();
        };
        waiting.add(check);
        check();
      });
    const caughtUp = (node: NodeRuntime) => waitFor(() => node.control.connected && node.store.linked && node.store.unacknowledged === 0);

    const aggEngine = new AggregatorEngine({ server: { name: "hub", version: "0.1.0" } });
    const aggregator = new Aggregator(aggEngine, {
      store: hubStore,
      clock,
      clients: {
        send() {
          // No external client needed.
        },
        close() {
          // No external client needed.
        },
      },
      upstreams: {
        open(link, _host, kind) {
          if (!controlServer || !hubOnline) return Promise.reject(new Error("node offline"));
          const linkKind = kind === "store" ? "store" : "bridge";
          return new Promise<void>((resolve) => {
            pendingLinks.set(link, { resolve, kind: linkKind });
            controlServer?.sendText(JSON.stringify({ type: "link_open", link, kind: linkKind }));
          });
        },
        send(link, bytes) {
          linkSockets.get(link)?.sendBinary(bytes);
          observe();
        },
        close(link, reason) {
          linkSockets.get(link)?.close(1000, reason);
          linkSockets.delete(link);
        },
      },
    });

    const handleControlText = (conn: WsConnection, text: string) => {
      const msg = NodeToHubSchema.parse(JSON.parse(text));
      hubRx.push(msg);
      if (msg.type === "hello") {
        conn.sendText(
          JSON.stringify({
            type: "welcome",
            protocol: 1,
            device_id: "dev-1",
            device_name: "Fixture node",
            host_id: "host-1",
            hub_version: "0.1.0",
            addrs: ["https://hub.local:47600"],
            resources_interval_s: RESOURCES_INTERVAL_S,
          }),
        );
        runDetached("agg_retry", aggregator.retryUpstream("host-1"));
      } else if (msg.type === "launch_params") {
        conn.sendText(JSON.stringify({ type: "launch_params_result", id: msg.id, ok: true, result: { env: {} } }));
      } else if (msg.type === "cli_call") {
        conn.sendText(JSON.stringify({ type: "cli_call_result", id: msg.id, ok: true, result: { identity: msg.identity, op: msg.op } }));
      }
      observe();
    };

    const dialer = new FakeWsDialer((opts) => {
      if (!hubOnline) throw new Error("hub is down");
      const pair = createFakeWsPair(opts);
      const url = new URL(opts.url);
      if (url.pathname === "/node") {
        controlServer = pair.server;
        pair.server.onText((text) => handleControlText(pair.server, text));
        pair.server.onClose(() => {
          if (controlServer === pair.server) controlServer = undefined;
        });
      } else if (url.pathname.startsWith("/node/link/")) {
        const linkId = decodeURIComponent(url.pathname.slice("/node/link/".length));
        linkSockets.set(linkId, pair.server);
        pair.server.onBinary((bytes) => {
          runDetached("agg_rx", aggregator.onLinkBytes(linkId, bytes));
        });
        pair.server.onClose(() => {
          linkSockets.delete(linkId);
          runDetached("agg_closed", aggregator.onLinkClosed(linkId, "closed"));
        });
        const pending = pendingLinks.get(linkId);
        if (pending) {
          pendingLinks.delete(linkId);
          pending.resolve();
        }
      }
      return pair.client;
    });

    await aggregator.addUpstream({ host: { id: "host-1", name: "dev-1" }, hosted: true });

    let claudeVersion = "2.1.100";
    const commandRunner: CommandRunner = {
      async exec(program, args): Promise<CommandResult> {
        if (program === "claude" && args[0] === "--version") return { exitCode: 0, stdout: `claude ${claudeVersion}\n`, stderr: "" };
        if (program === "claude" && args[0] === "auth") return { exitCode: 0, stdout: "Logged in", stderr: "" };
        return { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
      },
    };

    let statTick = 0;
    const statsReader: SystemStatsReader = {
      async read(): Promise<RawSystemSnapshot> {
        statTick += 1;
        return {
          cpuCores: [{ busy: statTick * 30, total: statTick * 100 }],
          load: [0.5, 0.4, 0.3],
          memoryUsedBytes: 2_000_000_000,
          memoryTotalBytes: 8_000_000_000,
          disk: { usedBytes: 1000, totalBytes: 5000, freeBytes: 4000 },
          uptimeSeconds: 100 + statTick,
        };
      },
    };

    const session = "sess-1";
    const makeRuntime = () =>
      NodeRuntime.create({
        nodeDir,
        homeDir,
        nodeVersion: "0.1.0",

        clock,
        scheduler,
        terminalHost: new FakeTerminalHost(daemon),
        adapters: [echo],
        wsDialer: dialer,
        unixTransport,
        commandRunner,
        statsReader,
        checkpointEvery: 2,
        readFacts: async () => ({
          node_version: "0.1.0",
          hostname: "box",
          platform: "macos",
          arch: "arm64",
          os_version: "26.0",
          install: "direct",
        }),
      });

    // --- Boot node #1 ---
    const node1 = await makeRuntime();
    await node1.start();
    await caughtUp(node1);
    expect(node1.control.connected).toBe(true);

    // Launch a session via launcher + open in Bridge to create its local terminal.
    const coveExtKey = "_cove";
    const launchRes = await node1.launcher.launch(
      session,
      { abp_session: session, mode: "new" },
      { program: "echo", args: [], env: { ABP_SESSION_ID: session } },
      { ext: { [coveExtKey]: { launch: "l-1" } } },
    );
    expect(launchRes.ok).toBe(true);

    await node1.bridge.openSession({
      id: session,
      agent: "echo",
      source: "terminal",
      run: launchRes.run ?? `${session}.1`,
      terminal: { writable: true, cols: 80, rows: 24, screen: true },
    });
    const pty = ptys.get(session);
    if (pty === undefined) throw new Error("fixture program did not start");
    const paint = async (text: string) => {
      pty.emit(text);
      await node1.terminals.settled(session);
      await node1.bridge.idle();
    };
    await paint("before-offline\r\n");
    await caughtUp(node1);
    const rawBefore = await hubStore.readRaw(session);

    // --- Acceptance 1: Hub stops -> session keeps writing to FileOutbox -> hub returns & backfills ---
    hubOnline = false;
    controlServer?.close(1001, "hub_down");
    for (const sock of linkSockets.values()) sock.close(1001, "hub_down");
    linkSockets.clear();
    await aggregator.idle();
    expect(node1.control.connected).toBe(false);

    // Real terminal and hook inputs share the Bridge's raw sequence while the hub is offline.
    await paint("during-hub-outage\r\n");
    const hook = (event: string, prompt?: string) => node1.bridge.onSessionHook(session, utf8Encode(JSON.stringify({ event, session_id: session, prompt })));
    expect((await hook("UserPromptSubmit", "an offline message")).status).toBe(200);
    expect((await hook("Stop")).status).toBe(200);
    await node1.bridge.idle();
    const lastRaw = (await node1.store.head(session)).raw_seq;
    expect(node1.store.unacknowledged).toBeGreaterThanOrEqual(2);
    expect(node1.outbox.pendingBytes).toBeGreaterThan(0);
    expect(await hubStore.readRaw(session)).toEqual(rawBefore);

    // Hub returns -> node reconnects on backoff timer, opens store link, backfills & trims outbox!
    hubOnline = true;
    await scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS * 2);
    // Ticks may queue a summary; wait for the Bridge's append before checking for the final store acknowledgement.
    await node1.bridge.idle();
    await caughtUp(node1);
    await node1.store.flush();

    expect(node1.control.connected).toBe(true);
    expect(node1.store.unacknowledged).toBe(0);
    expect(node1.outbox.pendingBytes).toBe(0);
    const raw = await hubStore.readRaw(session);
    expect(raw.map((r) => r.seq)).toEqual(Array.from({ length: lastRaw }, (_, i) => i + 1));
    expect(
      raw
        .slice(rawBefore.length)
        .filter((r) => r.channel === "hook")
        .map((r) => r.label),
    ).toEqual(["UserPromptSubmit", "Stop"]);
    expect((await hubStore.readTerm(session)).flatMap((entry) => (entry.kind === "output" ? [utf8Decode(entry.bytes)] : []))).toContain("during-hub-outage\r\n");

    // --- Acceptance 5: op_call with request_id + hub reconnect request_status lookup ---
    controlServer?.sendText(JSON.stringify({ type: "op_call", id: "op-1", op: "probe_agents", params: {}, request_id: "req-check-1" }));
    await waitFor(() => hubRx.some((m) => m.type === "op_call_result" && m.id === "op-1"));
    controlServer?.sendText(JSON.stringify({ type: "request_status", id: "rs-check", request_ids: ["req-check-1", "req-missing"] }));
    const isStatusReply = (message: NodeToHub) => message.type === "request_status_result" && message.id === "rs-check";
    await waitFor(() => hubRx.some(isStatusReply));
    const rsReply = hubRx.find(isStatusReply);
    expect(rsReply).toEqual({
      type: "request_status_result",
      id: "rs-check",
      ok: true,
      result: {
        requests: [{ request_id: "req-check-1", state: "done", result: { count: 4 } }],
      },
    });

    // --- Acceptance 3: Live resource rate 60s -> 5s -> 60s ---
    const countResources = () => hubRx.filter((m) => m.type === "resources").length;
    const beforeRate = countResources();
    controlServer?.sendText(JSON.stringify({ type: "resources_rate", interval_s: RESOURCES_LIVE_INTERVAL_S }));
    await scheduler.advanceBy(15_000);
    await waitFor(() => countResources() >= beforeRate + 3);
    expect(countResources() - beforeRate).toBe(3);

    const afterLive = countResources();
    controlServer?.sendText(JSON.stringify({ type: "resources_rate", interval_s: RESOURCES_INTERVAL_S }));
    await scheduler.advanceBy(30_000);
    expect(countResources()).toBe(afterLive);
    await scheduler.advanceBy(30_000);
    await waitFor(() => countResources() > afterLive);
    expect(countResources()).toBe(afterLive + 1);

    // --- Acceptance 4: Agent probe changes emit agents_probed only on change ---
    const countAgentReports = () => hubRx.filter((m) => m.type === "agents_probed").length;
    const beforeProbe = countAgentReports();
    await node1.agents.probeNow();
    expect(countAgentReports()).toBe(beforeProbe); // unchanged

    claudeVersion = "2.2.0";
    await node1.agents.probeNow();
    expect(countAgentReports()).toBe(beforeProbe + 1); // changed!

    // --- Acceptance 2: Node restarts -> reattaches the terminal with its screen intact + CLI still authenticates ---
    await node1.stop({ detachTerminals: true });
    // Terminal continues producing output while node is stopped!
    pty.emit("while-node-restarted\r\n");

    const node2 = await makeRuntime();
    await node2.start();
    await caughtUp(node2);

    expect(node2.reattachedTerminals).toHaveLength(1);
    expect(node2.reattachedTerminals[0]?.session).toBe(session);
    expect(node2.terminals.snapshot(session)?.lines.slice(0, 3)).toEqual(["before-offline", "during-hub-outage", "while-node-restarted"]);

    // `cove` inside the surviving session connects to cli.sock with its original session id.
    const cliConn = await unixTransport.connect(paths.cliSocketFile);
    const cliReply = Promise.withResolvers<ReturnType<typeof CliSocketResponseSchema.parse>>();
    cliConn.onLine((line) => cliReply.resolve(CliSocketResponseSchema.parse(JSON.parse(line))));
    cliConn.sendLine(JSON.stringify({ id: "cli-1", kind: "call", op: "session/get", params: {}, session_id: session }));
    expect(await cliReply.promise).toEqual({
      id: "cli-1",
      ok: true,
      result: { identity: { kind: "session", session }, op: "session/get" },
    });

    cliConn.close();
    await node2.stop();
  });
});
