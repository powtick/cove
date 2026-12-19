// M2b B7 node-side file panel tests (`docs/architecture/files.md`):
// - Secret directories and symlinks pointing to them return `path_denied` across every `fs/*` op.
// - Writes and trash outside home directory return `read_only_path`; reads outside home return `editable: false`.
// - Concurrent writes with the same `base_version` yield one winner and one `file_changed { current_version }`.
// - Files over 32 MiB return `editable: false` on `fs/read` (with chunked paging) and `file_too_large` on `fs/write`.
// - Binary files (NUL byte in first 8 KiB) return `binary: true`, `editable: false`, and upload via `PUT /node/blobs/{download}`.
// - `fs/trash` moves into macOS `~/.Trash` or Linux FreeDesktop `~/.local/share/Trash` (with `.trashinfo`), without following safe symlinks.
// - `fs/watch` / `fs/unwatch` coalesces events within 500ms on a fake clock, skips denied paths, and emits `fs_changed` over `ControlLink`.
// - `fs/list`, `fs/git_status`, and `fs/git_diff` accurately mark A/M/D/U, list deleted files, mark changed dirs, and parse unified hunks.
import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { utf8Encode } from "@agent-bridge/protocol";

import { FsOps, IdentityStore, NodeRuntime, PathPolicy } from "../../src/node/index.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import { sha256Hex } from "../../src/platform/crypto.js";
import type { NodeHttpClient, NodeUploadRequest } from "../../src/platform/http.js";
import { createBunCommandRunner } from "../../src/platform/process.js";
import type { WsConnection } from "../../src/platform/socket.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import type { FsWatchFactory } from "../../src/platform/watch.js";
import { FS_CHUNK_BYTES, FS_DIFF_MAX_BYTES, FS_EDIT_MAX_BYTES, FS_WATCH_COALESCE_MS, FS_WRITE_IDLE_MS, FS_WRITE_MAX_SLOTS, SECOND_MS } from "../../src/shared/constants.js";
import { posixHost } from "../support/platform.js";
import { createFakeWsPair, FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer, flushMicrotasks } from "./helpers.js";
import { FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-C", cwd, ...args], {
    stdio: "pipe",
    env: {
      ...(posixHost ? { PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" } : {}),
      GIT_AUTHOR_NAME: "Cove Test",
      GIT_AUTHOR_EMAIL: "test@cove.local",
      GIT_COMMITTER_NAME: "Cove Test",
      GIT_COMMITTER_EMAIL: "test@cove.local",
    },
  });
}

describe("B7 acceptance: path policy, read-only boundary, concurrent writes, large & binary files", () => {
  test("refuses secret paths & symlinks (`path_denied`) and writes outside home (`read_only_path`)", async () => {
    const root = makeTempDir("cove-b7-sec-");
    const homeDir = join(root, "home");
    const outsideDir = join(root, "outside");
    const nodeDir = join(homeDir, ".cove", "node");
    mkdirSync(nodeDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    mkdirSync(join(homeDir, ".ssh"), { recursive: true });
    mkdirSync(join(homeDir, ".codex"), { recursive: true });
    mkdirSync(join(homeDir, "repo"), { recursive: true });

    const sshKey = join(homeDir, ".ssh", "id_rsa");
    writeFileSync(sshKey, "PRIVATE KEY", "utf8");
    writeFileSync(join(homeDir, ".codex", "auth.json"), '{"token":"secret"}', "utf8");
    writeFileSync(join(nodeDir, "identity.json"), '{"credential":"secret"}', "utf8");
    const outsideFile = join(outsideDir, "etc-sample.txt");
    writeFileSync(outsideFile, "outside-content\n", "utf8");

    // Symlinks inside repo pointing to secret dir, secret file, nonexistent file under .ssh, and outside home!
    const linkToSshDir = join(homeDir, "repo", "ssh-link");
    const linkToSshKey = join(homeDir, "repo", "key-link");
    const linkToNewSsh = join(homeDir, "repo", "new-ssh-link");
    const linkToOutside = join(homeDir, "repo", "outside-link");
    symlinkSync(join(homeDir, ".ssh"), linkToSshDir);
    symlinkSync(sshKey, linkToSshKey);
    symlinkSync(join(homeDir, ".ssh", "brand_new_key"), linkToNewSsh);
    symlinkSync(outsideFile, linkToOutside);

    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    let seq = 0;
    const ops = new FsOps({
      policy: new PathPolicy({ homeDir, nodeDir, platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => `id-${++seq}`,
      resolveSessionCwd: () => join(homeDir, "repo"),
      onFsChanged: () => undefined,
    });

    // Secret dir & symlink to secret dir -> path_denied on EVERY fs op!
    for (const secretPath of [join(homeDir, ".ssh"), linkToSshDir]) {
      expect(await ops.list({ session: "s1", path: secretPath })).toMatchObject({ ok: false, error: { name: "path_denied" } });
      expect(await ops.watch({ session: "s1", path: secretPath })).toMatchObject({ ok: false, error: { name: "path_denied" } });
    }
    for (const secretFile of [sshKey, linkToSshKey, join(homeDir, ".codex", "auth.json"), join(nodeDir, "identity.json")]) {
      expect(await ops.read({ session: "s1", path: secretFile })).toMatchObject({ ok: false, error: { name: "path_denied" } });
      expect(await ops.write({ request_id: "r1", session: "s1", path: secretFile, text: "x", base_version: "abc" })).toMatchObject({ ok: false, error: { name: "path_denied" } });
      expect(await ops.trash({ session: "s1", path: secretFile })).toMatchObject({ ok: false, error: { name: "path_denied" } });
      expect(await ops.download({ session: "s1", path: secretFile })).toMatchObject({ ok: false, error: { name: "path_denied" } });
      expect(await ops.gitDiff({ session: "s1", path: secretFile })).toMatchObject({ ok: false, error: { name: "path_denied" } });
    }
    // Dangling symlink pointing into ~/.ssh/brand_new_key -> still path_denied on create!
    expect(await ops.write({ request_id: "r2", session: "s1", path: linkToNewSsh, text: "x", base_version: null })).toMatchObject({ ok: false, error: { name: "path_denied" } });

    // Outside homeDir: readable with editable: false, writes and trash return read_only_path!
    const readOut = await ops.read({ session: "s1", path: outsideFile });
    expect(readOut.ok).toBe(true);
    if (readOut.ok) {
      expect(readOut.result).toMatchObject({ binary: false, editable: false, eof: true });
    }
    expect(await ops.write({ request_id: "r3", session: "s1", path: outsideFile, text: "hack", base_version: sha256Hex("outside-content\n") })).toMatchObject({
      ok: false,
      error: { name: "read_only_path" },
    });
    expect(await ops.write({ request_id: "r4", session: "s1", path: linkToOutside, text: "hack", base_version: sha256Hex("outside-content\n") })).toMatchObject({
      ok: false,
      error: { name: "read_only_path" },
    });
    expect(await ops.trash({ session: "s1", path: outsideFile })).toMatchObject({ ok: false, error: { name: "read_only_path" } });
  });

  test("32 MiB is editable and one extra UTF-8 byte is rejected", async () => {
    const homeDir = makeTempDir("cove-b7-limit-");
    const clock = new FakeClock();
    const ops = new FsOps({
      policy: new PathPolicy({ homeDir, nodeDir: join(homeDir, ".cove", "node"), platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler: new FakeScheduler(clock),
      generateId: () => "upload",
      resolveSessionCwd: () => homeDir,
      onFsChanged: () => undefined,
    });
    const target = { session: "s", path: join(homeDir, "prototype.html") };
    const size = 32 * 1024 * 1024;
    const text = "é".repeat(size / 2);
    const version = sha256Hex(text);
    expect(await ops.write({ ...target, request_id: "w", base_version: null, text })).toEqual({ ok: true, result: { version } });
    expect(await ops.read({ ...target, offset: size - 2, length: 2 })).toMatchObject({
      ok: true,
      result: { total_bytes: size, editable: true, eof: true, content_base64: "w6k=", version },
    });
    expect(await ops.write({ ...target, request_id: "w2", base_version: version, text: text + "!" })).toMatchObject({ ok: false, error: { name: "file_too_large" } });
    expect(statSync(target.path).size).toBe(size);
  });

  test("restarting a save replaces only that session's upload for that path, even at capacity", async () => {
    const homeDir = makeTempDir("cove-b7-restart-");
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    let serial = 0;
    const ops = new FsOps({
      policy: new PathPolicy({ homeDir, nodeDir: join(homeDir, ".cove", "node"), platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => "u" + ++serial,
      resolveSessionCwd: () => homeDir,
      onFsChanged: () => undefined,
    });
    const start = { session: "s", path: join(homeDir, "page.html"), total_bytes: 2, offset: 0, content_base64: "YQ==" };
    expect(await ops.writeChunk(start)).toMatchObject({ result: { upload: "u1" } });
    await scheduler.advanceBy(SECOND_MS);
    expect(await ops.writeChunk({ ...start, session: "other" })).toMatchObject({ result: { upload: "u2" } });
    for (let i = 2; i < FS_WRITE_MAX_SLOTS; i++) {
      expect(await ops.writeChunk({ ...start, path: start.path + i })).toMatchObject({ ok: true });
    }
    await scheduler.advanceBy(SECOND_MS + 1);
    const busy = { ...start, path: start.path + "new" };
    expect(await ops.writeChunk(busy)).toMatchObject({ error: { name: "rate_limited", retryable: true, retry_after_s: FS_WRITE_IDLE_MS / SECOND_MS - 2 } });
    const upload = "u" + (FS_WRITE_MAX_SLOTS + 1);
    expect(await ops.writeChunk({ ...start, content_base64: "Yg==" })).toMatchObject({ result: { upload } });
    expect(await ops.writeChunk(busy)).toMatchObject({ error: { name: "rate_limited", retry_after_s: FS_WRITE_IDLE_MS / SECOND_MS - 1 } });
    const end = { ...start, offset: 1 };
    expect(await ops.writeChunk({ ...end, upload: "u1" })).toMatchObject({ error: { name: "invalid_params" } });
    expect(await ops.writeChunk({ ...end, upload: "u2", session: "other" })).toMatchObject({ ok: true });
    expect(await ops.writeChunk({ ...end, upload })).toMatchObject({ ok: true });
    expect(await ops.write({ session: start.session, path: start.path, request_id: "retry", base_version: null, upload })).toMatchObject({ ok: true });
    expect(readFileSync(start.path, "utf8")).toBe("ba");
    expect(await ops.writeChunk(busy)).toMatchObject({ ok: true });
    ops.stop();
  });

  test("32 MiB of escaped source travels in order, scoped to its path and session, with no partial writes", async () => {
    const homeDir = makeTempDir("cove-b7-stage-");
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const ops = new FsOps({
      policy: new PathPolicy({ homeDir, nodeDir: join(homeDir, ".cove", "node"), platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => "upload",
      resolveSessionCwd: () => homeDir,
      onFsChanged: () => undefined,
    });
    const target = { session: "s", path: join(homeDir, "prototype.html") };
    const save = { ...target, request_id: "w", base_version: null, upload: "upload" };
    const invalid = { ok: false, error: { name: "invalid_params" } };
    const start = { ...target, total_bytes: 2, content_base64: "YQ==", offset: 0 };
    expect(await ops.writeChunk({ ...start, total_bytes: FS_EDIT_MAX_BYTES + 1 })).toMatchObject({ ok: false, error: { name: "file_too_large" } });
    expect(await ops.writeChunk(start)).toMatchObject({ ok: true });
    const next = { ...start, offset: 1, upload: "upload" };
    expect(await ops.writeChunk({ ...next, session: "other" })).toMatchObject(invalid);
    expect(await ops.writeChunk({ ...next, path: target.path + ".txt" })).toMatchObject(invalid);
    expect(await ops.writeChunk({ ...next, offset: 0 })).toMatchObject(invalid);
    expect(await ops.write(save)).toMatchObject(invalid);
    await scheduler.advanceBy(FS_WRITE_IDLE_MS);
    expect(await ops.writeChunk(next)).toMatchObject(invalid);
    expect(await ops.writeChunk({ ...start, total_bytes: 1, content_base64: "/w==" })).toMatchObject({ ok: true });
    expect(await ops.write(save)).toMatchObject(invalid);
    const chunk = Buffer.alloc(FS_CHUNK_BYTES, 9).toString("base64");
    for (let offset = 0; offset < FS_EDIT_MAX_BYTES; offset += FS_CHUNK_BYTES) {
      const result = await ops.writeChunk({ ...target, ...(offset ? { upload: "upload" } : {}), total_bytes: FS_EDIT_MAX_BYTES, offset, content_base64: chunk });
      expect(result).toEqual({ ok: true, result: { upload: "upload", offset: offset + FS_CHUNK_BYTES } });
      await scheduler.advanceBy(FS_WRITE_IDLE_MS / 2);
    }
    expect(existsSync(target.path)).toBe(false);
    expect(await ops.write({ ...save, text: "wrong" })).toMatchObject(invalid);
    expect(await ops.write(save)).toMatchObject({ ok: true });
    expect(readFileSync(target.path).equals(Buffer.alloc(FS_EDIT_MAX_BYTES, 9))).toBe(true);
    expect(await ops.write(save)).toMatchObject(invalid);
  });

  test("handles concurrent fs/write (`file_changed`), mode preservation, >32MiB `editable: false`, and binary `fs/download` blob upload", async () => {
    const homeDir = makeTempDir("cove-b7-rw-");
    const nodeDir = join(homeDir, ".cove", "node");
    mkdirSync(nodeDir, { recursive: true });

    const scriptFile = join(homeDir, "run.sh");
    writeFileSync(scriptFile, "echo v1\n", "utf8");
    chmodSync(scriptFile, 0o755);

    const largeFile = join(homeDir, "big.log");
    const largeContent = "A".repeat(FS_EDIT_MAX_BYTES + 2048);
    writeFileSync(largeFile, largeContent, "utf8");

    const pngFile = join(homeDir, "shot.png");
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
    writeFileSync(pngFile, pngBytes);

    const uploads: { request: NodeUploadRequest; bytes: Uint8Array }[] = [];
    const http: NodeHttpClient = {
      async download() {
        return { ok: false, status: 404 };
      },
      async upload(req) {
        const chunks: Uint8Array[] = [];
        for await (const chunk of req.body) chunks.push(chunk);
        uploads.push({ request: req, bytes: new Uint8Array(Buffer.concat(chunks)) });
        return { ok: true, status: 204 };
      },
    };

    const clock = new FakeClock(Date.UTC(2026, 11, 7, 4, 0, 0));
    const scheduler = new FakeScheduler(clock);
    let seq = 0;
    const ops = new FsOps({
      policy: new PathPolicy({ homeDir, nodeDir, platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => `dl-${++seq}`,
      resolveSessionCwd: () => homeDir,
      onFsChanged: () => undefined,
      http,
      getBlobSource: () => ({ baseAddr: "127.0.0.1:47600", bearerToken: "node-tok", fingerprint: "fp-1" }),
    });

    // 1. Read editable file, then race two concurrent writes with the SAME base_version.
    const r0 = await ops.read({ session: "s1", path: scriptFile });
    expect(r0.ok).toBe(true);
    if (!r0.ok) return;
    const baseVersion = (r0.result as { version: string; editable: boolean }).version;
    expect((r0.result as { editable: boolean }).editable).toBe(true);

    const attempts = [
      { text: "echo v2-alice\n", outcome: ops.write({ request_id: "w-1", session: "s1", path: scriptFile, text: "echo v2-alice\n", base_version: baseVersion }) },
      { text: "echo v2-bob\n", outcome: ops.write({ request_id: "w-2", session: "s1", path: scriptFile, text: "echo v2-bob\n", base_version: baseVersion }) },
    ];
    const settled = await Promise.all(attempts.map(async (a) => ({ text: a.text, outcome: await a.outcome })));
    const winners = settled.filter((s) => s.outcome.ok);
    const losers = settled.filter((s) => !s.outcome.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    const winner = winners[0];
    const loser = losers[0];
    if (winner?.outcome.ok && loser && !loser.outcome.ok) {
      const winnerVersion = (winner.outcome.result as { version: string }).version;
      expect(loser.outcome.error).toMatchObject({ name: "file_changed", current_version: winnerVersion });
      expect(readFileSync(scriptFile, "utf8")).toBe(winner.text);
    }
    // Atomic rewrite preserved executable mode 0o755 on POSIX hosts.
    if (posixHost) expect(statSync(scriptFile).mode & 0o777).toBe(0o755);

    // 2. Create new file (`base_version: null`) succeeds once, second returns `file_exists`.
    const createdPath = join(homeDir, "notes.md");
    expect(await ops.write({ request_id: "w-3", session: "s1", path: createdPath, text: "# Hi\n", base_version: null })).toMatchObject({ ok: true });
    expect(await ops.write({ request_id: "w-4", session: "s1", path: createdPath, text: "# Again\n", base_version: null })).toMatchObject({ ok: false, error: { name: "file_exists" } });

    // 3. Large file (> 32 MiB): `editable: false`, chunked reads paginate cleanly, write returns `file_too_large`.
    const chunk1 = await ops.read({ session: "s1", path: largeFile, offset: 0, length: 4096 });
    expect(chunk1.ok).toBe(true);
    if (chunk1.ok) {
      const c1 = chunk1.result as { content_base64: string; total_bytes: number; editable: boolean; binary: boolean; eof: boolean };
      expect(c1.editable).toBe(false);
      expect(c1.binary).toBe(false);
      expect(c1.eof).toBe(false);
      expect(c1.total_bytes).toBe(FS_EDIT_MAX_BYTES + 2048);
      expect(Buffer.from(c1.content_base64, "base64").byteLength).toBe(4096);
    }
    const tailChunk = await ops.read({ session: "s1", path: largeFile, offset: FS_EDIT_MAX_BYTES, length: 4096 });
    expect(tailChunk.ok).toBe(true);
    if (tailChunk.ok) {
      expect((tailChunk.result as { eof: boolean }).eof).toBe(true);
    }
    expect(await ops.write({ request_id: "w-5", session: "s1", path: largeFile, text: "small", base_version: sha256Hex(largeContent) })).toMatchObject({
      ok: false,
      error: { name: "file_too_large" },
    });
    expect(await ops.write({ request_id: "w-6", session: "s1", path: createdPath, text: largeContent, base_version: sha256Hex("# Hi\n") })).toMatchObject({
      ok: false,
      error: { name: "file_too_large" },
    });

    // 4. Binary file: `binary: true`, `editable: false`, empty content_base64; `fs/download` uploads via PUT /node/blobs/{download}.
    const binRead = await ops.read({ session: "s1", path: pngFile });
    expect(binRead.ok).toBe(true);
    if (binRead.ok) {
      expect(binRead.result).toMatchObject({ binary: true, editable: false, content_base64: "", eof: true, total_bytes: pngBytes.byteLength });
    }
    const dl = await ops.download({ session: "s1", path: pngFile, download: "hub-dl-9" });
    expect(dl.ok).toBe(true);
    await ops.idle();
    if (dl.ok) {
      expect(dl.result).toMatchObject({ download: "hub-dl-9", size: pngBytes.byteLength, mime: "image/png" });
    }
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.request.url).toBe("https://127.0.0.1:47600/node/blobs/hub-dl-9");
    expect(uploads[0]?.request.contentType).toBe("image/png");
    expect(uploads[0]?.request.size).toBe(pngBytes.length);
    expect(uploads[0]?.bytes).toEqual(pngBytes);
  });

  test("fs/trash moves files into macOS ~/.Trash and Linux FreeDesktop Trash (with .trashinfo) without deleting symlink targets", async () => {
    const macHome = makeTempDir("cove-b7-trash-mac-");
    const macFile = join(macHome, "bye.txt");
    const keepTarget = join(macHome, "keep.txt");
    const safeLink = join(macHome, "shortcut.txt");
    writeFileSync(macFile, "mac-trash", "utf8");
    writeFileSync(keepTarget, "keep-me", "utf8");
    symlinkSync(keepTarget, safeLink);

    const clock = new FakeClock(Date.UTC(2026, 11, 7, 5, 30, 0));
    const scheduler = new FakeScheduler(clock);
    const macOps = new FsOps({
      policy: new PathPolicy({ homeDir: macHome, nodeDir: join(macHome, ".cove", "node"), platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => "id-1",
      resolveSessionCwd: () => macHome,
      onFsChanged: () => undefined,
      trashPlatform: "macos",
    });

    expect(await macOps.trash({ session: "s1", path: macFile })).toEqual({ ok: true, result: {} });
    expect(existsSync(macFile)).toBe(false);
    expect(existsSync(join(macHome, ".Trash", "bye.txt"))).toBe(true);

    // Trashing a safe symlink moves the symlink itself, keeping its target intact.
    expect(await macOps.trash({ session: "s1", path: safeLink })).toEqual({ ok: true, result: {} });
    expect(existsSync(keepTarget)).toBe(true);

    const linuxHome = makeTempDir("cove-b7-trash-lin-");
    const linFile = join(linuxHome, "old doc.txt");
    writeFileSync(linFile, "linux-trash", "utf8");
    const linOps = new FsOps({
      policy: new PathPolicy({ homeDir: linuxHome, nodeDir: join(linuxHome, ".cove", "node"), platform: "linux" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => "id-2",
      resolveSessionCwd: () => linuxHome,
      onFsChanged: () => undefined,
      trashPlatform: "linux",
    });

    expect(await linOps.trash({ session: "s1", path: linFile })).toEqual({ ok: true, result: {} });
    expect(existsSync(linFile)).toBe(false);
    const trashedFiles = readdirSync(join(linuxHome, ".local", "share", "Trash", "files"));
    expect(trashedFiles).toContain("old doc.txt");
    const trashInfo = readFileSync(join(linuxHome, ".local", "share", "Trash", "info", "old doc.txt.trashinfo"), "utf8");
    expect(trashInfo).toContain("[Trash Info]");
    expect(trashInfo).toContain("DeletionDate=2026-12-07T05:30:00");
  });
});

describe("B7 git integration (`fs/list`, `fs/git_status`, `fs/git_diff`) and watch coalescing over NodeRuntime", () => {
  test("marks A/M/D/U, lists deleted files, filters `only_changed`, and computes unified diff hunks", async () => {
    const homeDir = makeTempDir("cove-b7-git-");
    const nodeDir = join(homeDir, ".cove", "node");
    const repoDir = join(homeDir, "project");
    const plainDir = join(homeDir, "plain");
    mkdirSync(nodeDir, { recursive: true });
    mkdirSync(join(repoDir, "src"), { recursive: true });
    mkdirSync(join(repoDir, "clean"), { recursive: true });
    mkdirSync(plainDir, { recursive: true });

    git(repoDir, "init", "-b", "main");
    writeFileSync(join(repoDir, "README.md"), "line 1\nline 2\nline 3\n", "utf8");
    writeFileSync(join(repoDir, "removed.txt"), "will be deleted\n", "utf8");
    writeFileSync(join(repoDir, "src", "app.ts"), "export const x = 1;\n", "utf8");
    writeFileSync(join(repoDir, "clean", "ok.txt"), "clean\n", "utf8");
    git(repoDir, "add", ".");
    git(repoDir, "commit", "-m", "initial");

    // Mutate working tree: M (README.md), A (added.txt), D (removed.txt), U (untracked.txt), nested M (src/app.ts).
    writeFileSync(join(repoDir, "README.md"), "line 1\nline 2 edited\nline 3\nline 4 added\n", "utf8");
    writeFileSync(join(repoDir, "added.txt"), "staged new file\n", "utf8");
    git(repoDir, "add", "added.txt");
    unlinkSync(join(repoDir, "removed.txt"));
    writeFileSync(join(repoDir, "untracked.txt"), "brand new\ntwo lines\n", "utf8");
    writeFileSync(join(repoDir, "src", "app.ts"), "export const x = 2;\n", "utf8");

    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const ops = new FsOps({
      policy: new PathPolicy({ homeDir, nodeDir, platform: "macos" }),
      runner: createBunCommandRunner(),
      clock,
      scheduler,
      generateId: () => "w-1",
      resolveSessionCwd: (s) => (s === "s-plain" ? plainDir : repoDir),
      onFsChanged: () => undefined,
    });

    // 1. fs/list shows A/M/D/U, includes deleted `removed.txt`, marks `src` has_changes: true, not `clean`.
    const fullList = await ops.list({ session: "s-repo", path: repoDir });
    expect(fullList.ok).toBe(true);
    if (!fullList.ok) return;
    const listed = (fullList.result as { items: { name: string; kind: string; git?: string; has_changes?: boolean }[] }).items;
    const byName = new Map(listed.map((i) => [i.name, i]));
    expect(byName.get("README.md")?.git).toBe("M");
    expect(byName.get("added.txt")?.git).toBe("A");
    expect(byName.get("removed.txt")).toMatchObject({ kind: "file", git: "D" });
    expect(byName.get("untracked.txt")?.git).toBe("U");
    expect(byName.get("src")?.has_changes).toBe(true);
    expect(byName.get("clean")?.has_changes).toBeUndefined();

    // 2. fs/list with only_changed: true omits `clean` directory and keeps changed files + `src`.
    const changedOnly = await ops.list({ session: "s-repo", path: repoDir, only_changed: true });
    expect(changedOnly.ok).toBe(true);
    if (changedOnly.ok) {
      const names = (changedOnly.result as { items: { name: string }[] }).items.map((i) => i.name);
      expect(names).toEqual(["README.md", "added.txt", "removed.txt", "src", "untracked.txt"]);
    }

    // 3. fs/git_status returns branch + paginated entries; outside git returns not_a_repo.
    const st1 = await ops.gitStatus({ session: "s-repo", limit: 3 });
    expect(st1.ok).toBe(true);
    if (!st1.ok) return;
    const statusPage1 = st1.result as { branch?: string; items: { path: string; status: string }[]; next?: string };
    expect(statusPage1.branch).toBe("main");
    expect(statusPage1.items).toHaveLength(3);
    expect(statusPage1.next).toBeDefined();
    if (!statusPage1.next) return;
    const st2 = await ops.gitStatus({ session: "s-repo", after: statusPage1.next, limit: 10 });
    expect(st2.ok).toBe(true);
    if (st2.ok) {
      expect(statusPage1.items.length + (st2.result as { items: unknown[] }).items.length).toBe(5);
    }
    expect(await ops.gitStatus({ session: "s-plain" })).toMatchObject({ ok: false, error: { name: "not_a_repo" } });

    // 4. fs/git_diff returns structured hunks for modified and untracked files, and not_a_repo outside git.
    const diffMod = await ops.gitDiff({ session: "s-repo", path: join(repoDir, "README.md") });
    expect(diffMod.ok).toBe(true);
    if (diffMod.ok) {
      const hunks = (diffMod.result as { hunks: { old_start: number; new_start: number; lines: string[] }[] }).hunks;
      expect(hunks).toHaveLength(1);
      expect(hunks[0]?.lines).toContain("-line 2");
      expect(hunks[0]?.lines).toContain("+line 2 edited");
      expect(hunks[0]?.lines).toContain("+line 4 added");
    }

    const diffUntracked = await ops.gitDiff({ session: "s-repo", path: join(repoDir, "untracked.txt") });
    expect(diffUntracked.ok).toBe(true);
    if (diffUntracked.ok) {
      const hunks = (diffUntracked.result as { hunks: { old_start: number; old_lines: number; new_start: number; new_lines: number; lines: string[] }[] }).hunks;
      expect(hunks).toEqual([{ old_start: 0, old_lines: 0, new_start: 1, new_lines: 2, lines: ["+brand new", "+two lines"] }]);
    }

    // The untracked version reuses the whole file the client just read, even at the exact limit.
    const prototype = { session: "s-repo", path: join(repoDir, "prototype.html") };
    const source = Buffer.alloc(FS_EDIT_MAX_BYTES, 9);
    writeFileSync(prototype.path, source);
    expect(await ops.gitDiff(prototype)).toEqual({ ok: true, result: { hunks: [], untracked_version: sha256Hex(source) } });
    writeFileSync(join(repoDir, "README.md"), "x".repeat(FS_DIFF_MAX_BYTES + 1));
    expect(await ops.gitDiff({ session: "s-repo", path: join(repoDir, "README.md") })).toEqual({ ok: true, result: { hunks: [] } });
    // An escaped tracked diff must still fit the transport.
    writeFileSync(join(repoDir, "README.md"), "\t".repeat(FS_DIFF_MAX_BYTES / 2));
    expect(await ops.gitDiff({ session: "s-repo", path: join(repoDir, "README.md") })).toEqual({ ok: true, result: { hunks: [] } });
    const plainFile = join(plainDir, "x.txt");
    writeFileSync(plainFile, "hi", "utf8");
    expect(await ops.gitDiff({ session: "s-plain", path: plainFile })).toMatchObject({ ok: false, error: { name: "not_a_repo" } });
  });

  test("NodeRuntime dispatches fs/watch & fs/unwatch over op_call and coalesces fs_changed within 500ms", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const homeDir = makeTempDir("cove-b7-watch-");
    const nodeDir = join(homeDir, ".cove", "node");
    const paths = createNodePaths(nodeDir);
    const watchedDir = join(homeDir, "work");
    mkdirSync(watchedDir, { recursive: true });
    mkdirSync(join(homeDir, ".ssh"), { recursive: true });
    symlinkSync(join(homeDir, ".ssh"), join(watchedDir, "secret-link"));

    await new IdentityStore(paths.identityFile).save({
      format: 1,
      device_id: "dev-1",
      host_id: "host-1",
      credential: "cred-1",
      hub: { id: "hub-1", addrs: ["127.0.0.1:47600"], fingerprint: "fp-1" },
    });

    let emitWatchEvent: ((filename?: string) => void) | undefined;
    let watchClosed = false;
    const watchFactory: FsWatchFactory = {
      watch(_absPath, onEvent) {
        emitWatchEvent = onEvent;
        return {
          close() {
            watchClosed = true;
          },
        };
      },
    };

    const hubRx: NodeToHub[] = [];
    const hubWaiters: { predicate: (msg: NodeToHub) => boolean; resolve: (msg: NodeToHub) => void }[] = [];
    const waitForHubMsg = (predicate: (msg: NodeToHub) => boolean): Promise<NodeToHub> => {
      const existing = hubRx.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve) => {
        hubWaiters.push({ predicate, resolve });
      });
    };

    let controlServer: WsConnection | undefined;
    const dialer = new FakeWsDialer((opts) => {
      const pair = createFakeWsPair(opts);
      if (new URL(opts.url).pathname === "/node") {
        controlServer = pair.server;
        pair.server.onText((text) => {
          const msg = NodeToHubSchema.parse(JSON.parse(text));
          hubRx.push(msg);
          for (let i = hubWaiters.length - 1; i >= 0; i -= 1) {
            const waiter = hubWaiters[i];
            if (waiter?.predicate(msg)) {
              hubWaiters.splice(i, 1);
              waiter.resolve(msg);
            }
          }
          if (msg.type === "hello") {
            pair.server.sendText(
              JSON.stringify({
                type: "welcome",
                protocol: 1,
                device_id: "dev-1",
                device_name: "Fixture node",
                host_id: "host-1",
                hub_version: "0.1.0",
                addrs: ["127.0.0.1:47600"],
                resources_interval_s: 60,
              }),
            );
          }
        });
      }
      return pair.client;
    });

    const statsReader: SystemStatsReader = {
      async read(): Promise<RawSystemSnapshot> {
        return { cpuCores: [{ busy: 1, total: 10 }], load: [0.1, 0.1, 0.1], memoryUsedBytes: 100, memoryTotalBytes: 1000, disk: { usedBytes: 10, totalBytes: 100, freeBytes: 90 }, uptimeSeconds: 10 };
      },
    };
    const terminalHost = new FakeTerminalHost();

    const runtime = await NodeRuntime.create({
      nodeDir,
      homeDir,
      nodeVersion: "0.1.0",
      clock,
      scheduler,
      terminalHost,
      adapters: [echo],
      wsDialer: dialer,
      unixTransport: new FakeUnixTransport(),
      watchFactory,
      statsReader,
      commandRunner: {
        async exec() {
          return { exitCode: 127, stdout: "", stderr: "", notFound: true };
        },
      },
      readFacts: async () => ({ node_version: "0.1.0", hostname: "box", platform: "macos", arch: "arm64", os_version: "26.0", install: "direct" }),
    });

    await runtime.start();
    await waitForHubMsg((m) => m.type === "hello");
    await flushMicrotasks(5);

    // Hub sends `op_call fs/watch` -> node opens non-recursive watcher and returns watch id.
    controlServer?.sendText(JSON.stringify({ type: "op_call", id: "op-w1", op: "fs/watch", params: { session: "s1", path: watchedDir } }));
    const watchReply = await waitForHubMsg((m) => m.type === "op_call_result" && m.id === "op-w1");
    expect(watchReply.type === "op_call_result" && watchReply.ok).toBe(true);
    if (watchReply.type !== "op_call_result" || !watchReply.ok) return;
    const watchId = (watchReply.result as { watch: string }).watch;
    expect(runtime.fsOps.activeWatchCount).toBe(1);

    // Burst of events within 500ms (including duplicate + denied symlink) coalesces into ONE sorted fs_changed frame!
    const changedPromise = waitForHubMsg((m) => m.type === "fs_changed");
    emitWatchEvent?.("b.ts");
    emitWatchEvent?.("a.ts");
    emitWatchEvent?.("b.ts");
    emitWatchEvent?.("secret-link");
    await scheduler.advanceBy(FS_WATCH_COALESCE_MS - 1);
    expect(hubRx.filter((m) => m.type === "fs_changed")).toHaveLength(0);

    await scheduler.advanceBy(1);
    await changedPromise;
    const changes = hubRx.filter((m): m is Extract<NodeToHub, { type: "fs_changed" }> => m.type === "fs_changed");
    expect(changes).toHaveLength(1);
    expect(changes[0]?.watch).toBe(watchId);
    expect(changes[0]?.paths.map((p) => basename(p))).toEqual(["a.ts", "b.ts"]);

    // Hub sends `op_call fs/unwatch` -> closes watcher cleanly.
    controlServer?.sendText(JSON.stringify({ type: "op_call", id: "op-w2", op: "fs/unwatch", params: { watch: watchId } }));
    await waitForHubMsg((m) => m.type === "op_call_result" && m.id === "op-w2");
    expect(watchClosed).toBe(true);
    expect(runtime.fsOps.activeWatchCount).toBe(0);

    await runtime.stop({ detachTerminals: true });
    // Ensure utf8Encode import is exercised cleanly.
    expect(utf8Encode("ok").byteLength).toBe(2);
  });
});

test("fs/read normalizes a trailing Windows separator before opening", async () => {
  const homeDir = makeTempDir("cove-b7-trailing-");
  const nodeDir = join(homeDir, ".cove", "node");
  mkdirSync(nodeDir, { recursive: true });
  const file = join(homeDir, "notes.txt");
  writeFileSync(file, "hello\n", "utf8");
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const ops = new FsOps({
    policy: new PathPolicy({ homeDir, nodeDir, platform: "windows" }),
    platform: "win32",
    runner: createBunCommandRunner(),
    clock,
    scheduler,
    generateId: () => "r-trailing",
    resolveSessionCwd: () => homeDir,
    onFsChanged: () => undefined,
  });
  const out = await ops.read({ session: "s1", path: `${file}\\` });
  expect(out).toMatchObject({ ok: true, result: { total_bytes: 6, binary: false, editable: true, eof: true } });
});
