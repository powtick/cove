// Unit tests for FileOutbox + real ShippedStore + Aggregator backfill, plus IdentityStore, RequestLedger, RepoRegistry.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Aggregator, AggregatorEngine } from "@agent-bridge/aggregator";
import { ShippedStore } from "@agent-bridge/bridge";
import { MemoryStore } from "@agent-bridge/conformance";

import { FileOutbox, type FileOutboxFs, type OutboxStateUpdate } from "../../src/node/hub-link/outbox.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { assertSafeSegment, createNodePaths } from "../../src/node/storage/paths.js";
import { RepoRegistry } from "../../src/node/worktrees/repos.js";
import { REQUEST_KEEP_MS } from "../../src/shared/constants.js";
import { runDetached } from "../../src/shared/detached.js";
import { posixHost } from "../support/platform.js";
import { FakeClock, flushMicrotasks } from "./helpers.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-node-storage-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("node/storage/paths", () => {
  test("rejects traversal segments", () => {
    expect(assertSafeSegment("s-1_abc.2", "session")).toBe("s-1_abc.2");
    expect(() => assertSafeSegment("../evil", "session")).toThrow();
    expect(() => assertSafeSegment("a/b", "session")).toThrow();
    expect(() => assertSafeSegment("..", "session")).toThrow();
    expect(() => assertSafeSegment("", "session")).toThrow();
  });
});

describe("node/storage/identity", () => {
  test("persists, updates hub addrs/fingerprint, rotates credential, and removes", async () => {
    const paths = createNodePaths(makeTempDir());
    const store = new IdentityStore(paths.identityFile);
    expect(await store.load()).toBeUndefined();

    await store.save({
      format: 1,
      device_id: "d1",
      host_id: "h1",
      credential: "cred-a",
      hub: { id: "hub1", addrs: ["wss://hub.local:47600"], fingerprint: "sha256:aa" },
    });
    if (posixHost) expect(statSync(paths.identityFile).mode & 0o777).toBe(0o600);

    await store.updateHub(["wss://hub2.local:47600"], "sha256:bb");
    await store.rotateCredential("cred-b");

    const reloaded = new IdentityStore(paths.identityFile);
    const loaded = await reloaded.load();
    expect(loaded).toEqual({
      format: 1,
      device_id: "d1",
      host_id: "h1",
      credential: "cred-b",
      hub: { id: "hub1", addrs: ["wss://hub2.local:47600"], fingerprint: "sha256:bb" },
    });

    await reloaded.remove();
    expect(await reloaded.load()).toBeUndefined();
  });
});

describe("node/hub-link/outbox + ShippedStore", () => {
  test("persists offline writes, survives restart, backfills to Aggregator, and trims on checkpoint", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());

    const outbox1 = new FileOutbox({ dir: paths.outboxDir });
    const store1 = await ShippedStore.open(outbox1, { host: "h1", clock, checkpointEvery: 2 });

    // Offline writes succeed durably into FileOutbox without hub.
    await store1.appendRaw("s1", { seq: 1, channel: "hook", data: { text: "one" } });
    await store1.appendRaw("s1", { seq: 2, channel: "hook", data: { text: "two" } });
    expect(store1.unacknowledged).toBe(2);
    expect(outbox1.pendingBytes).toBeGreaterThan(0);

    // Simulate node restart while hub is still offline: reload FileOutbox + ShippedStore.
    const outbox2 = new FileOutbox({ dir: paths.outboxDir });
    const store2 = await ShippedStore.open(outbox2, { host: "h1", clock, checkpointEvery: 2 });
    expect((await store2.head("s1")).raw_seq).toBe(2);
    expect(store2.unacknowledged).toBe(2);

    // Hub comes back with an Aggregator hosting this node's store.
    const hubStore = new MemoryStore();
    const links = new Map<string, "store" | "bridge">();
    const aggEngine = new AggregatorEngine({
      server: { name: "hub", version: "0.1.0" },
    });
    const aggregator = new Aggregator(aggEngine, {
      store: hubStore,
      clock,
      clients: {
        send() {
          // No downstream client needed in this test.
        },
        close() {
          // No downstream client needed in this test.
        },
      },
      upstreams: {
        async open(link, _host, kind) {
          links.set(link, kind === "store" ? "store" : "bridge");
          if (kind === "store") {
            store2.connected((bytes) => {
              runDetached("agg_rx", aggregator.onLinkBytes(link, bytes));
            });
          }
        },
        send(link, bytes) {
          if (links.get(link) === "store") {
            store2.received(bytes);
          }
        },
        close(link) {
          const kind = links.get(link);
          links.delete(link);
          if (kind === "store") store2.disconnected();
        },
      },
    });

    await aggregator.addUpstream({ host: { id: "h1", name: "node-1" }, hosted: true });
    await flushMicrotasks(20);
    await store2.flush();

    expect(store2.unacknowledged).toBe(0);
    expect(outbox2.pendingBytes).toBe(0);
    const hubRaw = await hubStore.readRaw("s1");
    expect(hubRaw.map((r) => r.seq)).toEqual([1, 2]);
  });

  test("reports outbox_disk_full and outbox_permission errors and recovery without dropping writes", async () => {
    const updates: OutboxStateUpdate[] = [];
    const files = new Map<string, string>();
    let injectedCode: string | undefined;

    const fakeFs: FileOutboxFs = {
      async ensureDir() {
        // In-memory fake fs needs no mkdir.
      },
      async readText(path) {
        return files.get(path);
      },
      async appendSynced(path, text) {
        if (injectedCode !== undefined) {
          const err = Object.assign(new Error(`simulated ${injectedCode}`), { code: injectedCode });
          throw err;
        }
        files.set(path, (files.get(path) ?? "") + text);
      },
      async writeTextAtomic(path, text) {
        if (injectedCode !== undefined) {
          const err = Object.assign(new Error(`simulated ${injectedCode}`), { code: injectedCode });
          throw err;
        }
        files.set(path, text);
      },
      async fileSize(path) {
        return Buffer.byteLength(files.get(path) ?? "", "utf8");
      },
    };

    const outbox = new FileOutbox({ dir: "/fake/outbox", fs: fakeFs, onStateChange: (u) => updates.push(u) });
    await outbox.read();

    injectedCode = "ENOSPC";
    await expect(outbox.append([{ n: 1, data: '{"a":1}' }])).rejects.toThrow("ENOSPC");
    expect(outbox.lastError).toBe("outbox_disk_full");

    injectedCode = "EACCES";
    await expect(outbox.append([{ n: 1, data: '{"a":1}' }])).rejects.toThrow("EACCES");
    expect(outbox.lastError).toBe("outbox_permission");

    injectedCode = undefined;
    await outbox.append([{ n: 1, data: '{"a":1}' }]);
    expect(outbox.lastError).toBeUndefined();
    expect(updates).toEqual([{ pending_bytes: 0, error: "outbox_disk_full" }, { pending_bytes: 0, error: "outbox_permission" }, { pending_bytes: Buffer.byteLength('1 {"a":1}\n', "utf8") }]);
  });
});

describe("node/requests/ledger", () => {
  test("persists done/failed requests, reconciles by id, and prunes after 24h", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());

    const ledger = new RequestLedger({ path: paths.requestsFile, clock });
    await ledger.load();
    await ledger.recordDone("req-1", "worktree/create", { worktree: { id: "wt1" } });
    await ledger.recordFailed("req-2", "worktree/remove", { name: "is_main_worktree", retryable: false, message: "main" });

    // Reload across restart.
    const reloaded = new RequestLedger({ path: paths.requestsFile, clock });
    await reloaded.load();
    expect(reloaded.lookup(["req-1", "req-2", "req-unknown"])).toEqual({
      requests: [
        { request_id: "req-1", state: "done", result: { worktree: { id: "wt1" } } },
        { request_id: "req-2", state: "failed", error: { name: "is_main_worktree", retryable: false, message: "main" } },
      ],
    });

    clock.advance(REQUEST_KEEP_MS + 1);
    expect(reloaded.lookup(["req-1", "req-2"])).toEqual({ requests: [] });
    expect(await reloaded.prune()).toBe(0);
    expect(reloaded.size()).toBe(0);
  });

  test("keeps a memo beside the result, never in request_status, and forgets a request across restarts", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const ledger = new RequestLedger({ path: paths.requestsFile, clock });
    await ledger.recordDone("req-1/worktree", "worktree/create", { worktree: { id: "wt1" } }, { start: "abc" });
    await ledger.recordDone("req-2/worktree", "worktree/create", { worktree: { id: "wt2" } });

    const reloaded = new RequestLedger({ path: paths.requestsFile, clock });
    await reloaded.load();
    expect(reloaded.get("req-1/worktree")?.memo).toEqual({ start: "abc" });
    expect(reloaded.lookup(["req-1/worktree"])).toEqual({ requests: [{ request_id: "req-1/worktree", state: "done", result: { worktree: { id: "wt1" } } }] });

    await reloaded.forget("req-1/worktree");
    const again = new RequestLedger({ path: paths.requestsFile, clock });
    await again.load();
    expect(again.get("req-1/worktree")).toBeUndefined();
    expect(again.get("req-2/worktree")?.result).toEqual({ worktree: { id: "wt2" } });
  });
});

describe("node/worktrees/repos", () => {
  test("registers directories idempotently and reloads from disk", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    let seq = 1;
    const reg = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => `ws-${seq++}` });

    const a = await reg.register("/tmp/repo-a", "added");
    const a2 = await reg.register("/tmp/repo-a/", "discovered");
    expect(a2.id).toBe(a.id);

    const reloaded = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => `ws-${seq++}` });
    await reloaded.load();
    expect(reloaded.list()).toEqual([a]);
    expect(reloaded.getById(a.id)?.path).toBe(a.path);
  });
});
