// Tests for M7/M2b file panel hub handlers: `fs/*` & `repo/add` forwarding, `fs/download` +
// `PUT /node/blobs/{download}` + `GET /fs/downloads/{download}` (streaming, Range, auth, expiry),
// and `fs/watch` / `fs/unwatch` coalescing + `_cove/fs/changed` fan-out.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";

import { ResourceBoard } from "../../../src/hub/devices/resources.js";
import { LocalFsBlobStore } from "../../../src/hub/files/fs-blob-store.js";
import type { CallRequest, HandlerDeps, NodeAnswer, NodeDeps, NodeOp } from "../../../src/hub/handlers/context.js";
import { fsBrowse, fsGitDiff, fsGitStatus, fsList, fsRead, fsTrash, fsWrite, repoAdd } from "../../../src/hub/handlers/fs.js";
import { FsDownloadRegistry } from "../../../src/hub/handlers/fs-downloads.js";
import { FsWatchHub } from "../../../src/hub/handlers/fs-watch.js";
import { handleClientFsDownloadGet, handleNodeBlobPut } from "../../../src/hub/http/fs-downloads.js";
import type { SqlRow, SqlValue } from "../../../src/platform/db.js";
import { FS_DOWNLOAD_TTL_MS } from "../../../src/shared/constants.js";
import { posixHost } from "../../support/platform.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-hub-fs-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface RecordedNodeCall {
  readonly device: string;
  readonly op: NodeOp;
  readonly params: JsonValue;
  readonly request?: CallRequest | undefined;
}

function createFakeNodes(handler: (call: RecordedNodeCall) => Promise<NodeAnswer> | NodeAnswer) {
  const calls: RecordedNodeCall[] = [];
  const nodes: NodeDeps["nodes"] = {
    async call(device, op, params, request) {
      const entry: RecordedNodeCall = { device, op, params, request };
      calls.push(entry);
      return handler(entry);
    },
  };
  return { calls, nodes };
}

function fakeHandlerDeps(nodes: NodeDeps["nodes"], nowMs: () => number): HandlerDeps & NodeDeps {
  const runner = {
    query: async () => ({ rows: [], count: 0 }),
    script: async () => undefined,
  };
  const conn = {
    ...runner,
    transaction: async <T>(work: (tx: typeof runner) => Promise<T>) => work(runner),
    setTimeouts: async () => undefined,
  };
  return {
    db: {
      ...runner,
      transaction: async (work) => work(runner),
      connection: async (work) => work(conn),
      close: async () => undefined,
    },
    clock: { now: () => new Date(nowMs()) },
    newId: () => "id-1",
    live: { node: () => undefined, clientOnline: () => false, resources: new ResourceBoard() },
    hub: { id: "hub-1", version: "0.1.0", install: "direct", addrs: ["127.0.0.1:47600"], fingerprint: "fp" },
    cursor: () => ({ epoch: 1, seq: 0 }),
    backups: { start: async () => "started" },
    dirWritable: async () => true,
    nodes,
  };
}

describe("hub/handlers/fs forwarding", () => {
  test("forwards fs/browse, repo/add, and session-scoped fs/* ops preserving request_id and file_changed fields", async () => {
    const nowMs = Date.parse("2026-12-07T10:00:00.000Z");
    const { calls, nodes } = createFakeNodes((call) => {
      switch (call.op) {
        case "fs/browse":
          return { kind: "ok", result: { path: "/home/u", items: [{ name: "proj", is_repo: true }] } };
        case "repo/add":
          return {
            kind: "ok",
            result: {
              workspace: { id: "ws-1", device: "dev-1", kind: "git", name: "proj", path: "/home/u/proj", worktrees: [] },
            },
          };
        case "fs/list":
          return {
            kind: "ok",
            result: { items: [{ name: "a.ts", path: "/home/u/proj/a.ts", kind: "file", size: 12, mtime: "2026-12-07T10:00:00.000Z", git: "M" }] },
          };
        case "fs/read":
          return {
            kind: "ok",
            result: { content_base64: Buffer.from("hello").toString("base64"), total_bytes: 5, version: "v1", binary: false, editable: true, eof: true },
          };
        case "fs/write": {
          const base = typeof call.params === "object" && call.params !== null && !Array.isArray(call.params) ? call.params.base_version : undefined;
          if (base === "stale") return { kind: "error", name: "file_changed", data: { name: "file_changed", retryable: false, current_version: "v2" } };
          if (base === "drop") return { kind: "lost" };
          return { kind: "ok", result: { version: "v2" } };
        }
        case "fs/trash":
          return { kind: "ok", result: {} };
        case "fs/git_status":
          return { kind: "ok", result: { branch: "main", items: [{ path: "/home/u/proj/a.ts", status: "M" }] } };
        case "fs/git_diff":
          return { kind: "ok", result: { hunks: [{ old_start: 1, old_lines: 1, new_start: 1, new_lines: 1, lines: ["-old", "+new"] }] } };
        default:
          return { kind: "unreachable" };
      }
    });
    const deps = fakeHandlerDeps(nodes, () => nowMs);
    const caller = { client: "c1", scope: "c:c1" };

    expect(await fsBrowse(deps, caller, { device: "dev-1", path: "/home/u" })).toEqual({
      ok: true,
      value: { result: { path: "/home/u", items: [{ name: "proj", is_repo: true }] } },
    });
    expect(await repoAdd(deps, caller, { device: "dev-1", path: "/home/u/proj" })).toMatchObject({ ok: true, value: { result: { workspace: { id: "ws-1" } } } });
    expect(await fsList(deps, "dev-1", { session: "s1", path: "/home/u/proj" })).toMatchObject({ ok: true, value: { result: { items: [{ name: "a.ts", git: "M" }] } } });
    expect(await fsRead(deps, "dev-1", { session: "s1", path: "/home/u/proj/a.ts" })).toMatchObject({ ok: true, value: { result: { version: "v1", editable: true, fs_edit_max_bytes: 1024 * 1024 } } });

    const req: CallRequest = { scope: "c:c1", request_id: "req-w1" };
    expect(await fsWrite(deps, "dev-1", { request_id: "req-w1", session: "s1", path: "/home/u/proj/a.ts", text: "hi", base_version: "v1" }, req)).toEqual({
      ok: true,
      value: { result: { version: "v2" } },
    });
    expect(calls.at(-1)?.request).toEqual(req);
    expect(calls.at(-1)?.params).toMatchObject({ request_id: "req-w1" });

    // Conflict preserves `current_version`; lost answer returns `result_unknown` with `request_id`.
    expect(await fsWrite(deps, "dev-1", { request_id: "req-w2", session: "s1", path: "/home/u/proj/a.ts", text: "hi", base_version: "stale" }, req)).toEqual({
      ok: false,
      error: "file_changed",
      data: { current_version: "v2" },
    });
    expect(await fsWrite(deps, "dev-1", { request_id: "req-w3", session: "s1", path: "/home/u/proj/a.ts", text: "hi", base_version: "drop" }, { scope: "c:c1", request_id: "req-w3" })).toEqual({
      ok: false,
      error: "result_unknown",
      data: { request_id: "req-w3" },
    });

    expect(await fsTrash(deps, "dev-1", { session: "s1", path: "/home/u/proj/a.ts" })).toEqual({ ok: true, value: { result: {} } });
    expect(await fsGitStatus(deps, "dev-1", { session: "s1" })).toMatchObject({ ok: true, value: { result: { branch: "main" } } });
    expect(await fsGitDiff(deps, "dev-1", { session: "s1", path: "/home/u/proj/a.ts" })).toMatchObject({ ok: true, value: { result: { hunks: [{ old_start: 1 }] } } });
  });

  test("fs/browse matches folders and drive roots by the device's real paths in a single lookup", async () => {
    const { nodes } = createFakeNodes((call) => {
      if (call.op === "fs/browse")
        return {
          kind: "ok",
          result: {
            path: "C:\\Users\\u",
            drives: [{ path: "C:\\" }, { path: "D:\\" }, { path: "X:\\", real_path: "D:\\code" }],
            items: [
              { name: "proj", is_repo: true },
              { name: "other", is_repo: false },
            ],
          },
        };
      return { kind: "unreachable" };
    });
    const base = fakeHandlerDeps(nodes, () => 0);
    let deviceQueries = 0;
    let workspaceQueries = 0;
    const query: HandlerDeps["db"]["query"] = async <Row extends SqlRow = SqlRow>(sql: string, params?: readonly SqlValue[]): Promise<{ rows: readonly Row[]; count: number }> => {
      if (sql.includes("from devices")) {
        deviceQueries += 1;
        const rows: unknown[] = [
          {
            id: "dev-win",
            hardware_id: null,
            name: "PC",
            platform: "windows",
            arch: null,
            os_version: null,
            model: null,
            is_hub: false,
            last_seen_at: null,
            removed_at: null,
            version: 1,
            created_at: "2026-12-07T10:00:00.000Z",
          },
        ];
        return { rows: rows as readonly Row[], count: rows.length };
      }
      if (sql.includes("from device_workspaces")) {
        workspaceQueries += 1;
        expect(sql).toContain("where device_id = $1");
        const rows: unknown[] =
          params?.[0] === "dev-win"
            ? [
                { path: "c:/USERS/u/PROJ/", id: "ws-win" },
                { path: "d:/", id: "ws-drive" },
                { path: "d:/code/", id: "ws-code" },
              ]
            : [];
        return { rows: rows as readonly Row[], count: rows.length };
      }
      return { rows: [], count: 0 };
    };
    const db = { ...base.db, query };
    expect(await fsBrowse({ ...base, db }, { client: "c1", scope: "c:c1" }, { device: "dev-win" }, "windows")).toEqual({
      ok: true,
      value: {
        result: {
          path: "C:\\Users\\u",
          drives: [{ path: "C:\\" }, { path: "D:\\", workspace: "ws-drive" }, { path: "X:\\", workspace: "ws-code" }],
          items: [
            { name: "proj", is_repo: true, workspace: "ws-win" },
            { name: "other", is_repo: false },
          ],
        },
      },
    });
    expect(deviceQueries).toBe(0);
    expect(workspaceQueries).toBe(1);
  });
});

describe("hub/handlers/fs-downloads", () => {
  test("allocates download id, relays PUT /node/blobs to GET /fs/downloads with Range, auth, expiry and live streaming", async () => {
    let nowMs = Date.parse("2026-12-07T11:00:00.000Z");
    const root = makeTempDir();
    const store = new LocalFsBlobStore(root);
    let seq = 0;

    const { calls, nodes } = createFakeNodes((call) => {
      if (call.op === "fs/download" && typeof call.params === "object" && call.params !== null && !Array.isArray(call.params)) {
        const download = String(call.params.download);
        const path = String(call.params.path);
        if (path.includes("denied")) return { kind: "error", name: "path_denied", data: { name: "path_denied", retryable: false } };
        const size = path.includes("stream") ? 12 : 10;
        return {
          kind: "ok",
          result: { download, size, mime: "application/octet-stream", expires_at: new Date(nowMs + FS_DOWNLOAD_TTL_MS).toISOString() },
        };
      }
      return { kind: "unreachable" };
    });

    const registry = new FsDownloadRegistry({
      nodes,
      clock: { now: () => new Date(nowMs) },
      newId: () => `dl-${++seq}`,
      store,
    });

    // 1. Prepare allocates hub id and passes it to node `fs/download`.
    const prep = await registry.prepare("dev-1", { client: "c1", scope: "c:c1" }, { session: "s1", path: "/home/u/file.bin" });
    expect(prep).toEqual({
      ok: true,
      value: { result: { download: "dl-1", size: 10, mime: "application/octet-stream", expires_at: new Date(nowMs + FS_DOWNLOAD_TTL_MS).toISOString() } },
    });
    expect(calls[0]?.params).toEqual({ session: "s1", path: "/home/u/file.bin", download: "dl-1" });

    // Wrong node cannot PUT; valid node uploads 10 bytes (0600 file in 0700 dir); second PUT conflicts.
    const wrongPut = await handleNodeBlobPut(registry, { device: "dev-2" }, "dl-1", new Request("https://hub/node/blobs/dl-1", { method: "PUT", body: "0123456789" }));
    expect(wrongPut.status).toBe(403);

    const okPut = await handleNodeBlobPut(
      registry,
      { device: "dev-1" },
      "dl-1",
      new Request("https://hub/node/blobs/dl-1", { method: "PUT", body: "0123456789", headers: { "content-type": "application/octet-stream" } }),
    );
    expect(okPut.status).toBe(204);
    if (posixHost) {
      expect(statSync(join(root, ".downloads")).mode & 0o777).toBe(0o700);
      expect(statSync(join(root, ".downloads", "dl-1")).mode & 0o777).toBe(0o600);
    }

    const dupPut = await handleNodeBlobPut(registry, { device: "dev-1" }, "dl-1", new Request("https://hub/node/blobs/dl-1", { method: "PUT", body: "0123456789" }));
    expect(dupPut.status).toBe(409);

    // Client GET full (200), Range (206), unsatisfiable Range (416), and another client (403).
    const full = await handleClientFsDownloadGet(registry, { client: "c1" }, "dl-1", new Request("https://hub/fs/downloads/dl-1"));
    expect(full.status).toBe(200);
    expect(full.headers.get("accept-ranges")).toBe("bytes");
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await full.text()).toBe("0123456789");

    const partial = await handleClientFsDownloadGet(registry, { client: "c1" }, "dl-1", new Request("https://hub/fs/downloads/dl-1", { headers: { range: "bytes=2-5" } }));
    expect(partial.status).toBe(206);
    expect(partial.headers.get("content-range")).toBe("bytes 2-5/10");
    expect(await partial.text()).toBe("2345");

    const oob = await handleClientFsDownloadGet(registry, { client: "c1" }, "dl-1", new Request("https://hub/fs/downloads/dl-1", { headers: { range: "bytes=50-60" } }));
    expect(oob.status).toBe(416);
    expect(oob.headers.get("content-range")).toBe("bytes */10");

    const deniedGet = await handleClientFsDownloadGet(registry, { client: "c2" }, "dl-1", new Request("https://hub/fs/downloads/dl-1"));
    expect(deniedGet.status).toBe(403);

    // 2. Live streaming pass-through: client GET arrives BEFORE node PUT starts.
    const prepStream = await registry.prepare("dev-1", { client: "c1", scope: "c:c1" }, { session: "s1", path: "/home/u/stream.bin" });
    expect(prepStream.ok).toBe(true);
    const liveGetP = handleClientFsDownloadGet(registry, { client: "c1" }, "dl-2", new Request("https://hub/fs/downloads/dl-2"));
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("chunk1-"));
        controller.enqueue(new TextEncoder().encode("chunk"));
        controller.close();
      },
    });
    const put = handleNodeBlobPut(registry, { device: "dev-1" }, "dl-2", new Request("https://hub/node/blobs/dl-2", { method: "PUT", body }));
    const getRes = await liveGetP;
    expect(getRes.status).toBe(200);
    expect(await getRes.text()).toBe("chunk1-chunk");
    expect((await put).status).toBe(204);

    // 3. Node disconnecting while client waits returns 503 host_unreachable.
    expect((await registry.prepare("dev-1", { client: "c1", scope: "c:c1" }, { session: "s1", path: "/home/u/drop.bin" })).ok).toBe(true);
    const waitingGetP = handleClientFsDownloadGet(registry, { client: "c1" }, "dl-3", new Request("https://hub/fs/downloads/dl-3"));
    registry.onNodeDisconnected("dev-1");
    const dropped = await waitingGetP;
    expect(dropped.status).toBe(503);

    // 4. Expiry returns 410 expired and cleans up temp file; denied prepare cleans up slot.
    expect(await registry.prepare("dev-1", { client: "c1", scope: "c:c1" }, { session: "s1", path: "/home/u/denied.bin" })).toEqual({ ok: false, error: "path_denied" });
    nowMs += FS_DOWNLOAD_TTL_MS + 1;
    const expired = await handleClientFsDownloadGet(registry, { client: "c1" }, "dl-1", new Request("https://hub/fs/downloads/dl-1"));
    expect(expired.status).toBe(410);
  });

  test("bounds retained slots and cancels a stalled upload when the fake clock expires it", async () => {
    const root = makeTempDir();
    let nowMs = Date.parse("2026-12-07T11:00:00.000Z");
    let next = 0;
    const registry = new FsDownloadRegistry({
      nodes: {
        async call(_device, _op, params) {
          return { kind: "ok", result: { ...(typeof params === "object" ? params : {}), size: 2, mime: "text/plain", expires_at: new Date(nowMs + FS_DOWNLOAD_TTL_MS).toISOString() } };
        },
      },
      clock: { now: () => new Date(nowMs) },
      newId: () => "bounded-" + ++next,
      store: new LocalFsBlobStore(root),
      maxSlots: 1,
    });
    const prepare = () => registry.prepare("node", { client: "c1", scope: "c:c1" }, { session: "session", path: "/file" });
    expect(await prepare()).toMatchObject({ ok: true });
    expect(await prepare()).toEqual({ ok: false, error: "rate_limited" });

    const url = "https://hub/fs/downloads/bounded-1";
    const reading = handleClientFsDownloadGet(registry, { client: "c1" }, "bounded-1", new Request(url));
    const cancelled = Promise.withResolvers<void>();
    const input = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Uint8Array.of(1));
      },
      cancel: cancelled.resolve,
    });
    const put = handleNodeBlobPut(registry, { device: "node" }, "bounded-1", new Request("https://hub/node/blobs/bounded-1", { method: "PUT", body: input }));
    const output = (await reading).body?.getReader();
    if (output === undefined) throw new Error("no live download");
    expect(await output.read()).toEqual({ done: false, value: Uint8Array.of(1) });
    nowMs += FS_DOWNLOAD_TTL_MS;
    await registry.sweep();
    await cancelled.promise;
    expect((await put).status).toBe(410);
    await expect(output.read()).rejects.toThrow("expired");
    expect(existsSync(join(root, ".downloads", "bounded-1"))).toBe(false);
    expect(await prepare()).toMatchObject({ ok: true });
    await registry.close();
  });
});

describe("hub/handlers/fs-watch", () => {
  test("coalesces watches by (device, path), fans out _cove/fs/changed, and unwatches only on last subscriber", async () => {
    let nodeWatchSeq = 0;
    let clientWatchSeq = 0;
    const pushed: { conn: string; watch: string; paths: readonly string[] }[] = [];
    const { calls, nodes } = createFakeNodes((call) => {
      if (call.op === "fs/watch") return { kind: "ok", result: { watch: `nw-${++nodeWatchSeq}` } };
      if (call.op === "fs/unwatch") return { kind: "ok", result: {} };
      return { kind: "unreachable" };
    });

    const hub = new FsWatchHub({
      nodes,
      newId: () => `cw-${++clientWatchSeq}`,
      notify: (conn, params) => pushed.push({ conn, watch: params.watch, paths: params.paths }),
    });

    // Concurrent watches on same (device, path) with trailing slash variant open ONLY ONE node watch.
    const [w1, w2] = await Promise.all([hub.watch("dev-1", { conn: "conn-1" }, { session: "s1", path: "/repo/src/" }), hub.watch("dev-1", { conn: "conn-2" }, { session: "s1", path: "/repo/src" })]);
    expect(w1).toEqual({ ok: true, value: { result: { watch: "cw-1" } } });
    expect(w2).toEqual({ ok: true, value: { result: { watch: "cw-2" } } });
    expect(calls.filter((c) => c.op === "fs/watch")).toHaveLength(1);
    expect(hub.upstreamCount).toBe(1);

    // Fan-out delivers each subscriber's own watch id; spoofed device is ignored.
    hub.onNodeFsChanged("dev-2", "nw-1", ["/repo/src/a.ts"]);
    expect(pushed).toEqual([]);
    hub.onNodeFsChanged("dev-1", "nw-1", ["/repo/src/a.ts"]);
    expect(pushed).toEqual([
      { conn: "conn-1", watch: "cw-1", paths: ["/repo/src/a.ts"] },
      { conn: "conn-2", watch: "cw-2", paths: ["/repo/src/a.ts"] },
    ]);

    // Foreign unwatch is forbidden; first valid unwatch keeps node watch alive; last unwatch sends fs/unwatch.
    expect(await hub.unwatch({ conn: "conn-2" }, { watch: "cw-1" })).toEqual({ ok: false, error: "forbidden" });
    expect(await hub.unwatch({ conn: "conn-1" }, { watch: "cw-1" })).toEqual({ ok: true, value: { result: {} } });
    expect(calls.filter((c) => c.op === "fs/unwatch")).toHaveLength(0);
    expect(await hub.unwatch({ conn: "conn-2" }, { watch: "cw-2" })).toEqual({ ok: true, value: { result: {} } });
    expect(calls.filter((c) => c.op === "fs/unwatch")).toEqual([{ device: "dev-1", op: "fs/unwatch", params: { watch: "nw-1" }, request: undefined }]);
    expect(hub.upstreamCount).toBe(0);

    // Connection close and session archive clean up remaining watches and unwatch upstream.
    await hub.watch("dev-1", { conn: "conn-3" }, { session: "s1", path: "/repo/a" });
    await hub.watch("dev-1", { conn: "conn-4" }, { session: "s2", path: "/repo/b" });
    await hub.onConnectionClosed("conn-3");
    await hub.onSessionArchived("s2");
    expect(hub.upstreamCount).toBe(0);
    expect(calls.filter((c) => c.op === "fs/unwatch")).toHaveLength(3);

    // Node disconnect drops upstream state without calling fs/unwatch.
    await hub.watch("dev-1", { conn: "conn-5" }, { session: "s1", path: "/repo/c" });
    hub.onNodeDisconnected("dev-1");
    expect(hub.upstreamCount).toBe(0);
    expect(hub.subscriberCount).toBe(0);
    expect(calls.filter((c) => c.op === "fs/unwatch")).toHaveLength(3);
  });

  test("a connection that closes before fs/watch is answered never leaves an upstream watch", async () => {
    const opening = Promise.withResolvers<NodeAnswer>();
    const calls: NodeOp[] = [];
    const watches = new FsWatchHub({
      nodes: {
        async call(_device, op) {
          calls.push(op);
          return op === "fs/watch" ? opening.promise : { kind: "ok", result: {} };
        },
      },
      newId: () => "client-watch",
      notify: () => undefined,
    });
    const pending = watches.watch("node", { conn: "closed" }, { session: "session", path: "/repo" });
    await watches.onConnectionClosed("closed");
    opening.resolve({ kind: "ok", result: { watch: "node-watch" } });
    expect(await pending).toEqual({ ok: false, error: "not_found" });
    expect(calls).toEqual(["fs/watch", "fs/unwatch"]);
    expect(watches.upstreamCount).toBe(0);
    expect(watches.subscriberCount).toBe(0);
  });
});
