// B7 acceptance through authenticated wire peers, the real hub and NodeRuntime, with no external services.
import { expect, test } from "bun:test";
import { mkdir, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isJsonObject, utf8Decode } from "@agent-bridge/protocol";

import { HttpErrorBodySchema, NOTIFICATIONS, OPS, opMethod } from "../../src/ops/index.js";
import type { HubToNode } from "../../src/ops/node-control.js";
import { sha256Hex } from "../../src/platform/crypto.js";
import type { NodeHttpClient, NodeUploadRequest } from "../../src/platform/http.js";
import { createBunCommandRunner } from "../../src/platform/process.js";
import type { FsWatchFactory } from "../../src/platform/watch.js";
import { FS_CHUNK_BYTES, FS_DOWNLOAD_CHUNK_BYTES, FS_DOWNLOAD_TTL_MS, FS_EDIT_MAX_BYTES, FS_WATCH_COALESCE_MS, NODE_TICK_INTERVAL_MS } from "../../src/shared/constants.js";
import { probeAgent, RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { type ContractPeer, expectError, readResult } from "./case.js";
import { ids, now } from "./fixtures.js";
import { clientSecret, nodeSecret } from "./hub-fixture.js";

const device = ids.personalDevice;
const runner = createBunCommandRunner();
const gitEnv = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Cove Fixture",
  GIT_AUTHOR_EMAIL: "fixture@example.invalid",
  GIT_COMMITTER_NAME: "Cove Fixture",
  GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  GIT_AUTHOR_DATE: now,
  GIT_COMMITTER_DATE: now,
};
const git = (args: readonly string[], cwd?: string) => runner.exec("git", args, { ...(cwd === undefined ? {} : { cwd }), env: gitEnv });
const fsChanged = opMethod("fs/changed");
const writeA = "b7-write-a";
const writeB = "b7-write-b";

async function startFiles(f: RealHubNodeFixture, options?: { readonly httpClient?: NodeHttpClient; readonly watchFactory?: FsWatchFactory }) {
  const repo = join(f.homeDir, "repo");
  await mkdir(repo);
  await writeFile(join(repo, "script.txt"), "original\n");
  await writeFile(join(repo, "trash.txt"), "tracked\n");
  for (const args of [
    ["init", "-b", "main"],
    ["add", "."],
    ["commit", "-m", "fixture"],
  ]) {
    const out = await git(args, repo);
    expect(out.exitCode, out.stderr).toBe(0);
  }
  await f.startHub();
  const node = await f.startNode({
    runner: {
      exec(program, args) {
        return program === "git" ? git(args) : Promise.resolve({ exitCode: 127, stdout: "", stderr: "", notFound: true });
      },
    },
    ...options,
  });
  await f.waitForLinks(node);
  const client = await f.openOwner();
  const launch = Promise.withResolvers<boolean>();
  const off = node.bridge.onInput((input) => {
    if (input.type === "launch_result") launch.resolve(input.ok);
  });
  try {
    const { workspace } = readResult(await client.call(opMethod("repo/add"), { device, path: repo }), OPS["repo/add"].result);
    const listed = readResult(await client.call(opMethod("worktree/list"), { device }), OPS["worktree/list"].result);
    expect(listed.items).toContainEqual(workspace);
    const result = readResult(await client.call(opMethod("session/create"), { request_id: ids.request, device, agent: probeAgent, place: { workspace: workspace.id } }), OPS["session/create"].result);
    expect(await launch.promise).toBe(true);
    return { client, node, repo, workspace, session: result.session.id };
  } catch (error) {
    await client.peer.close();
    throw error;
  } finally {
    off();
  }
}

function nodeCalls(f: RealHubNodeFixture, op: string): Extract<HubToNode, { type: "op_call" }>[] {
  return f.wire.down.flatMap((frame) => (frame.type === "op_call" && frame.op === op ? [frame] : []));
}

async function requireHttpError(response: Response, status: number, name: string): Promise<void> {
  expect(response.status).toBe(status);
  expect(HttpErrorBodySchema.parse(await response.json()).error.name).toBe(name);
}

function transportRequest(path: string, token: string, range?: string): Request {
  const headers = { authorization: "Bearer " + token, ...(range === undefined ? {} : { range }) };
  return new Request("https://contract.invalid" + path, { headers });
}

async function checkPathPolicy(f: RealHubNodeFixture, client: Awaited<ReturnType<RealHubNodeFixture["openOwner"]>>, repo: string, session: string) {
  const protectedDir = join(f.homeDir, ".ssh");
  await mkdir(protectedDir);
  await writeFile(join(protectedDir, "fixture.txt"), "local fixture only");
  const alias = join(repo, "private-link");
  await symlink(protectedDir, alias);
  for (const path of [protectedDir, alias]) {
    expectError(await client.call(opMethod("fs/browse"), { device, path }), "path_denied");
    expectError(await client.call(opMethod("repo/add"), { device, path }), "path_denied");
    expectError(await client.call(opMethod("fs/read"), { session, path: join(path, "fixture.txt") }), "path_denied");
  }
  const outside = join(dirname(f.homeDir), "outside.txt");
  await writeFile(outside, "read only");
  const out = readResult(await client.call(opMethod("fs/read"), { session, path: outside }), OPS["fs/read"].result);
  expect(out.editable).toBe(false);
  expectError(await client.call(opMethod("fs/write"), { session, path: outside, base_version: out.version, text: "new", request_id: "b7-outside" }), "read_only_path");
  expectError(await client.call(opMethod("fs/trash"), { session, path: outside }), "read_only_path");
  expect(await readFile(outside, "utf8")).toBe("read only");

  const large = join(repo, "large.txt");
  await writeFile(large, "a".repeat(FS_EDIT_MAX_BYTES) + "z");
  const block = readResult(await client.call(opMethod("fs/read"), { session, path: large, offset: FS_EDIT_MAX_BYTES, length: 1 }), OPS["fs/read"].result);
  expect(block).toMatchObject({ editable: false, binary: false, total_bytes: FS_EDIT_MAX_BYTES + 1, content_base64: Buffer.from("z").toString("base64"), eof: true });
}

test("B7 file panel through the gateway enforces path policy, claims concurrent writes and publishes Git marks", async () => {
  const f = await RealHubNodeFixture.create();
  try {
    const { client, repo, workspace, session } = await startFiles(f);
    const other = await f.openClient("recipient");
    const second = await f.openOwner();
    try {
      const listed = readResult(await client.call(opMethod("fs/browse"), { device }), OPS["fs/browse"].result);
      expect(listed.items).toContainEqual({ name: "repo", is_repo: true, workspace: workspace.id });
      const selected = readResult(await client.call(opMethod("fs/browse"), { device, path: repo }), OPS["fs/browse"].result);
      expect(selected.workspace).toBe(workspace.id);
      // Another paired client of the same user can use the file panel too.
      readResult(await other.call(opMethod("fs/list"), { session, path: repo }), OPS["fs/list"].result);
      await checkPathPolicy(f, client, repo, session);

      const path = join(repo, "script.txt");
      const read = readResult(await client.call(opMethod("fs/read"), { session, path }), OPS["fs/read"].result);
      expect(utf8Decode(Buffer.from(read.content_base64, "base64"))).toBe("original\n");
      const common = { session, path, base_version: read.version };
      const edits = [
        { ...common, request_id: writeA, text: "edit a\n" },
        { ...common, request_id: writeB, text: "edit b\n" },
      ] as const;
      const replies = await Promise.all([client.call(opMethod("fs/write"), edits[0]), second.call(opMethod("fs/write"), edits[1])]);
      const winner = replies[0].error === undefined ? 0 : 1;
      const version = readResult(replies[winner], OPS["fs/write"].result).version;
      expectError(replies[winner === 0 ? 1 : 0], "file_changed", { current_version: version });
      expect(version).toBe(sha256Hex(edits[winner].text));
      expect(await readFile(path, "utf8")).toBe(edits[winner].text);
      expect(readResult(await client.call(opMethod("fs/write"), edits[winner]), OPS["fs/write"].result)).toEqual({ version });
      expect(nodeCalls(f, "fs/write").filter((msg) => msg.request_id === edits[winner].request_id)).toEqual([expect.objectContaining({ request_id: edits[winner].request_id, params: edits[winner] })]);
      const claimed = readResult(await client.call(opMethod("request/get"), { request_id: edits[winner].request_id }), OPS["request/get"].result);
      expect(claimed).toMatchObject({ state: "done", result: { version } });

      const trash = join(repo, "trash.txt");
      readResult(await client.call(opMethod("fs/trash"), { session, path: trash }), OPS["fs/trash"].result);
      await expect(stat(trash)).rejects.toMatchObject({ code: "ENOENT" });
      const gitStatus = readResult(await client.call(opMethod("fs/git_status"), { session }), OPS["fs/git_status"].result);
      expect(gitStatus.items).toEqual(
        expect.arrayContaining([
          { path, status: "M" },
          { path: trash, status: "D" },
        ]),
      );
      const list = readResult(await client.call(opMethod("fs/list"), { session, path: repo, only_changed: true }), OPS["fs/list"].result);
      expect(list.items).toEqual(expect.arrayContaining([expect.objectContaining({ path, git: "M" }), expect.objectContaining({ path: trash, git: "D" })]));
      const diff = readResult(await client.call(opMethod("fs/git_diff"), { session, path }), OPS["fs/git_diff"].result);
      expect(diff.hunks.flatMap((hunk) => hunk.lines)).toEqual(expect.arrayContaining(["-original", "+" + edits[winner].text.trim()]));
      const audit = await f.db.query("select op, request_id, outcome from audit_log where outcome = 'ok' and op in ($1,$2,$3) order by op", [
        opMethod("repo/add"),
        opMethod("fs/trash"),
        opMethod("fs/write"),
      ]);
      expect(audit.rows).toEqual([
        { op: opMethod("fs/trash"), request_id: null, outcome: "ok" },
        { op: opMethod("fs/write"), request_id: edits[winner].request_id, outcome: "ok" },
        { op: opMethod("repo/add"), request_id: null, outcome: "ok" },
      ]);
    } finally {
      await second.peer.close();
      await other.peer.close();
      await client.peer.close();
    }
  } finally {
    await f.close();
  }
});

test("B7 chunked saves publish once with the read version, even if the receipt is lost", async () => {
  const f = await RealHubNodeFixture.create();
  try {
    const { client, repo, session } = await startFiles(f);
    const path = join(repo, "script.txt");
    const read = readResult(await client.call(opMethod("fs/read"), { session, path }), OPS["fs/read"].result);
    expect(read.fs_edit_max_bytes).toBe(FS_EDIT_MAX_BYTES);
    const source = "x".repeat(FS_CHUNK_BYTES - 2) + "🦦";
    const bytes = Buffer.from(source);
    const part = { session, path, total_bytes: bytes.length };
    const chunk = opMethod("fs/write_chunk");
    const result = OPS["fs/write_chunk"].result;
    const { upload } = readResult(await client.call(chunk, { ...part, offset: 0, content_base64: bytes.subarray(0, FS_CHUNK_BYTES).toString("base64") }), result);
    const save = { session, path, upload, request_id: writeA, base_version: read.version };
    const last = { ...part, upload, offset: FS_CHUNK_BYTES, content_base64: bytes.subarray(FS_CHUNK_BYTES).toString("base64") };
    expectError(await client.call(chunk, { ...last, offset: 1 }), "invalid_params");
    expectError(await client.call(opMethod("fs/write"), { ...save, request_id: writeB }), "invalid_params");
    expect(await readFile(path, "utf8")).toBe("original\n");
    expect(readResult(await client.call(chunk, last), result)).toEqual({ upload, offset: bytes.length });
    for (let i = 0; i < 2; i++) {
      expect(readResult(await client.call(opMethod("fs/write"), save), OPS["fs/write"].result).version).toBe(sha256Hex(source));
    }
    expect(await readFile(path, "utf8")).toBe(source);
    const first = readResult(await client.call(opMethod("fs/read"), { session, path, length: FS_EDIT_MAX_BYTES }), OPS["fs/read"].result);
    expect(first.eof).toBe(false);
    expect(Buffer.from(first.content_base64, "base64").equals(bytes.subarray(0, FS_CHUNK_BYTES))).toBe(true);
    expect(nodeCalls(f, "fs/write").filter((msg) => msg.request_id === writeA)).toHaveLength(1);
    await client.peer.close();
  } finally {
    await f.close();
  }
});

function blobRelay(f: RealHubNodeFixture) {
  const captured = Promise.withResolvers<NodeUploadRequest>();
  const send = Promise.withResolvers<void>();
  const sendFirst = Promise.withResolvers<void>();
  const sendRest = Promise.withResolvers<void>();
  const completed = Promise.withResolvers<number>();
  const client: NodeHttpClient = {
    async download() {
      throw new Error("the node should upload, not download, file-panel content");
    },
    async upload(request) {
      captured.resolve(request);
      await send.promise;
      const iter = request.body[Symbol.asyncIterator]();
      let first = true;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          await (first ? sendFirst.promise : sendRest.promise);
          first = false;
          const next = await iter.next();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        async cancel() {
          await iter.return?.();
        },
      });
      const response = await f.http(
        new Request(request.url, {
          method: "PUT",
          headers: { authorization: "Bearer " + request.bearerToken, "content-type": request.contentType ?? "application/octet-stream" },
          body,
        }),
      );
      completed.resolve(response.status);
      return { ok: response.ok, status: response.status };
    },
  };
  return { client, captured, send, sendFirst, sendRest, completed };
}

test("B7 the real node's verified file streams through authenticated HTTP, then supports Range", async () => {
  const f = await RealHubNodeFixture.create();
  const relay = blobRelay(f);
  try {
    const { client, node, repo, session } = await startFiles(f, { httpClient: relay.client });
    try {
      const path = join(repo, "文件.bin");
      const payload = new Uint8Array(FS_DOWNLOAD_CHUNK_BYTES + 3).fill(19);
      payload[0] = 0;
      await writeFile(path, payload);
      const result = readResult(await client.call(opMethod("fs/download"), { session, path }), OPS["fs/download"].result);
      expect(result).toMatchObject({ size: payload.byteLength, mime: "application/octet-stream" });
      const put = await relay.captured.promise;
      expect(new URL(put.url).pathname).toBe("/node/blobs/" + result.download);
      expect(put.bearerToken).toBe(nodeSecret(device));
      const route = "/fs/downloads/" + result.download;
      const get = (token: string, range?: string) => f.http(transportRequest(route, token, range));
      // A file-panel download is a temporary slot of the client that asked for it, not shared content.
      await requireHttpError(await get(clientSecret("recipient")), 403, "forbidden");
      await requireHttpError(await get(nodeSecret(device)), 401, "invalid_credentials");
      const tryPut = (token: string) => f.http(new Request(put.url, { method: "PUT", headers: { authorization: "Bearer " + token }, body: "fixture" }));
      await requireHttpError(await tryPut(clientSecret("owner")), 401, "invalid_credentials");
      await requireHttpError(await tryPut(nodeSecret(ids.otherDevice)), 403, "forbidden");

      const response = get(clientSecret("owner"));
      relay.send.resolve();
      const live = await response;
      expect(live.status).toBe(200);
      expect(live.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''" + encodeURIComponent("文件.bin"));
      const reader = live.body?.getReader();
      if (reader === undefined) throw new Error("missing download body");
      relay.sendFirst.resolve();
      expect(await reader.read()).toEqual({ done: false, value: payload.subarray(0, FS_DOWNLOAD_CHUNK_BYTES) });
      relay.sendRest.resolve();
      expect(await reader.read()).toEqual({ done: false, value: payload.subarray(FS_DOWNLOAD_CHUNK_BYTES) });
      expect((await reader.read()).done).toBe(true);
      expect(await relay.completed.promise).toBe(204);
      await node.fsOps.idle();

      const full = await get(clientSecret("owner"));
      expect(full.status).toBe(200);
      expect(new Uint8Array(await full.arrayBuffer())).toEqual(payload);
      const part = await get(clientSecret("owner"), "bytes=2-4");
      expect(part.status).toBe(206);
      expect(part.headers.get("content-range")).toBe("bytes 2-4/" + payload.length);
      expect(new Uint8Array(await part.arrayBuffer())).toEqual(payload.subarray(2, 5));
      const empty = await get(clientSecret("owner"), "bytes=" + payload.length + "-");
      expect(empty.status).toBe(416);
      expect(empty.headers.get("content-range")).toBe("bytes */" + payload.length);

      const spool = join(dirname(f.homeDir), ".downloads", result.download);
      expect((await stat(spool)).size).toBe(payload.length);
      await f.scheduler.advanceBy(FS_DOWNLOAD_TTL_MS);
      await f.hub.idle();
      await expect(stat(spool)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await client.peer.close();
    }
  } finally {
    relay.send.resolve();
    relay.sendFirst.resolve();
    relay.sendRest.resolve();
    await f.close();
  }
});

class ManualWatch implements FsWatchFactory {
  readonly opened: string[] = [];
  #emit: ((name?: string) => void) | undefined;
  #closed = Promise.withResolvers<void>();

  watch(path: string, emit: (name: string | undefined) => void) {
    this.opened.push(path);
    this.#emit = emit;
    this.#closed = Promise.withResolvers<void>();
    return {
      close: () => {
        this.#emit = undefined;
        this.#closed.resolve();
      },
    };
  }

  emit(name: string): void {
    if (!this.#emit) throw new Error("no local watcher");
    this.#emit(name);
  }

  closed() {
    return this.#closed.promise;
  }
}

function fileChanges(peer: ContractPeer) {
  return peer.drain().flatMap((message) => (isJsonObject(message) && message.method === fsChanged ? [NOTIFICATIONS["fs/changed"].params.parse(message.params)] : []));
}

test("B7 watches coalesce, fan out per connection, and disappear on final disconnect, archive or node loss", async () => {
  const f = await RealHubNodeFixture.create();
  const watcher = new ManualWatch();
  const peers: ContractPeer[] = [];
  try {
    const { client, node, repo, session } = await startFiles(f, { watchFactory: watcher });
    const second = await f.openOwner();
    peers.push(client.peer, second.peer);
    const first = readResult(await client.call(opMethod("fs/watch"), { session, path: repo }), OPS["fs/watch"].result);
    const again = readResult(await second.call(opMethod("fs/watch"), { session, path: repo + "/" }), OPS["fs/watch"].result);
    expect(again.watch).not.toBe(first.watch);
    expect(watcher.opened).toEqual([repo]);
    expect(nodeCalls(f, "fs/watch")).toHaveLength(1);
    expectError(await second.call(opMethod("fs/unwatch"), first), "forbidden");

    watcher.emit("script.txt");
    watcher.emit("script.txt");
    await f.scheduler.advanceBy(FS_WATCH_COALESCE_MS);
    await f.wire.waitFor(() => f.wire.up.some((msg) => msg.type === "fs_changed"));
    await f.wire.settled();
    // Each RPC drains the gateway's transport queue before returning.
    await Promise.all([client.call("ping", {}), second.call("ping", {})]);
    expect(fileChanges(client.peer)).toEqual([{ watch: first.watch, paths: [join(repo, "script.txt")] }]);
    expect(fileChanges(second.peer)).toEqual([{ watch: again.watch, paths: [join(repo, "script.txt")] }]);

    const initialClose = watcher.closed();
    await client.peer.close();
    expect(nodeCalls(f, "fs/unwatch")).toHaveLength(0);
    await second.peer.close();
    await initialClose;
    expect(nodeCalls(f, "fs/unwatch")).toHaveLength(1);

    const later = await f.openOwner();
    peers.push(later.peer);
    const own = readResult(await later.call(opMethod("fs/watch"), { session, path: repo }), OPS["fs/watch"].result);
    readResult(await later.call(opMethod("fs/unwatch"), own), OPS["fs/unwatch"].result);
    expect(nodeCalls(f, "fs/unwatch")).toHaveLength(2);

    const beforeArchive = readResult(await later.call(opMethod("fs/watch"), { session, path: repo }), OPS["fs/watch"].result);
    const archivedClose = watcher.closed();
    const closed = Promise.withResolvers<void>();
    const off = node.bridge.onInput((input) => {
      if (input.type === "close_session" && input.session === session) closed.resolve();
    });
    f.exitTerminal(session);
    await closed.promise;
    off();
    await f.scheduler.advanceBy(NODE_TICK_INTERVAL_MS);
    await archivedClose;
    expectError(await later.call(opMethod("fs/unwatch"), beforeArchive), "not_found");
    const list = readResult(await later.call(opMethod("session/list"), { archived: true }), OPS["session/list"].result);
    expect(list.items.some((item) => item.summary.id === session)).toBe(true);

    // An archived session can be viewed again. Its new watch ends when the node disconnects.
    const last = readResult(await later.call(opMethod("fs/watch"), { session, path: repo }), OPS["fs/watch"].result);
    await node.stop();
    await watcher.closed();
    await f.wire.settled();
    expect(nodeCalls(f, "fs/unwatch")).toHaveLength(3);
    expect(f.hub.fsWatches.subscriberCount).toBe(0);
    expectError(await later.call(opMethod("fs/unwatch"), last), "not_found");
  } finally {
    for (const peer of peers) await peer.close();
    await f.close();
  }
});
