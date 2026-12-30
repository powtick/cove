// Unit tests for ControlLink, LinkManager, ResourceSampler (60s <-> 5s), AgentProber (diff-only), WorktreeScanner/Ops, and fs/search.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";
import { Bridge, BridgeEngine, ShippedStore, type ShippedStoreError } from "@agent-bridge/bridge";
import { MemoryStore } from "@agent-bridge/conformance";
import type { JsonValue } from "@agent-bridge/protocol";
import { encodeRpc, success } from "@agent-bridge/wire";

import { AgentProber } from "../../src/node/agents/prober.js";
import { handleFsSearch } from "../../src/node/fs/search.js";
import { ControlLink } from "../../src/node/hub-link/control.js";
import { HubClient } from "../../src/node/hub-link/hub-client.js";
import { LinkManager } from "../../src/node/hub-link/links.js";
import { FileOutbox } from "../../src/node/hub-link/outbox.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { ResourceSampler } from "../../src/node/resources/sampler.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { parseGitRemote, parseGitWorktreePorcelain } from "../../src/node/worktrees/git-parse.js";
import { WorktreeOps } from "../../src/node/worktrees/ops.js";
import { RepoRegistry } from "../../src/node/worktrees/repos.js";
import { WorktreeScanner } from "../../src/node/worktrees/scanner.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import { AGENT_PROBE_INTERVAL_MS, NODE_RECONNECT_INITIAL_MS, RESOURCES_INTERVAL_S, RESOURCES_LIVE_INTERVAL_S } from "../../src/shared/constants.js";
import { runDetached } from "../../src/shared/detached.js";
import { createLogger } from "../../src/shared/log.js";
import type { DeviceAgent, Resources } from "../../src/shared/schemas/device.js";
import type { CoveWorkspace } from "../../src/shared/schemas/workspace.js";
import { createFakeWsPair, FakeClock, FakeScheduler, FakeWsDialer, flushMicrotasks } from "./helpers.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-node-ctrl-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("node/hub-link/control + links", () => {
  test("handshakes, persists rotation/addrs, deduplicates op_call by request_id, dials links, and reconnects after the hub restarts", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const dialer = new FakeWsDialer();
    const paths = createNodePaths(makeTempDir());

    const identity = new IdentityStore(paths.identityFile);
    await identity.save({
      format: 1,
      device_id: "d1",
      host_id: "h1",
      credential: "cred-1",
      hub: { id: "hub1", addrs: ["https://hub-a.local:47600"], fingerprint: "sha256:aa" },
    });

    const outbox = new FileOutbox({ dir: paths.outboxDir });
    const store = await ShippedStore.open(outbox, { host: "h1", clock });
    const hub = new HubClient({ dialer, http: { download: () => Promise.reject(new Error("no download expected")) }, identity, clock, scheduler });
    const links = new LinkManager({ hub, store, getBridge: () => undefined });
    const ledger = new RequestLedger({ path: paths.requestsFile, clock });
    await ledger.load();

    const rates: number[] = [];
    let opExecCount = 0;
    const lines: string[] = [];
    const control = new ControlLink({
      log: createLogger({ now: () => 0, write: (line) => lines.push(line) }),
      hub,
      scheduler,
      identity,
      links,
      ledger,
      readFacts: async () => ({
        node_version: "0.1.0",
        hostname: "devbox",
        platform: "macos",
        arch: "arm64",
        os_version: "26.0",
        install: "direct",
      }),
      onOpCall: async (op, params) => {
        opExecCount += 1;
        if (op === "fs/write" && opExecCount === 2) return { ok: false, error: { name: "rate_limited", retryable: true } };
        return { ok: true, result: { echoed: params, count: opExecCount }, memo: { kept: opExecCount } };
      },
      callbacks: {
        onResourcesRate: (s) => rates.push(s),
      },
    });

    control.start();
    await flushMicrotasks();

    expect(dialer.history).toHaveLength(1);
    const peer1 = dialer.history[0];
    expect(peer1?.options.url).toBe("wss://hub-a.local:47600/node");
    expect(peer1?.options.bearerToken).toBe("cred-1");

    const rx: NodeToHub[] = [];
    const sent: string[] = [];
    peer1?.server.onText((text) => {
      sent.push(text);
      rx.push(NodeToHubSchema.parse(JSON.parse(text)));
    });

    // Control already sent hello before we attached? Wait — dial() awaits readFacts(), let's verify handshake.
    peer1?.server.sendText(
      JSON.stringify({
        type: "welcome",
        protocol: 1,
        device_id: "d1",
        device_name: "Fixture node",
        host_id: "h1",
        hub_version: "0.1.0",
        addrs: ["https://hub-a.local:47600"],
        resources_interval_s: 60,
      }),
    );
    await flushMicrotasks();
    expect(control.connected).toBe(true);
    expect(rates).toEqual([60]);

    // Reject an invalid archive query before allocating a pending request or its timeout.
    const timers = scheduler.pendingCount();
    await expect(control.archivedSessions([])).rejects.toThrow();
    expect(scheduler.pendingCount()).toBe(timers);
    expect(rx.some((frame) => frame.type === "archived_sessions")).toBe(false);

    // Hub switches resources rate to 5s.
    peer1?.server.sendText(JSON.stringify({ type: "resources_rate", interval_s: 5 }));
    expect(rates).toEqual([60, 5]);

    // Hub rotates credential and updates addresses.
    peer1?.server.sendText(JSON.stringify({ type: "credential_rotated", credential: "cred-2" }));
    peer1?.server.sendText(JSON.stringify({ type: "addrs_changed", addrs: ["https://hub-b.local:47600"], fingerprint: "sha256:bb" }));
    await identity.idle();
    expect(identity.current?.credential).toBe("cred-2");
    expect(identity.current?.hub.addrs).toEqual(["https://hub-b.local:47600"]);

    // Hub opens a store link -> node dials /node/link/lnk-1 with updated credential, where the control connection still is.
    peer1?.server.sendText(JSON.stringify({ type: "link_open", link: "lnk-1", kind: "store" }));
    await flushMicrotasks();
    expect(dialer.history).toHaveLength(2);
    expect(dialer.history[1]?.options.url).toBe("wss://hub-a.local:47600/node/link/lnk-1");
    expect(dialer.history[1]?.options.bearerToken).toBe("cred-2");
    expect(links.activeCount).toBe(1);

    // Hub dispatches op_call with request_id twice -> executed only once, cached result returned on retry!
    peer1?.server.sendText(JSON.stringify({ type: "op_call", id: "op-1", op: "probe_agents", params: { force: true }, request_id: "req-42" }));
    await control.idle();
    peer1?.server.sendText(JSON.stringify({ type: "op_call", id: "op-2", op: "probe_agents", params: { force: true }, request_id: "req-42" }));
    await control.idle();
    expect(opExecCount).toBe(1);
    const opReplies = rx.filter((m) => m.type === "op_call_result");
    expect(opReplies).toHaveLength(2);
    // The memo stays in the ledger; the hub never sees it.
    expect(ledger.get("req-42")?.memo).toEqual({ kept: 1 });
    expect(sent.filter((text) => text.includes("memo"))).toEqual([]);

    // A request that timed out before admission can actually retry with the same id.
    const write = { type: "op_call", op: "fs/write", params: { session: "s1", path: "/file", content: "abc" }, request_id: "req-write" };
    peer1?.server.sendText(JSON.stringify({ ...write, id: "op-3" }));
    await control.idle();
    expect(rx.at(-1)).toMatchObject({ ok: false, error: { name: "rate_limited", retryable: true } });
    expect(ledger.get(write.request_id)).toBeUndefined();
    peer1?.server.sendText(JSON.stringify({ ...write, id: "op-4" }));
    await control.idle();
    expect(rx.at(-1)).toMatchObject({ ok: true, result: { count: 3 } });
    expect(ledger.get(write.request_id)?.state).toBe("done");

    // Hub queries request_status on reconnect -> node answers from requests.json with request_status_result.
    peer1?.server.sendText(JSON.stringify({ type: "request_status", id: "rs-1", request_ids: ["req-42", "req-99"] }));
    const rsReply = rx.find((m) => m.type === "request_status_result");
    expect(rsReply).toEqual({
      type: "request_status_result",
      id: "rs-1",
      ok: true,
      result: {
        requests: [{ request_id: "req-42", state: "done", result: { echoed: { force: true }, count: 1 } }],
      },
    });

    // Hub sends closing(hub_restarting) + closes socket -> links closed, the first reconnect delay applied.
    peer1?.server.sendText(JSON.stringify({ type: "closing", reason: "hub_restarting" }));
    peer1?.server.close(1000, "hub_restarting");
    await flushMicrotasks();
    expect(control.connected).toBe(false);
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      expect.objectContaining({ event: "hub_control_connected", device: "d1", addr: "https://hub-a.local:47600" }),
      expect.objectContaining({ event: "hub_control_disconnected", reason: "hub_restarting" }),
    ]);
    expect(links.activeCount).toBe(0);

    await scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS - 1);
    expect(dialer.history).toHaveLength(2);
    await scheduler.advanceBy(1);
    expect(dialer.history).toHaveLength(3);
    expect(dialer.history[2]?.options.url).toBe("wss://hub-b.local:47600/node");

    // Hub sends node_removed -> identity removed, no further reconnects.
    dialer.history[2]?.server.sendText(JSON.stringify({ type: "node_removed" }));
    await identity.idle();
    expect(control.state).toBe("removed");
    expect(identity.current).toBeUndefined();
    await scheduler.advanceBy(NODE_RECONNECT_INITIAL_MS * 2);
    expect(dialer.history).toHaveLength(3);
  });

  test("store link completion invokes bridge.storeConnected() only after store/open finishes", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const outbox = new FileOutbox({ dir: paths.outboxDir });
    const store = await ShippedStore.open(outbox, { host: "h1", clock });

    const seenInputs: string[] = [];
    const bridgeEngine = new BridgeEngine({ server: { name: "node", version: "0.1.0" }, hook_token: "tok", home: "/tmp", adapters: [] });
    const bridge = new Bridge(bridgeEngine, {
      store,
      fs: { read: async () => new Uint8Array(), write: async () => undefined },
      clients: { send: () => undefined, close: () => undefined },
      clock,
    });
    bridge.onInput((input) => seenInputs.push(input.type));

    // Hold incoming store/open frames until released so we can verify timing before vs after store/open.
    const servers = new Map<string, ReturnType<typeof createFakeWsPair>["server"]>();
    const pendingStoreLinks = new Map<string, () => void>();
    let releaseOpen: (() => void) | undefined;
    let links: LinkManager | undefined;
    const aggEngine = new AggregatorEngine({ server: { name: "hub", version: "0.1.0" } });
    const agg = new Aggregator(aggEngine, {
      upstreams: {
        open: (link, _host, kind) => {
          if (kind !== "store") return Promise.reject(new Error("bridge link unused in test"));
          return new Promise<void>((resolve) => {
            pendingStoreLinks.set(link, resolve);
            if (links) runDetached("open_store_link", links.open(link, "store"));
          });
        },
        send: (link, bytes) => servers.get(link)?.sendBinary(bytes),
        close: (link) => servers.get(link)?.close(),
      },
      clients: { send: () => undefined, close: () => undefined },
      store: new MemoryStore(),
      clock,
    });
    const dialer = new FakeWsDialer((options) => {
      const pair = createFakeWsPair(options);
      const link = decodeURIComponent(new URL(options.url).pathname.split("/").pop() ?? "");
      servers.set(link, pair.server);
      let held = true;
      const queued: Uint8Array[] = [];
      releaseOpen = () => {
        held = false;
        for (const frame of queued.splice(0)) runDetached("agg_bytes", agg.onLinkBytes(link, frame));
      };
      pair.server.onBinary((bytes) => {
        if (held) queued.push(bytes);
        else runDetached("agg_bytes", agg.onLinkBytes(link, bytes));
      });
      pair.server.onClose(() => runDetached("agg_closed", agg.onLinkClosed(link, "closed")));
      pendingStoreLinks.get(link)?.();
      pendingStoreLinks.delete(link);
      return pair.client;
    });

    links = new LinkManager({ hub: { dial: (path) => dialer.dial({ url: `wss://hub.local:47600${path}` }) }, store, getBridge: () => bridge });
    await agg.addUpstream({ host: { id: "h1", name: "dev-1" }, hosted: true });
    await flushMicrotasks();

    // Before store/open succeeds: linked is false and storeConnected has not fired.
    expect(store.linked).toBe(false);
    expect(seenInputs.filter((t) => t === "store_connected")).toHaveLength(0);

    // Once store/open completes: linked flips true and bridge.storeConnected() fires immediately.
    releaseOpen?.();
    await flushMicrotasks();
    expect(store.linked).toBe(true);
    expect(seenInputs.filter((t) => t === "store_connected")).toHaveLength(1);

    // Disconnect and reconnect: storeConnected() fires again after the second store/open.
    for (const server of servers.values()) server.close();
    await flushMicrotasks();
    expect(store.linked).toBe(false);
    await agg.retryUpstream("h1");
    await flushMicrotasks();
    expect(seenInputs.filter((t) => t === "store_connected")).toHaveLength(1);
    releaseOpen?.();
    await flushMicrotasks();
    expect(store.linked).toBe(true);
    expect(seenInputs.filter((t) => t === "store_connected")).toHaveLength(2);
  });

  test("a store link that breaks closes its WebSocket, so the hub hears at once and opens another", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const errors: ShippedStoreError[] = [];
    const store = await ShippedStore.open(new FileOutbox({ dir: paths.outboxDir }), { host: "h1", clock, maxFramePayload: 256, onError: (_message, error) => errors.push(error) });
    let server: ReturnType<typeof createFakeWsPair>["server"] | undefined;
    let closed = 0;
    const dialer = new FakeWsDialer((options) => {
      const pair = createFakeWsPair(options);
      server = pair.server;
      pair.server.onClose(() => closed++);
      return pair.client;
    });
    const links = new LinkManager({ hub: { dial: (path) => dialer.dial({ url: `wss://hub.local:47600${path}` }) }, store, getBridge: () => undefined });
    const open = (link: string) => links.open(link, "store");
    const answer = (id: number, result: JsonValue) => server?.sendBinary(encodeRpc(success(id, result)));

    await open("lnk-1");
    answer(1, { protocol_version: "draft" });
    expect(store.linked).toBe(true);
    answer(2, { text: "x".repeat(300) });
    await flushMicrotasks();
    expect(errors).toEqual([{ code: "frame_too_large", bytes: expect.any(Number), limit: 256 }]);
    expect([closed, links.activeCount, store.linked]).toEqual([1, 0, false]);

    await open("lnk-2");
    answer(1, { protocol_version: "draft" });
    expect([links.activeCount, store.linked]).toEqual([1, true]);
  });
});

describe("node/resources/sampler", () => {
  test("samples at 60s by default, switches to 5s when live, and returns to 60s when unsubscribed", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    let tick = 0;

    const reader: SystemStatsReader = {
      async read(): Promise<RawSystemSnapshot> {
        tick += 1;
        return {
          cpuCores: [
            { busy: tick * 50, total: tick * 100 },
            { busy: tick * 25, total: tick * 100 },
          ],
          load: [1.2, 0.8, 0.5],
          memoryUsedBytes: 4_000_000_000,
          memoryTotalBytes: 16_000_000_000,
          disk: { usedBytes: 100_000, totalBytes: 500_000, freeBytes: 400_000 },
          uptimeSeconds: 1000 + tick * 5,
        };
      },
    };

    const samples: Resources[] = [];
    const sampler = new ResourceSampler({
      reader,
      clock,
      scheduler,
      onSample: (s) => samples.push(s),
    });

    sampler.start(true);
    await flushMicrotasks();
    expect(samples).toHaveLength(1);
    expect(samples[0]?.cpu.per_core).toEqual([50, 25]);

    // 59s passes -> no new sample yet at 60s rate.
    await scheduler.advanceBy((RESOURCES_INTERVAL_S - 1) * 1000);
    expect(samples).toHaveLength(1);

    // 1 more second (total 60s) -> 2nd sample arrives.
    await scheduler.advanceBy(1000);
    expect(samples).toHaveLength(2);

    // Switch to live (5s): 15s yields 3 samples.
    sampler.setIntervalSeconds(RESOURCES_LIVE_INTERVAL_S);
    await scheduler.advanceBy(15_000);
    expect(samples).toHaveLength(5);

    // Unsubscribe -> back to 60s: 30s yields 0 samples, another 30s yields 1 sample.
    sampler.setIntervalSeconds(RESOURCES_INTERVAL_S);
    await scheduler.advanceBy(30_000);
    expect(samples).toHaveLength(5);
    await scheduler.advanceBy(30_000);
    expect(samples).toHaveLength(6);

    sampler.stop();
  });
});

describe("node/agents/prober", () => {
  test("periodic and manual probes share an outstanding configuration read", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const entered = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<void>();
    let reads = 0;
    const prober = new AgentProber({
      clock,
      scheduler,
      onChanged: () => undefined,
      runner: {
        async exec(program) {
          return { exitCode: program === "claude" ? 0 : 127, stdout: "", stderr: "" };
        },
      },
      readConfig: async () => {
        reads++;
        entered.resolve();
        await blocked.promise;
      },
    });
    prober.start(false);
    const first = prober.probeNow();
    try {
      await entered.promise;
      await scheduler.advanceBy(2 * AGENT_PROBE_INTERVAL_MS);
      expect(prober.probeNow()).toBe(first);
      expect(reads).toBe(1);
      blocked.resolve();
      await first;
      await prober.probeNow();
      expect(reads).toBe(2);
    } finally {
      blocked.resolve();
      prober.stop();
    }
  });

  test("emits agents_probed only when agent state changes, ignoring checked_at", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    let claudeVersion = "2.1.100";
    let claudeAuth = "Logged in as user@example.com";

    const runner: CommandRunner = {
      async exec(program, args): Promise<CommandResult> {
        if (program === "claude" && args[0] === "--version") {
          return { exitCode: 0, stdout: `claude ${claudeVersion}\n`, stderr: "" };
        }
        if (program === "claude" && args[0] === "auth") {
          return { exitCode: claudeAuth.includes("Not") ? 1 : 0, stdout: claudeAuth, stderr: "" };
        }
        return { exitCode: 127, stdout: "", stderr: "not found", notFound: true };
      },
    };

    const emissions: DeviceAgent[][] = [];
    const prober = new AgentProber({
      runner,
      clock,
      scheduler,
      onChanged: (agents) => emissions.push(agents),
    });

    prober.start(false);
    await prober.probeNow();
    expect(emissions).toHaveLength(1);
    const firstClaude = emissions[0]?.find((a) => a.agent === "claude-code");
    expect(firstClaude?.installed).toBe(true);
    expect(firstClaude?.version).toBe("2.1.100");
    expect(firstClaude?.login.state).toBe("ok");

    // Advance 10 minutes with no change -> probe runs but does NOT emit again.
    clock.advance(AGENT_PROBE_INTERVAL_MS);
    await prober.probeNow();
    expect(emissions).toHaveLength(1);

    // Version & login change -> next probe emits!
    claudeVersion = "2.2.0";
    claudeAuth = "Not logged in";
    await prober.probeNow();
    expect(emissions).toHaveLength(2);
    const secondClaude = emissions[1]?.find((a) => a.agent === "claude-code");
    expect(secondClaude?.version).toBe("2.2.0");
    expect(secondClaude?.login.state).toBe("required");

    const lifecycle = prober.lifecycleAgents();
    expect(lifecycle.find((a) => a.id === "claude-code")?.unavailable?.reasons).toEqual(["auth_required"]);
    expect(lifecycle.find((a) => a.id === "claude-code")?.external_auth).toBe(true);
    expect(lifecycle.find((a) => a.id === "codex")?.unavailable?.reasons).toEqual(["not_installed"]);
    expect(lifecycle.find((a) => a.id === "codex")?.external_auth).toBe(true);
    expect(lifecycle.find((a) => a.id === "agy")?.external_auth).toBeUndefined();

    prober.stop();
  });
});

describe("node/worktrees + fs/search", () => {
  test("parses git porcelain output and remotes", () => {
    const parsed = parseGitWorktreePorcelain(["worktree /repo", "HEAD abc123", "branch refs/heads/main", "", "worktree /repo-wt", "HEAD def456", "detached", ""].join("\n"));
    expect(parsed).toEqual([
      { path: "/repo", head: "abc123", branch: "main", detached: false, bare: false },
      { path: "/repo-wt", head: "def456", detached: true, bare: false },
    ]);
    expect(parseGitRemote("git@github.com:acme/cove.git")).toEqual({ name: "cove", identity: "github.com/acme/cove" });
    expect(parseGitRemote("https://github.com/acme/cove.git")).toEqual({ name: "cove", identity: "github.com/acme/cove" });
  });

  test("scans worktrees, emits only on change, enforces remove guards, and handles fs/search", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const repoPath = makeTempDir();
    const wtPath = join(makeTempDir(), "wt-feat");
    let wtExists = false;
    let dirtyFiles = 0;
    let liveOnWt = 0;

    const runner: CommandRunner = {
      async exec(_program, args): Promise<CommandResult> {
        const sub = args[2];
        if (sub === "worktree" && args[3] === "list") {
          const lines = [`worktree ${repoPath}`, "HEAD aaa", "branch refs/heads/main", ""];
          if (wtExists) lines.push(`worktree ${wtPath}`, "HEAD bbb", "branch refs/heads/feat/x", "");
          return { exitCode: 0, stdout: lines.join("\n"), stderr: "" };
        }
        if (sub === "remote") {
          return { exitCode: 0, stdout: "git@github.com:acme/app.git\n", stderr: "" };
        }
        if (sub === "status") {
          const target = args[1];
          const count = target === wtPath ? dirtyFiles : 0;
          return { exitCode: 0, stdout: Array.from({ length: count }, (_, i) => ` M file${i}.ts`).join("\n"), stderr: "" };
        }
        if (sub === "rev-parse") {
          return { exitCode: 0, stdout: ".git\n", stderr: "" };
        }
        if (sub === "check-ref-format") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (sub === "show-ref") {
          return { exitCode: args[5] === "refs/heads/main" ? 0 : 1, stdout: "", stderr: "" };
        }
        if (sub === "worktree" && args[3] === "add") {
          wtExists = true;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (sub === "worktree" && args[3] === "remove") {
          wtExists = false;
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        if (sub === "ls-files") {
          return { exitCode: 0, stdout: "src/index.ts\nsrc/app.ts\nREADME.md\n", stderr: "" };
        }
        return { exitCode: 1, stdout: "", stderr: "unexpected git command" };
      },
    };

    const repos = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => "ws-1" });
    await repos.register(repoPath, "added", "ws-1");

    const reports: CoveWorkspace[][] = [];
    const scanner = new WorktreeScanner({
      deviceId: "d1",
      repos,
      runner,
      worktreesDir: makeTempDir(),
      liveSessionsForPath: (p) => (p === wtPath ? liveOnWt : 0),
      onChanged: (ws) => reports.push(ws),
    });

    const first = await scanner.scanNow();
    expect(first).toHaveLength(1);
    expect(reports).toHaveLength(1);
    await scanner.scanNow();
    expect(reports).toHaveLength(1); // unchanged -> no emit

    const ops = new WorktreeOps({
      repos,
      scanner,
      runner,
      ledger: new RequestLedger({ path: paths.requestsFile, clock }),
      liveSessionsForPath: (p) => (p === wtPath ? liveOnWt : 0),
    });

    // Reject existing branch on create.
    const dupBranch = await ops.create({ request_id: "r1", workspace: "ws-1", name: "dup", branch: { new: "main" } });
    expect(dupBranch.ok).toBe(false);
    if (!dupBranch.ok) expect(dupBranch.error.name).toBe("branch_exists");

    // Simulate created worktree present and verify remove guards.
    wtExists = true;
    await scanner.scanNow();
    expect(reports).toHaveLength(2);
    const mainWt = scanner.latest[0]?.worktrees.find((w) => w.main);
    const featWt = scanner.latest[0]?.worktrees.find((w) => !w.main);
    expect(mainWt).toBeDefined();
    expect(featWt).toBeDefined();

    const rmMain = await ops.remove({ worktree: mainWt?.id ?? "" });
    expect(rmMain.ok).toBe(false);
    if (!rmMain.ok) expect(rmMain.error.name).toBe("is_main_worktree");

    liveOnWt = 1;
    const rmLive = await ops.remove({ worktree: featWt?.id ?? "" });
    expect(rmLive.ok).toBe(false);
    if (!rmLive.ok) expect(rmLive.error.name).toBe("worktree_has_sessions");

    liveOnWt = 0;
    dirtyFiles = 2;
    const rmDirty = await ops.remove({ worktree: featWt?.id ?? "" });
    expect(rmDirty.ok).toBe(false);
    if (!rmDirty.ok) expect(rmDirty.error.name).toBe("uncommitted_changes");

    const rmForced = await ops.remove({ worktree: featWt?.id ?? "", force: true });
    expect(rmForced).toEqual({ ok: true, result: {} });

    // M1 fs/search walks the session folder and filters by query.
    mkdirSync(join(repoPath, "src"), { recursive: true });
    writeFileSync(join(repoPath, "src", "app.ts"), "x", "utf8");
    writeFileSync(join(repoPath, "README.md"), "x", "utf8");
    const found = await handleFsSearch({ session: "s1", query: "app" }, { resolveSessionCwd: () => repoPath });
    expect(found).toEqual({ ok: true, result: { items: [{ path: join(repoPath, "src", "app.ts"), kind: "file" }] } });
  });
});
