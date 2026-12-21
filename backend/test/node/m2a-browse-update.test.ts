// M7 node-side tests: `fs/browse`, `repo/add` path policy enforcement, and `update` / `node_outdated`
// self-update with Ed25519 signature verification, rollback on start failure, and live terminal preservation.
import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { utf8Encode } from "@agent-bridge/protocol";
import { handleFsBrowse, IdentityStore, NodeRuntime, NodeUpdater, PathPolicy, RepoRegistry, type UpdateStatusReport, WorktreeOps, WorktreeScanner } from "../../src/node/index.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { NodeBrowseResultSchema } from "../../src/ops/fs.js";
import { type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import { sha256Hex } from "../../src/platform/crypto.js";
import type { NodeHttpClient } from "../../src/platform/http.js";
import type { CommandResult, CommandRunner } from "../../src/platform/process.js";
import type { WsConnection } from "../../src/platform/socket.js";
import type { RawSystemSnapshot, SystemStatsReader } from "../../src/platform/system.js";
import { createBrowseOptions, createFakeWsPair, FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer, flushMicrotasks } from "./helpers.js";
import { type FakeProgram, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function createNoopProgram(onKill: () => void): FakeProgram {
  return {
    write() {
      // No-op.
    },
    resize() {
      // No-op.
    },
    kill() {
      onKill();
    },
    onData() {
      return () => undefined;
    },
    onExit() {
      return () => undefined;
    },
    close() {
      // No-op.
    },
  };
}

describe("M7 PathPolicy, fs/browse, and repo/add", () => {
  test("fs/browse starts at home, paginates dirs with is_repo, hides/refuses secret dirs and symlinks to them", async () => {
    const homeDir = makeTempDir("cove-m2a-home-");
    const nodeDir = join(homeDir, ".cove", "node");
    mkdirSync(nodeDir, { recursive: true });
    mkdirSync(join(homeDir, ".ssh"), { recursive: true });
    mkdirSync(join(homeDir, "Library", "Keychains"), { recursive: true });
    mkdirSync(join(homeDir, "alpha-repo", ".git"), { recursive: true });
    mkdirSync(join(homeDir, "beta-dir"), { recursive: true });
    mkdirSync(join(homeDir, "gamma-repo", ".git"), { recursive: true });
    symlinkSync(join(homeDir, "alpha-repo"), join(homeDir, "alias"));
    writeFileSync(join(homeDir, "plain-file.txt"), "hello", "utf8");
    symlinkSync(join(homeDir, ".ssh"), join(homeDir, "beta-dir", "link-to-ssh"));

    const policy = new PathPolicy({ homeDir, nodeDir, platform: "macos" });
    const browse = createBrowseOptions(policy);

    // Default path starts at homeDir, paginates directories only, marks is_repo, and omits secret roots.
    const page1 = await handleFsBrowse({ device: "dev-1", limit: 2 }, browse);
    expect(page1.ok).toBe(true);
    if (!page1.ok) return;
    const r1 = NodeBrowseResultSchema.parse(page1.result);
    expect(r1.items.map((i) => i.name)).not.toContain(".ssh");
    expect(r1.items.map((i) => i.name)).not.toContain("plain-file.txt");
    expect(r1.next).toBeDefined();
    if (!r1.next) return;

    const page2 = await handleFsBrowse({ device: "dev-1", after: r1.next, limit: 10 }, browse);
    expect(page2.ok).toBe(true);
    if (!page2.ok) return;
    const r2 = NodeBrowseResultSchema.parse(page2.result);
    const allItems = [...r1.items, ...r2.items];
    expect(allItems).toContainEqual({ name: "alpha-repo", is_repo: true });
    expect(allItems).toContainEqual({ name: "alias", is_repo: true, real_path: await realpath(join(homeDir, "alpha-repo")) });
    expect(allItems).toContainEqual({ name: "beta-dir", is_repo: false });
    expect(allItems).toContainEqual({ name: "gamma-repo", is_repo: true });
    expect(r2.next).toBeUndefined();

    // Direct access to secret dir and symlink pointing to secret dir both return path_denied.
    const sshRes = await handleFsBrowse({ device: "dev-1", path: join(homeDir, ".ssh") }, browse);
    expect(sshRes).toMatchObject({ ok: false, error: { name: "path_denied" } });

    const keychainRes = await handleFsBrowse({ device: "dev-1", path: join(homeDir, "Library", "Keychains") }, browse);
    expect(keychainRes).toMatchObject({ ok: false, error: { name: "path_denied" } });

    const linkRes = await handleFsBrowse({ device: "dev-1", path: join(homeDir, "beta-dir", "link-to-ssh") }, browse);
    expect(linkRes).toMatchObject({ ok: false, error: { name: "path_denied" } });

    // Missing directory returns not_found.
    const missing = await handleFsBrowse({ device: "dev-1", path: join(homeDir, "does-not-exist") }, browse);
    expect(missing).toMatchObject({ ok: false, error: { name: "not_found" } });
  });

  test("browse resolves the protected roots a fixed number of times per page, including Git and symlink rows", async () => {
    const homeDir = makeTempDir("cove-browse-page-");
    const folder = join(homeDir, "projects");
    const gitRoot = join(folder, "alpha");
    mkdirSync(join(gitRoot, ".git"), { recursive: true });
    mkdirSync(join(folder, "beta"));
    writeFileSync(join(folder, "beta", ".git"), "gitdir: ../alpha/.git/worktrees/beta");
    const opened = mock((_path: string) => undefined);
    const policy = new PathPolicy({ homeDir, nodeDir: join(homeDir, "node"), onBeforeOpen: opened });
    const browse = createBrowseOptions(policy);
    const homeReads = spyOn(policy, "canonicalHomeDir");
    const links: string[] = [];
    const browseRules = policy.browseRules.bind(policy);
    spyOn(policy, "browseRules").mockImplementation(async (...args) => {
      const rules = await browseRules(...args);
      const resolveChild = rules.resolveChild;
      spyOn(rules, "resolveChild").mockImplementation((path) => {
        links.push(path);
        return resolveChild(path);
      });
      return rules;
    });
    const params = { device: "dev-1", path: folder };
    const one = await handleFsBrowse({ ...params, limit: 1 }, browse);
    expect(one).toMatchObject({ ok: true, result: { items: [{ name: "alpha", is_repo: true }], next: "alpha" } });
    const perPage = homeReads.mock.calls.length;
    expect(perPage).toBeGreaterThan(0);
    const base = await realpath(folder);
    const target = join(base, "alpha");
    const aliases = Array.from({ length: 24 }, (_, i) => `link-${String(i).padStart(2, "0")}`);
    for (const name of aliases) symlinkSync(gitRoot, join(folder, name));
    homeReads.mockClear();
    opened.mockClear();
    const page = await handleFsBrowse({ ...params, after: "alpha", limit: 20 }, browse);
    expect(page).toMatchObject({
      ok: true,
      result: {
        items: [{ name: "beta", is_repo: true }, ...aliases.slice(0, 19).map((name) => ({ name, is_repo: true, real_path: target }))],
        next: aliases[18],
      },
    });
    expect(opened).toHaveBeenCalledTimes(21);
    expect(links).toEqual(aliases.slice(0, 20).map((name) => join(base, name)));
    expect(homeReads).toHaveBeenCalledTimes(perPage);
  });

  test("browse looks past denied, dangling and non-directory links for the next visible row", async () => {
    const homeDir = makeTempDir("cove-browse-links-");
    const policy = new PathPolicy({ homeDir, nodeDir: join(homeDir, "node") });
    const browse = createBrowseOptions(policy);
    const folder = join(homeDir, "projects");
    mkdirSync(join(homeDir, ".ssh"));
    mkdirSync(join(folder, "a"), { recursive: true });
    symlinkSync(join(homeDir, ".ssh"), join(folder, "b"));
    symlinkSync("missing", join(folder, "c"));
    writeFileSync(join(folder, "plain"), "text");
    symlinkSync("plain", join(folder, "d"));
    const params = { device: "dev-1", path: folder, limit: 1 };
    const path = await realpath(folder);
    const first = { path, items: [{ name: "a", is_repo: false }] };
    expect(await handleFsBrowse(params, browse)).toEqual({ ok: true, result: first });
    symlinkSync("a", join(folder, "e"));
    expect(await handleFsBrowse(params, browse)).toEqual({ ok: true, result: { ...first, next: "a" } });
    expect(await handleFsBrowse({ ...params, after: "a" }, browse)).toEqual({
      ok: true,
      result: { path, items: [{ name: "e", is_repo: false, real_path: join(path, "a") }] },
    });
  });

  test("browse drops an in-flight page if a protected root changes during Git probing and refreshes it on the next request", async () => {
    const homeDir = makeTempDir("cove-browse-roots-");
    const folder = join(homeDir, "projects");
    const target = join(folder, "alpha");
    mkdirSync(join(target, ".git"), { recursive: true });
    const realTarget = await realpath(target);
    const policy = new PathPolicy({
      homeDir,
      nodeDir: join(homeDir, "node"),
      onBeforeOpen(path) {
        if (path === realTarget) symlinkSync(realTarget, join(homeDir, ".ssh"));
      },
    });
    const browse = createBrowseOptions(policy);
    const params = { device: "dev-1", path: folder };
    expect(await handleFsBrowse(params, browse)).toMatchObject({ ok: false, error: { name: "path_denied" } });
    expect(await handleFsBrowse(params, browse)).toMatchObject({ ok: true, result: { items: [] } });
  });

  test("browse rejects a parent replaced while probing a Git marker", async () => {
    const homeDir = makeTempDir("cove-browse-parent-");
    const folder = join(homeDir, "projects");
    mkdirSync(join(folder, "alpha", ".git"), { recursive: true });
    const target = await realpath(join(folder, "alpha"));
    const policy = new PathPolicy({
      homeDir,
      nodeDir: join(homeDir, "node"),
      onBeforeOpen(path) {
        if (path !== target) return;
        renameSync(folder, join(homeDir, "moved"));
        mkdirSync(folder);
      },
    });
    const browse = createBrowseOptions(policy);
    expect(await handleFsBrowse({ device: "dev-1", path: folder }, browse)).toMatchObject({ ok: false, error: { name: "path_denied" } });
  });

  test("keeps privacy-gated folders visible without opening them for Git badges", async () => {
    const homeDir = makeTempDir("cove-browse-macos-");
    const desktop = join(homeDir, "Desktop");
    mkdirSync(join(desktop, ".git"), { recursive: true });
    mkdirSync(join(desktop, "demo"), { recursive: true });
    const opened: string[] = [];
    const policy = new PathPolicy({
      homeDir,
      nodeDir: join(homeDir, "node"),
      platform: "macos",
      onBeforeOpen: (path) => {
        opened.push(path);
      },
    });
    const browse = createBrowseOptions(policy);
    const listing = await handleFsBrowse({ device: "dev-1" }, browse);
    expect(listing).toMatchObject({ ok: true, result: { items: [{ name: "Desktop", is_repo: false }] } });
    expect(opened).not.toContain(await realpath(desktop));
    expect(await handleFsBrowse({ device: "dev-1", path: desktop }, browse)).toMatchObject({ ok: true, result: { items: [{ name: ".git" }, { name: "demo" }] } });
    expect(opened).toContain(await realpath(desktop));
  });

  test("repo/add rejects secret dirs and symlinks with path_denied, missing dirs with not_found, and registers valid dirs", async () => {
    const homeDir = makeTempDir("cove-m2a-repo-");
    const nodeDir = join(homeDir, ".cove", "node");
    const worktreesDir = join(homeDir, ".cove", "worktrees");
    mkdirSync(nodeDir, { recursive: true });
    mkdirSync(join(homeDir, ".gnupg"), { recursive: true });
    const projectDir = join(homeDir, "my-app");
    mkdirSync(projectDir, { recursive: true });
    symlinkSync(join(homeDir, ".gnupg"), join(projectDir, "secret-link"));

    const clock = new FakeClock();
    const policy = new PathPolicy({ homeDir, nodeDir, platform: "linux" });
    const repos = new RepoRegistry({ path: join(nodeDir, "repos.json"), clock, generateId: () => "ws-1" });
    const runner: CommandRunner = {
      async exec(): Promise<CommandResult> {
        return { exitCode: 128, stdout: "", stderr: "not a git repository" };
      },
    };
    const scanner = new WorktreeScanner({ deviceId: "dev-1", repos, runner, worktreesDir, liveSessionsForPath: () => 0 });
    const ledger = new RequestLedger({ path: join(nodeDir, "requests.json"), clock });
    const ops = new WorktreeOps({ repos, scanner, runner, ledger, liveSessionsForPath: () => 0, pathPolicy: policy });

    expect(await ops.addRepo({ device: "dev-1", path: join(homeDir, ".gnupg") })).toMatchObject({ ok: false, error: { name: "path_denied" } });
    expect(await ops.addRepo({ device: "dev-1", path: join(projectDir, "secret-link") })).toMatchObject({ ok: false, error: { name: "path_denied" } });
    expect(await ops.addRepo({ device: "dev-1", path: join(homeDir, "nonexistent") })).toMatchObject({ ok: false, error: { name: "not_found" } });

    const added = await ops.addRepo({ device: "dev-1", path: projectDir });
    expect(added.ok).toBe(true);
    expect(repos.list()).toHaveLength(1);
  });
});

describe("M7 node self-update with Ed25519, rollback, and live terminal survival", () => {
  test("verifies Ed25519 signature + SHA-256, rejects tampered artifacts, and rolls back when new binary fails to start", async () => {
    const dir = makeTempDir("cove-m2a-upd-");
    const binPath = join(dir, "cove");
    const pendingFile = join(dir, "update-pending.json");
    const oldBytes = utf8Encode("#!/bin/sh\necho 0.1.0\n");
    const newBytes = utf8Encode("#!/bin/sh\necho 0.2.0\n");
    writeFileSync(binPath, oldBytes);
    chmodSync(binPath, 0o755);

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const validSig = new Uint8Array(sign(null, newBytes, privateKey));
    const badSig = new Uint8Array(validSig);
    badSig[0] = (badSig[0] ?? 0) ^ 0xff;

    const servedBin = newBytes;
    let servedSig = validSig;
    const downloads: string[] = [];
    const http: NodeHttpClient = {
      async download(req) {
        downloads.push(req.url);
        if (req.url.endsWith(".sig")) return { ok: true, status: 200, bytes: servedSig };
        return { ok: true, status: 200, bytes: servedBin };
      },
    };

    const statuses: UpdateStatusReport[] = [];
    const clock = new FakeClock();
    const noopRunner: CommandRunner = {
      async exec() {
        return { exitCode: 0, stdout: "0.2.0\n", stderr: "" };
      },
    };

    // 1. Invalid Ed25519 signature is rejected before touching binPath.
    servedSig = badSig;
    const updaterBadSig = new NodeUpdater({
      nodeVersion: "0.1.0",
      pendingFile,
      binPath,
      platform: "macos",
      arch: "arm64",
      releasePublicKeyPem: publicKeyPem,
      http,
      runner: noopRunner,
      clock,
      getSource: () => ({ baseAddr: "127.0.0.1:47600", fingerprint: "fp-1" }),
      reportStatus: (s) => statuses.push(s),
    });
    const resBadSig = await updaterBadSig.applyUpdate({ round: "r1", version: "0.2.0", sha256: sha256Hex(newBytes) });
    expect(resBadSig).toEqual({ round: "r1", version: "0.2.0", state: "failed", error: "signature_invalid" });
    expect(readFileSync(binPath, "utf8")).toBe(Buffer.from(oldBytes).toString("utf8"));
    expect(downloads).toEqual(["https://127.0.0.1:47600/releases/0.2.0/macos-arm64/cove", "https://127.0.0.1:47600/releases/0.2.0/macos-arm64/cove.sig"]);

    // 2. SHA-256 mismatch is rejected as download_failed even if signature matches old bytes.
    servedSig = validSig;
    const resBadHash = await updaterBadSig.applyUpdate({ round: "r2", version: "0.2.0", sha256: "0".repeat(64) });
    expect(resBadHash).toEqual({ round: "r2", version: "0.2.0", state: "failed", error: "download_failed" });
    expect(readFileSync(binPath, "utf8")).toBe(Buffer.from(oldBytes).toString("utf8"));

    // 3. New binary fails after atomic swap (restart throws) -> rolls back `.prev` to `binPath` & clears pending file!
    let probeCount = 0;
    const updaterRollback = new NodeUpdater({
      nodeVersion: "0.1.0",
      pendingFile,
      binPath,
      platform: "macos",
      arch: "arm64",
      releasePublicKeyPem: publicKeyPem,
      http,
      runner: noopRunner,
      clock,
      getSource: () => ({ baseAddr: "127.0.0.1:47600", fingerprint: "fp-1" }),
      reportStatus: (s) => statuses.push(s),
      probeBinary: async () => {
        probeCount += 1;
        // Preflight succeeds; post-swap boot probe fails -> must roll back!
        return probeCount === 1 ? { ok: true } : { ok: false, error: "rollback_start_failed" };
      },
    });
    const resRollback = await updaterRollback.applyUpdate({ round: "r3", version: "0.2.0", sha256: sha256Hex(newBytes) });
    expect(resRollback).toEqual({ round: "r3", version: "0.2.0", state: "failed", error: "rollback_start_failed" });
    expect(readFileSync(binPath, "utf8")).toBe(Buffer.from(oldBytes).toString("utf8"));
    expect(existsSync(pendingFile)).toBe(false);
    expect(existsSync(`${binPath}.new`)).toBe(false);
  });

  test("NodeRuntime self-update preserves running terminals untouched and reports done after new version boots", async () => {
    const clock = new FakeClock();
    const scheduler = new FakeScheduler(clock);
    const homeDir = makeTempDir("cove-m2a-rt-home-");
    const nodeDir = join(homeDir, ".cove", "node");
    const paths = createNodePaths(nodeDir);
    const binPath = join(homeDir, "cove");
    const oldBytes = utf8Encode("old-bin");
    const newBytes = utf8Encode("new-bin-0.2.0");
    writeFileSync(binPath, oldBytes);
    chmodSync(binPath, 0o755);

    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
    const sigBytes = new Uint8Array(sign(null, newBytes, privateKey));

    await new IdentityStore(paths.identityFile).save({
      format: 1,
      device_id: "dev-1",
      host_id: "host-1",
      credential: "cred-1",
      hub: { id: "hub-1", addrs: ["127.0.0.1:47600"], fingerprint: "fp-1" },
    });

    const unixTransport = new FakeUnixTransport();
    let terminalStopped = false;
    const daemon = new FakeTerminalDaemon({ spawn: () => createNoopProgram(() => (terminalStopped = true)) });

    const hubRx: NodeToHub[] = [];
    let controlServer: WsConnection | undefined;
    let resolveDoneStatus: (() => void) | undefined;
    const doneStatusPromise = new Promise<void>((resolve) => {
      resolveDoneStatus = resolve;
    });
    const dialer = new FakeWsDialer((opts) => {
      const pair = createFakeWsPair(opts);
      if (new URL(opts.url).pathname === "/node") {
        controlServer = pair.server;
        pair.server.onText((text) => {
          const msg = NodeToHubSchema.parse(JSON.parse(text));
          hubRx.push(msg);
          if (msg.type === "update_status" && msg.state === "done") {
            resolveDoneStatus?.();
          }
          if (msg.type === "hello") {
            pair.server.sendText(
              JSON.stringify({
                type: "welcome",
                protocol: 1,
                device_id: "dev-1",
                device_name: "Fixture node",
                host_id: "host-1",
                hub_version: "0.2.0",
                addrs: ["127.0.0.1:47600"],
                resources_interval_s: 60,
              }),
            );
          } else if (msg.type === "launch_params") {
            pair.server.sendText(JSON.stringify({ type: "launch_params_result", id: msg.id, ok: true, result: { env: {} } }));
          }
        });
      }
      return pair.client;
    });

    const http: NodeHttpClient = {
      async download(req) {
        return req.url.endsWith(".sig") ? { ok: true, status: 200, bytes: sigBytes } : { ok: true, status: 200, bytes: newBytes };
      },
    };
    const statsReader: SystemStatsReader = {
      async read(): Promise<RawSystemSnapshot> {
        return { cpuCores: [{ busy: 1, total: 10 }], load: [0.1, 0.1, 0.1], memoryUsedBytes: 100, memoryTotalBytes: 1000, disk: { usedBytes: 10, totalBytes: 100, freeBytes: 90 }, uptimeSeconds: 10 };
      },
    };
    const runner: CommandRunner = {
      async exec() {
        return { exitCode: 127, stdout: "", stderr: "", notFound: true };
      },
    };

    let restartTriggered = false;
    let resolveRestart: (() => void) | undefined;
    const restartPromise = new Promise<void>((resolve) => {
      resolveRestart = resolve;
    });
    const makeNode = (version: string) =>
      NodeRuntime.create({
        nodeDir,
        homeDir,
        nodeVersion: version,
        selfBin: binPath,
        releasePlatform: "macos",
        releaseArch: "arm64",
        releasePublicKeyPem: publicKeyPem,
        probeUpdateBinary: async () => ({ ok: true }),
        onRestartForUpdate: async () => {
          restartTriggered = true;
          await node1.stop({ detachTerminals: true });
          resolveRestart?.();
        },
        clock,
        scheduler,
        terminalHost: new FakeTerminalHost(daemon),
        adapters: [echo],
        wsDialer: dialer,
        unixTransport,
        httpClient: http,
        commandRunner: runner,
        statsReader,
        readFacts: async () => ({ node_version: version, hostname: "box", platform: "macos", arch: "arm64", os_version: "26.0", install: "direct" }),
      });

    const node1 = await makeNode("0.1.0");
    await node1.start();
    await flushMicrotasks(20);

    // Start a live session terminal before triggering update.
    const launched = await node1.launcher.launch("s-keep", { abp_session: "s-keep", mode: "new" }, { program: "echo", args: [], env: {} }, {});
    expect(launched.ok).toBe(true);

    // Hub pushes `update` frame -> node verifies Ed25519, swaps binary, detaches the terminal WITHOUT stopping it!
    controlServer?.sendText(JSON.stringify({ type: "update", round: "rnd-1", version: "0.2.0", sha256: sha256Hex(newBytes) }));
    await restartPromise;
    expect(restartTriggered).toBe(true);
    expect(terminalStopped).toBe(false);
    expect(readFileSync(binPath, "utf8")).toBe("new-bin-0.2.0");
    expect(existsSync(paths.updatePendingFile)).toBe(true);

    // Boot upgraded node ("0.2.0") -> reattaches the surviving terminal AND reports `update_status { state: "done" }`!
    const node2 = await makeNode("0.2.0");
    await node2.start();
    await doneStatusPromise;
    await flushMicrotasks(10);

    expect(node2.reattachedTerminals.map((h) => h.session)).toEqual(["s-keep"]);
    expect(existsSync(paths.updatePendingFile)).toBe(false);
    expect(existsSync(`${binPath}.prev`)).toBe(false);
    const updateStatuses = hubRx.filter((m): m is Extract<NodeToHub, { type: "update_status" }> => m.type === "update_status");
    expect(updateStatuses).toContainEqual({ type: "update_status", round: "rnd-1", version: "0.2.0", state: "updating" });
    expect(updateStatuses).toContainEqual({ type: "update_status", round: "rnd-1", version: "0.2.0", state: "done" });

    await node2.stop({ detachTerminals: true });
  });
});
