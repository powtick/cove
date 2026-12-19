// Block 1 B5 M7 hub handlers: node/create_join, node/remove (including re-join revival with same device_id &
// host_id), fs/browse and repo/add.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { AddressLimiter } from "../../../src/hub/auth/limiter.js";
import { insertClient } from "../../../src/hub/db/repos/clients.js";
import { getDevice, insertDevice } from "../../../src/hub/db/repos/devices.js";
import { getNode, insertNode } from "../../../src/hub/db/repos/nodes.js";
import { insertSession } from "../../../src/hub/db/repos/session-writes.js";
import { insertSettings } from "../../../src/hub/db/repos/settings.js";
import { replaceWorkspaces } from "../../../src/hub/db/repos/workspaces.js";
import { ResourceBoard } from "../../../src/hub/devices/resources.js";
import { initialSettings } from "../../../src/hub/domain/settings.js";
import type { Caller, Commit, HandlerDeps, NodeAnswer, NodeCalls } from "../../../src/hub/handlers/context.js";
import { fsBrowse, repoAdd } from "../../../src/hub/handlers/fs.js";
import { nodeCreateJoin, nodeRemove } from "../../../src/hub/handlers/nodes.js";
import { authenticateNode } from "../../../src/hub/nodes/authenticate.js";
import { enrollNode } from "../../../src/hub/nodes/enroll.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { openSchemaDatabase } from "../../db/database.js";

const NOW = new Date("2026-12-07T10:00:00.000Z");
const FP = `${"C".repeat(43)}=`;
const alex: Caller = { client: "cl-alex", scope: "c:cl-alex" };

const cleanup = new AsyncDisposableStack();
let db: SqlDatabase;
let seq = 1;
const nextId = () => `0190m2a0-0000-7000-8000-${String(seq++).padStart(12, "0")}`;
const detBytes = (seed: number) => (n: number) => Uint8Array.from({ length: n }, (_, i) => (seed + i * 7) & 0xff);

function makeDeps(extra?: { readonly commit?: Commit }): HandlerDeps {
  return {
    db,
    clock: { now: () => NOW },
    newId: nextId,
    live: { node: () => ({ online: true }), clientOnline: () => false, resources: new ResourceBoard() },
    hub: { id: "hub-1", version: "0.2.0", install: "direct", addrs: ["10.0.0.5:47600"], fingerprint: FP },
    cursor: () => ({ epoch: 1, seq: 3 }),
    backups: { start: async () => "started" },
    dirWritable: async () => true,
    ...(extra?.commit === undefined ? {} : { commit: extra.commit }),
  };
}

function unwrap<T>(out: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!out.ok) throw new Error(`expected ok, got ${out.error}`);
  return out.value;
}

beforeAll(async () => {
  const harness = cleanup.use(await openSchemaDatabase());
  db = harness.db;
  await insertSettings(db, initialSettings({ name: "Lab", backup_path: "/data/backups", recovery: "random" }), NOW);

  await insertDevice(db, { id: "dev-hub", name: "Hub Box", hardware_id: "hw-hub", platform: "linux", is_hub: true }, NOW);
  await insertNode(db, { device_id: "dev-hub", host_id: "host-hub", version: "0.2.0", protocol: 1, install: "direct" }, NOW);

  await insertDevice(db, { id: "dev-phone", name: "Alex Phone", hardware_id: null, platform: "ios" }, NOW);
  await insertClient(db, { id: "cl-alex", device_id: "dev-phone", kind: "ios", app_version: "0.2.0" }, NOW);

  await insertDevice(db, { id: "dev-linux", name: "Build NAS", hardware_id: "hw-linux", platform: "linux" }, NOW);
  await insertNode(db, { device_id: "dev-linux", host_id: "host-linux", version: "0.2.0", protocol: 1, install: "direct" }, NOW);
});

afterAll(() => cleanup.disposeAsync());

describe("node/create_join and node/remove (+ re-join revival)", () => {
  test("create_join generates a pinned install command and enroll -> remove -> re-join revives the same device_id and host_id", async () => {
    let commitUsed = 0;
    const commit: Commit = (work) => {
      commitUsed++;
      return db.transaction(work);
    };
    const join1 = unwrap(await nodeCreateJoin({ ...makeDeps({ commit }), randomBytes: detBytes(11) }, alex, { request_id: "req-j1" }));
    expect(commitUsed).toBe(1);
    expect(join1.result.command).toContain(`--pinnedpubkey 'sha256//${FP}'`);
    expect(join1.result.windows_command).toBe(`curl.exe -q -fsS -k --pinnedpubkey 'sha256//${FP}' 'https://10.0.0.5:47600/install.ps1' | Out-String | iex`);
    expect(join1.result.command).toEndWith("https://10.0.0.5:47600/install.sh | sh");
    expect(join1.result.command).not.toContain(join1.result.token);
    expect(join1.result.expires_at).toBe(new Date(NOW.getTime() + 10 * 60_000).toISOString());

    const token1 = join1.result.token;
    const limiter = new AddressLimiter();
    const enrolled1 = unwrap(
      await enrollNode(
        {
          db,
          clock: { now: () => NOW },
          newId: nextId,
          randomBytes: detBytes(22),
          limiter,
          hub: { id: "hub-1", addrs: ["10.0.0.5:47600"], fingerprint: FP },
        },
        { token: token1, node_version: "0.2.0", hostname: "Mac Mini", platform: "macos", arch: "arm64", os_version: "26.0", hardware_id: "hw-mini-1", install: "direct" },
        "10.0.0.9",
      ),
    );
    expect((await authenticateNode(db, enrolled1.credential)).kind).toBe("node");

    // Seed an active session on that node.
    const sessId = "0190s000-0000-7000-8000-000000000001";
    await insertSession(db, { id: sessId, device: enrolled1.device_id, created_by: { kind: "device", device: "dev-phone", client: "cl-alex" } }, NOW);

    // Hub device cannot be removed.
    expect(await nodeRemove(makeDeps(), alex, { request_id: "req-r0", device: "dev-hub" })).toEqual({ ok: false, error: "is_hub_device" });
    // Client-only device has no node.
    expect(await nodeRemove(makeDeps(), alex, { request_id: "req-r1", device: "dev-phone" })).toEqual({ ok: false, error: "not_found" });

    // Remove the node: archives the session, finishes device; the rest is the retirement's.
    const removed = unwrap(await nodeRemove(makeDeps({ commit }), alex, { request_id: "req-r2", device: enrolled1.device_id }));
    expect(removed.result.ended_sessions).toBe(1);
    expect(removed.effects?.remove_nodes).toEqual([enrolled1.device_id]);
    expect(removed.effects?.sessions).toEqual([sessId]);

    // Credential is revoked (the node still presenting it is told it was removed), device finished (removed_at set).
    expect((await authenticateNode(db, enrolled1.credential)).kind).toBe("removed");
    expect(await getDevice(db, enrolled1.device_id)).toBeUndefined();
    expect((await getNode(db, enrolled1.device_id))?.removed_at).not.toBeNull();

    // Re-join the same machine (same hardware_id) -> revives original device_id & host_id; historical session stays linked!
    const join2 = unwrap(await nodeCreateJoin({ ...makeDeps(), randomBytes: detBytes(33) }, alex, { request_id: "req-j2" }));
    const token2 = join2.result.token;
    const enrolled2 = unwrap(
      await enrollNode(
        {
          db,
          clock: { now: () => NOW },
          newId: nextId,
          randomBytes: detBytes(44),
          limiter,
          hub: { id: "hub-1", addrs: ["10.0.0.5:47600"], fingerprint: FP },
        },
        { token: token2, node_version: "0.2.1", hostname: "Mac Mini", platform: "macos", arch: "arm64", os_version: "26.1", hardware_id: "hw-mini-1", install: "direct" },
        "10.0.0.9",
      ),
    );
    expect(enrolled2.device_id).toBe(enrolled1.device_id);
    expect(enrolled2.host_id).toBe(enrolled1.host_id);
    expect((await getDevice(db, enrolled2.device_id))?.removed_at).toBeNull();
    expect((await getNode(db, enrolled2.device_id))?.removed_at).toBeNull();
    // Back on the domain, the credential the removal revoked is refused.
    expect((await authenticateNode(db, enrolled1.credential)).kind).toBe("invalid");
    expect((await authenticateNode(db, enrolled2.credential)).kind).toBe("node");
    const histSession = (await db.query("select node_device_id, archived_at from sessions where id = $1", [sessId])).rows[0];
    expect(histSession?.node_device_id).toBe(enrolled1.device_id);
    expect(histSession?.archived_at).not.toBeNull();
  });
});

describe("fs/browse, repo/add and M7 topics", () => {
  test("fs/browse matches the current directory and page entries to this device's registered roots", async () => {
    const root = { id: "parent", device: "dev-linux", kind: "dir" as const, name: "projects", path: "/projects", worktrees: [] };
    const imported = { ...root, id: "notes", name: "notes", path: "/projects/notes" };
    await replaceWorkspaces(db, root.device, [root, imported], NOW);
    await replaceWorkspaces(db, "dev-hub", [{ ...root, id: "remote", path: "/projects/code" }], NOW);
    const nodes: NodeCalls = {
      call: async () => ({
        kind: "ok",
        result: {
          path: "/projects",
          items: [
            { name: "notes", is_repo: false },
            { name: "notes-link", is_repo: false, real_path: imported.path },
            { name: "code", is_repo: true },
          ],
          next: "notes-link",
        },
      }),
    };
    const page = unwrap(await fsBrowse({ ...makeDeps(), nodes }, alex, { device: root.device, path: "/project-link", after: "a" }));
    expect(page.result).toEqual({
      path: root.path,
      workspace: root.id,
      items: [
        { name: "notes", is_repo: false, workspace: imported.id },
        { name: "notes-link", is_repo: false, workspace: imported.id },
        { name: "code", is_repo: true },
      ],
      next: "notes-link",
    });
  });

  test("fs/browse and repo/add forward verbatim to target node and propagate node errors", async () => {
    const seen: { device: string; op: string; params: unknown }[] = [];
    let nextAnswer: NodeAnswer = { kind: "ok", result: { path: "/home/alex", items: [{ name: "cove", is_repo: true }] } };
    const nodes: NodeCalls = {
      async call(device, op, params) {
        seen.push({ device, op, params });
        return nextAnswer;
      },
    };
    const deps = { ...makeDeps(), nodes };

    const browsed = unwrap(await fsBrowse(deps, alex, { device: "dev-linux", path: "/home/alex", limit: 20 }));
    expect(browsed.result).toEqual({ path: "/home/alex", items: [{ name: "cove", is_repo: true }] });
    expect(seen[0]).toEqual({ device: "dev-linux", op: "fs/browse", params: { device: "dev-linux", path: "/home/alex", limit: 20 } });

    nextAnswer = { kind: "error", name: "path_denied", data: { name: "path_denied", retryable: false } };
    expect(await fsBrowse(deps, alex, { device: "dev-linux", path: "/home/alex/.ssh" })).toEqual({ ok: false, error: "path_denied" });

    nextAnswer = {
      kind: "ok",
      result: { workspace: { id: "ws-1", device: "dev-linux", kind: "git", name: "cove", path: "/home/alex/cove", worktrees: [] } },
    };
    const added = unwrap(await repoAdd(deps, alex, { device: "dev-linux", path: "/home/alex/cove" }));
    expect(added.result.workspace.id).toBe("ws-1");
    expect(seen[2]).toEqual({ device: "dev-linux", op: "repo/add", params: { device: "dev-linux", path: "/home/alex/cove" } });

    nextAnswer = { kind: "unreachable" };
    expect(await repoAdd(deps, alex, { device: "dev-linux", path: "/home/alex/cove" })).toEqual({ ok: false, error: "host_unreachable" });
  });
});
