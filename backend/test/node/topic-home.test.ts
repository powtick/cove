import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JsonValue } from "@agent-bridge/protocol";
import { PathPolicy, resolveCanonicalPath } from "../../src/node/fs/policy.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { inHome } from "../../src/node/topics/files.js";
import { swapHome, TopicHomes } from "../../src/node/topics/home.js";
import { WorktreeOps } from "../../src/node/worktrees/ops.js";
import { RepoRegistry } from "../../src/node/worktrees/repos.js";
import { WorktreeScanner } from "../../src/node/worktrees/scanner.js";
import { createBunCommandRunner } from "../../src/platform/process.js";
import { FS_CHUNK_BYTES } from "../../src/shared/constants.js";
import { HomeChunk, HomeReply } from "../../src/shared/topic-home.js";
import { FakeClock } from "./helpers.js";

let root: string;
const dir = (device: string) => join(root, device, ".cove", "topics", "t");
async function node(device: string, git = false) {
  const home = join(root, device);
  await mkdir(home, { recursive: true });
  const runner = git ? createBunCommandRunner() : { exec: async () => ({ stdout: "", stderr: "", exitCode: 127, notFound: true }) };
  const clock = new FakeClock();
  const nodeDir = join(home, ".cove", "node");
  await mkdir(nodeDir, { recursive: true });
  let seq = 0;
  const repos = new RepoRegistry({
    topicsDir: await resolveCanonicalPath(join(home, ".cove", "topics")),
    path: join(nodeDir, "repos.json"),
    clock,
    generateId: () => (++seq === 1 ? "w" : "w-" + seq),
  });
  const liveSessionsForPath = () => 0;
  const scanner = new WorktreeScanner({ deviceId: device, repos, runner, worktreesDir: join(home, "worktrees"), liveSessionsForPath });
  const ledger = new RequestLedger({ path: join(nodeDir, "requests.json"), clock });
  const pathPolicy = new PathPolicy({ homeDir: home, nodeDir, platform: "linux" });
  const ops = new WorktreeOps({ repos, scanner, ledger, runner, liveSessionsForPath, pathPolicy });
  const homes = new TopicHomes(home, runner, ops);
  return Object.assign((step: JsonValue) => homes.call({ topic: "t", transfer: "transfer", step }), { scanner, repos, ops });
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cove-home-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
const ensure = { action: "ensure", name: "设计 $&", existing: true };
async function fresh(call: Awaited<ReturnType<typeof node>>) {
  const result = await call(ensure);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return HomeReply.parse(result.result);
}
test("a home registered before the first project has no project position and cannot be moved", async () => {
  const call = await node("d");
  const home = await fresh(call);
  const add = async (path: string) => call.ops.addRepo({ device: "d", path });
  const registered = await add(home.path);
  expect(registered).toMatchObject({ ok: true, result: { workspace: { home_topic: "t" } } });
  expect(registered).not.toHaveProperty("result.workspace.position");
  for (const [position, name] of ["one", "two"].entries()) {
    const path = join(root, "d", name);
    await mkdir(path);
    expect(await add(path)).toMatchObject({ ok: true, result: { workspace: { position } } });
  }
  const order = () => call.repos.list().map((entry) => entry.id);
  expect(order()).toEqual(["w-2", "w-3", "w"]);
  expect(await call.repos.move("w", "w-2")).toBe(false);
  expect(await call.repos.move("w-2", "w")).toBe(false);
  expect(await call.repos.move("w-2")).toBe(true);
  await call.repos.load();
  expect(order()).toEqual(["w-3", "w-2", "w"]);
  expect((await call.scanner.scanNow()).map((w) => w.id)).toEqual(order());
});

test("a symlinked user home still marks the canonical workspace as a topic home", async () => {
  await mkdir(join(root, "real"));
  await symlink(join(root, "real"), join(root, "alias"), "dir");
  const call = await node("alias");
  await fresh(call);
  expect(await call.scanner.scanNow()).toMatchObject([{ home_topic: "t" }]);
});

test("fresh homes, no git, no rewrite, discard only an unmodified tree", async () => {
  const call = await node("d");
  const created = await fresh(call);
  expect(await readFile(join(created.path, "AGENTS.md"), "utf8")).toStartWith("# Topic: 设计 $&");
  const entries = await readdir(created.path);
  for (const old of ["plans", "conclusions", "outputs"]) expect(entries).not.toContain(old);
  expect(JSON.parse(await readFile(join(created.path, ".claude", "settings.json"), "utf8"))).toEqual({ autoMemoryEnabled: false });
  expect(await call({ action: "discard", workspace: "w", fingerprint: created.fingerprint ?? "" })).toMatchObject({ result: { discarded: true } });
  expect(await readdir(join(root, "d", ".cove", "topics"))).toEqual([]);
  const changed = await fresh(call);
  await writeFile(join(changed.path, "progress.md"), "edited");
  expect(await call({ action: "discard", workspace: "w", fingerprint: changed.fingerprint ?? "" })).toMatchObject({ result: { discarded: false } });
  await fresh(call);
  expect(await readFile(join(created.path, "progress.md"), "utf8")).toBe("edited");
});

test("copy preserves the old tree, git, dirty files, executable bits, links and bounded chunks", async () => {
  const a = await node("a", true),
    b = await node("b");
  await fresh(a);
  await fresh(b);
  await writeFile(join(dir("b"), "local"), "old");
  await mkdir(join(dir("a"), "outputs"));
  await mkdir(join(dir("a"), "plans"));
  await writeFile(join(dir("a"), "outputs", "large"), Buffer.alloc(FS_CHUNK_BYTES + 10, 18));
  await chmod(join(dir("a"), "outputs", "large"), 0o755);
  await symlink("/outside", join(dir("a"), "link"));
  await symlink("plans", join(dir("a"), "dir-link"), "dir");
  let parts = 0,
    total: number | undefined,
    bytes = 0;
  for (;;) {
    const got = await a({ action: "send" });
    if (!got.ok) throw new Error(JSON.stringify(got.error));
    const chunk = HomeChunk.parse(got.result);
    total ??= chunk.total_bytes;
    if ("digest" in chunk) {
      expect(await b({ action: "install", digest: chunk.digest })).toMatchObject({ ok: true });
      break;
    }
    if (chunk.part.kind === "file") bytes += Buffer.byteLength(chunk.part.bytes, "base64");
    if (chunk.part.path === "dir-link") expect(chunk.part).toMatchObject({ directory: true, target: "plans" });
    if (chunk.part.path === "outputs/large") parts++;
    expect(await b({ action: "receive", part: chunk.part })).toMatchObject({ ok: true });
  }
  expect(parts).toBe(2);
  expect(total).toBe(bytes);
  expect(await readFile(join(dir("a"), ".git", "HEAD"), "utf8")).toBe(await readFile(join(dir("b"), ".git", "HEAD"), "utf8"));
  expect((await lstat(join(dir("b"), "outputs", "large"))).mode & 0o777).toBe(0o755);
  expect(await readlink(join(dir("b"), "link"))).toBe("/outside");
  const parent = join(root, "b", ".cove", "topics");
  const backup = (await readdir(parent)).find((p) => p.includes("previous"));
  expect(await readFile(join(parent, backup ?? "", "home", "local"), "utf8")).toBe("old");
});

test("a partial or corrupt transfer never replaces the destination or writes through a link", async () => {
  const call = await node("d");
  await fresh(call);
  const file = { kind: "file", path: "link/file", mode: 420, bytes: "", offset: 0, last: true };
  expect(await call({ action: "receive", part: { kind: "link", path: "link", mode: 511, target: root, directory: true } })).toMatchObject({ ok: true });
  expect(await call({ action: "receive", part: file })).toMatchObject({ ok: false });
  expect(await call({ action: "receive", part: { ...file, path: "../escape" } })).toMatchObject({ ok: false });
  expect(await call({ action: "install", digest: "wrong" })).toMatchObject({ ok: false });
  await call({ action: "abort" });
  expect(await readdir(join(root, "d", ".cove", "topics"))).toEqual(["t"]);
  expect(await readFile(join(dir("d"), "CLAUDE.md"), "utf8")).toBe("@AGENTS.md\n");
});

test("the panel binds canonical reads and writes to the home without a live session", async () => {
  const call = await node("d");
  await fresh(call);
  const home = join(root, "d");
  const policy = new PathPolicy({ homeDir: home, nodeDir: join(home, "node"), platform: "linux" });
  const check = (path: string) => inHome(policy, "t", { path }, "fs/write", async () => ({ ok: true, result: {} }));
  await symlink(root, join(dir("d"), "escape"));
  expect((await check(join(dir("d"), "progress.md"))).ok).toBe(true);
  expect((await check(join(dir("d"), "escape", "new.txt"))).ok).toBe(false);
  expect((await check(join(dir("d"), "..", "sibling"))).ok).toBe(false);
});

test("a registered directory that vanished cannot be silently regenerated", async () => {
  const call = await node("d");
  await fresh(call);
  await rm(dir("d"), { recursive: true });
  expect(await call({ ...ensure, required: true })).toMatchObject({ ok: false, error: { reason: "missing_home" } });
});

test("changing an earlier file while streaming invalidates the source snapshot", async () => {
  const call = await node("d");
  await fresh(call);
  for (;;) {
    const got = await call({ action: "send" });
    if (!got.ok) {
      expect(got.error).toMatchObject({ reason: "source_changed" });
      break;
    }
    const part = HomeChunk.parse(got.result);
    if ("digest" in part) throw new Error("accepted changed source");
    if (part.part.path === "AGENTS.md") await writeFile(join(dir("d"), "AGENTS.md"), "changed");
  }
});

test("Windows installation failure restores directory and mode metadata independently", async () => {
  for (const home of [true, false])
    for (const modes of [true, false]) {
      const path = join(root, `home-${home}-${modes}`);
      if (home) await mkdir(path);
      if (modes) await writeFile(path + ".modes", "saved");
      await expect(swapHome(path, { path: join(root, "missing"), modes: new Map([["new", 420]]) }, "win32")).rejects.toThrow();
      expect(await readFile(path + ".modes", "utf8").catch(() => undefined)).toBe(modes ? "saved" : undefined);
      expect(
        await lstat(path).then(
          (s) => s.isDirectory(),
          () => false,
        ),
      ).toBe(home);
    }
});

test("a write after streaming fails final source verification", async () => {
  const call = await node("d");
  const home = await fresh(call);
  for (;;) {
    const result = await call({ action: "send" });
    if (!result.ok) throw new Error("send failed");
    const part = HomeChunk.parse(result.result);
    if ("digest" in part) {
      const verify = { action: "verify", digest: part.digest };
      expect(await call(verify)).toMatchObject({ ok: true });
      await writeFile(join(home.path, "late"), "new text");
      expect(await call(verify)).toMatchObject({ ok: false, error: { reason: "source_changed" } });
      break;
    }
  }
});
