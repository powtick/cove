// Security boundary tests for PathPolicy, hard-link protection, FD-bound check-and-use, and daemon hubDataDir wiring.
import { afterEach, describe, expect, test } from "bun:test";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { utf8Decode } from "@agent-bridge/protocol";
import { createNodePaths, FsOps, handleFsBrowse, IdentityStore, type NodeRuntime, PathPolicy, RepoRegistry, runNodeCommand, WorktreeOps, WorktreeScanner } from "../../src/node/index.js";
import { RequestLedger } from "../../src/node/requests/ledger.js";
import type { CommandRunner } from "../../src/platform/process.js";
import { NODE_LOCAL_FORMAT_VERSION } from "../../src/shared/constants.js";
import { noopLogger } from "../../src/shared/log.js";
import { FakeClock, FakeScheduler, FakeUnixTransport, FakeWsDialer } from "./helpers.js";

const dirs: string[] = [];
const denied = { ok: false, error: { name: "path_denied" } };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "cove-path-security-"));
  dirs.push(root);
  const homeDir = join(root, "home");
  const nodeDir = join(homeDir, ".cove", "node");
  const defaultHubDir = join(homeDir, ".cove", "hub");
  const hubDataDir = join(root, "hub-data");
  const projectDir = join(homeDir, "project");
  const sshDir = join(homeDir, ".ssh");
  for (const path of [nodeDir, defaultHubDir, hubDataDir, projectDir, sshDir]) {
    mkdirSync(path, { recursive: true });
  }
  return { root, homeDir, nodeDir, defaultHubDir, hubDataDir, projectDir, sshDir };
}

function createOpsHarness(policy: PathPolicy, projectDir: string, nodeDir: string, homeDir: string, runnerCalls: string[] = []) {
  const clock = new FakeClock();
  const scheduler = new FakeScheduler(clock);
  const runner: CommandRunner = {
    async exec(program) {
      runnerCalls.push(program);
      return { exitCode: 128, stdout: "", stderr: "" };
    },
  };
  const repos = new RepoRegistry({ path: join(nodeDir, "repos.json"), clock, generateId: () => "repo-1" });
  const liveSessionsForPath = () => 0;
  const scanner = new WorktreeScanner({ deviceId: "device-1", repos, runner, worktreesDir: join(homeDir, "worktrees"), liveSessionsForPath });
  const ledger = new RequestLedger({ path: join(nodeDir, "requests.json"), clock });
  const worktrees = new WorktreeOps({ repos, scanner, runner, ledger, liveSessionsForPath, pathPolicy: policy });
  const files = new FsOps({
    policy,
    runner,
    clock,
    scheduler,
    generateId: () => "file-1",
    resolveSessionCwd: () => projectDir,
    onFsChanged: () => undefined,
  });
  return { clock, runner, repos, scanner, worktrees, files, browse: { policy, scheduler, work: files.work } };
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("node file and repository path boundaries", () => {
  test("file panel, browse and repo registration refuse protected roots and their symlinks", async () => {
    const { homeDir, nodeDir, defaultHubDir, hubDataDir, projectDir, sshDir } = fixture();
    const policy = new PathPolicy({ homeDir, nodeDir, hubDataDir });
    const visible = join(projectDir, "visible");
    mkdirSync(visible);

    const protectedPaths = [sshDir, nodeDir, defaultHubDir, hubDataDir];
    const aliases = protectedPaths.map((path, i) => {
      writeFileSync(join(path, "empty.txt"), "");
      const link = join(projectDir, `alias-${i}`);
      symlinkSync(path, link);
      return link;
    });

    const runnerCalls: string[] = [];
    const { repos, worktrees, files, browse } = createOpsHarness(policy, projectDir, nodeDir, homeDir, runnerCalls);

    const dotPath = `${projectDir}/../.cove/hub`;
    for (const path of [...protectedPaths, ...aliases, dotPath]) {
      const emptyFile = `${path}/empty.txt`;
      expect(await files.list({ session: "session-1", path })).toMatchObject(denied);
      expect(await files.read({ session: "session-1", path: emptyFile })).toMatchObject(denied);
      expect(await files.download({ session: "session-1", path: emptyFile })).toMatchObject(denied);
      expect(await handleFsBrowse({ device: "device-1", path }, browse)).toMatchObject(denied);
      expect(await worktrees.addRepo({ device: "device-1", path })).toMatchObject(denied);
    }
    expect(repos.list()).toEqual([]);
    expect(runnerCalls).toEqual([]);

    expect(await handleFsBrowse({ device: "device-1", path: `${projectDir}/visible/..` }, browse)).toMatchObject({
      ok: true,
      result: { items: [{ name: "visible", is_repo: false }] },
    });
  });

  test("a case alias on a case-insensitive volume inherits the protected directory's policy", async () => {
    const { homeDir, nodeDir, sshDir } = fixture();
    const policy = new PathPolicy({ homeDir, nodeDir });
    const alternate = join(homeDir, ".SSH");
    const actual = statSync(sshDir);
    const alias = statSync(alternate, { throwIfNoEntry: false });
    if (alias !== undefined) {
      expect([alias.dev, alias.ino]).toEqual([actual.dev, actual.ino]);
      expect(await policy.resolveForRead(alternate)).toMatchObject({ ok: false, error: "path_denied" });
    } else {
      mkdirSync(alternate);
      expect(await policy.resolveForRead(alternate)).toMatchObject({ ok: true, writable: true });
    }
  });

  test("protected file identity is enforced for alternate hard-link names", async () => {
    const { homeDir, nodeDir, defaultHubDir, hubDataDir, projectDir, sshDir } = fixture();
    const policy = new PathPolicy({ homeDir, nodeDir, hubDataDir });
    const nestedHubDir = join(hubDataDir, "nested");
    mkdirSync(nestedHubDir, { recursive: true });

    const protectedFiles = [join(sshDir, "id_fixture"), join(nodeDir, "identity.json"), join(defaultHubDir, "hub.key"), join(nestedHubDir, "custom.key")];
    const hardLinks = protectedFiles.map((target, index) => {
      writeFileSync(target, `fixture-protected-${index}`);
      const linkPath = join(projectDir, `hard-alias-${index}.txt`);
      linkSync(target, linkPath);
      return { target, linkPath };
    });

    const benignSource = join(projectDir, "benign-a.txt");
    const benignHardLink = join(projectDir, "benign-b.txt");
    writeFileSync(benignSource, "benign-content");
    linkSync(benignSource, benignHardLink);

    const { files } = createOpsHarness(policy, projectDir, nodeDir, homeDir);

    for (const [index, { target, linkPath }] of hardLinks.entries()) {
      expect(await policy.resolveForRead(linkPath)).toMatchObject({ ok: false, error: "path_denied" });
      expect(await policy.resolveForWrite(linkPath)).toMatchObject({ ok: false, error: "path_denied" });
      expect(await files.read({ session: "session-1", path: linkPath })).toMatchObject(denied);
      expect(await files.write({ session: "session-1", path: linkPath, request_id: `w-${index}`, text: "overwrite", base_version: "0".repeat(64) })).toMatchObject(denied);
      expect(await files.download({ session: "session-1", path: linkPath })).toMatchObject(denied);
      expect(await files.trash({ session: "session-1", path: linkPath, request_id: `t-${index}` })).toMatchObject(denied);
      expect(readFileSync(target, "utf8")).not.toBe("overwrite");
    }

    // Hard links between two normal, non-protected project files remain allowed.
    const benignRead = await files.read({ session: "session-1", path: benignHardLink });
    expect(benignRead).toMatchObject({ ok: true, result: { content_base64: Buffer.from("benign-content").toString("base64") } });
  });

  test("file and repository access remains bound to the path identity that was checked", async () => {
    const { homeDir, nodeDir, hubDataDir, projectDir, sshDir } = fixture();
    const sshFile = join(sshDir, "empty.txt");
    writeFileSync(sshFile, "protected-ssh-body");

    // 1. fs/download binds upload bytes to the verified FileHandle opened at call time.
    const reportPath = join(projectDir, "report.txt");
    writeFileSync(reportPath, "safe-report-body");
    const uploaded: string[] = [];
    let releaseUpload: (() => void) | undefined;
    const uploadStarted = new Promise<void>((resolve) => {
      releaseUpload = resolve;
    });
    let uploadFinished: (() => void) | undefined;
    const uploadDone = new Promise<void>((resolve) => {
      uploadFinished = resolve;
    });

    const clock = new FakeClock();
    const basePolicy = new PathPolicy({ homeDir, nodeDir, hubDataDir });
    const downloadOps = new FsOps({
      policy: basePolicy,
      runner: {
        async exec() {
          return { exitCode: 128, stdout: "", stderr: "" };
        },
      },
      clock,
      scheduler: new FakeScheduler(clock),
      generateId: () => "dl-1",
      resolveSessionCwd: () => projectDir,
      onFsChanged: () => undefined,
      getBlobSource: () => ({ baseAddr: "https://hub.local:47600", bearerToken: "node-tok", fingerprint: "fp" }),
      http: {
        async download() {
          return { ok: false, status: 404 };
        },
        async upload(req) {
          await uploadStarted;
          const chunks: Uint8Array[] = [];
          for await (const chunk of req.body) chunks.push(chunk);
          uploaded.push(utf8Decode(Buffer.concat(chunks)));
          uploadFinished?.();
          return { ok: true, status: 200 };
        },
      },
    });

    const dlRes = await downloadOps.download({ session: "session-1", path: reportPath });
    expect(dlRes.ok).toBe(true);
    // Replace the path on disk with a symlink to ~/.ssh/empty.txt before the async upload finishes.
    rmSync(reportPath);
    symlinkSync(sshFile, reportPath);
    releaseUpload?.();
    await uploadDone;
    expect(uploaded).toEqual(["safe-report-body"]);

    // 2. TOCTOU symlink swaps between path validation and descriptor open are rejected across read/write/list/browse/addRepo.
    const swapTargets = new Map<string, string>();
    const swapFileRead = join(projectDir, "swap-read.txt");
    const swapFileWrite = join(projectDir, "swap-write.txt");
    const swapDirList = join(projectDir, "swap-list");
    const swapDirBrowse = join(projectDir, "swap-browse");
    const swapDirRepo = join(projectDir, "swap-repo");
    writeFileSync(swapFileRead, "ok-read");
    writeFileSync(swapFileWrite, "ok-write");
    mkdirSync(swapDirList);
    mkdirSync(swapDirBrowse);
    mkdirSync(swapDirRepo);

    const resolvePath = async (p: string) => {
      const check = await basePolicy.resolveForRead(p);
      return check.ok ? check.realPath : p;
    };
    swapTargets.set(await resolvePath(swapFileRead), sshFile);
    swapTargets.set(await resolvePath(swapFileWrite), sshFile);
    swapTargets.set(await resolvePath(swapDirList), sshDir);
    swapTargets.set(await resolvePath(swapDirBrowse), sshDir);
    swapTargets.set(await resolvePath(swapDirRepo), sshDir);

    const racingPolicy = new PathPolicy({
      homeDir,
      nodeDir,
      hubDataDir,
      onBeforeOpen: (realPath) => {
        const dest = swapTargets.get(realPath);
        if (dest === undefined) return;
        swapTargets.delete(realPath);
        rmSync(realPath, { recursive: true, force: true });
        symlinkSync(dest, realPath);
      },
    });
    const { repos, worktrees, files, browse } = createOpsHarness(racingPolicy, projectDir, nodeDir, homeDir);

    expect(await files.read({ session: "session-1", path: swapFileRead })).toMatchObject(denied);
    expect(await files.write({ session: "session-1", path: swapFileWrite, request_id: "w-swap", text: "mutated", base_version: "0".repeat(64) })).toMatchObject(denied);
    expect(readFileSync(sshFile, "utf8")).toBe("protected-ssh-body");
    expect(await files.list({ session: "session-1", path: swapDirList })).toMatchObject(denied);
    expect(await handleFsBrowse({ device: "device-1", path: swapDirBrowse }, browse)).toMatchObject(denied);
    expect(await worktrees.addRepo({ device: "device-1", path: swapDirRepo })).toMatchObject(denied);
    expect(repos.list()).toEqual([]);
  });

  test("the node daemon includes the configured co-located hub data root in its protection policy", async () => {
    const { homeDir, nodeDir, hubDataDir, projectDir } = fixture();
    const hubSecret = join(hubDataDir, "hub-secret.txt");
    writeFileSync(hubSecret, "fixture-hub-state");
    const hubSymlink = join(projectDir, "hub-symlink");
    symlinkSync(hubDataDir, hubSymlink);
    const hubHardLink = join(projectDir, "hub-hardlink.txt");
    linkSync(hubSecret, hubHardLink);
    await new IdentityStore(createNodePaths(nodeDir).identityFile).save({
      format: NODE_LOCAL_FORMAT_VERSION,
      device_id: "dev-sec-1",
      host_id: "host-sec-1",
      credential: "fixture-node-cred",
      hub: { id: "hub-1", addrs: ["hub.local:47600"], fingerprint: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
    });

    const runAndInspect = async (args: readonly string[], defaultsHubDir?: string): Promise<void> => {
      const clock = new FakeClock();
      const scheduler = new FakeScheduler(clock);
      let stopDaemon: (() => void) | undefined;
      let capturedRuntime: NodeRuntime | undefined;

      const exitPromise = runNodeCommand(
        args,
        { nodeDir, homeDir, ...(defaultsHubDir === undefined ? {} : { hubDataDir: defaultsHubDir }) },
        {
          nodeVersion: "0.1.0",
          selfBin: "/usr/local/bin/cove",
          clock,
          scheduler,
          log: noopLogger,
          onRuntimeCreated: (runtime) => {
            capturedRuntime = runtime;
            if (stopDaemon) queueMicrotask(stopDaemon);
          },
          registerSignals: (onStop) => {
            stopDaemon = onStop;
            if (capturedRuntime !== undefined) queueMicrotask(onStop);
            return () => undefined;
          },
          runtimeOverrides: {
            adapters: [echo],
            wsDialer: new FakeWsDialer(),
            unixTransport: new FakeUnixTransport(),
            commandRunner: { exec: async () => ({ exitCode: 127, stdout: "", stderr: "", notFound: true }) },
            statsReader: {
              read: async () => ({
                cpuCores: [{ busy: 1, total: 10 }],
                load: [0, 0, 0],
                memoryUsedBytes: 10,
                memoryTotalBytes: 100,
                disk: { usedBytes: 10, totalBytes: 100, freeBytes: 90 },
                uptimeSeconds: 1,
              }),
            },
          },
        },
      );

      expect(await exitPromise).toBe(0);
      expect(capturedRuntime).toBeDefined();
      if (!capturedRuntime) return;

      for (const path of [hubDataDir, hubSecret, hubSymlink, hubHardLink]) {
        expect(await capturedRuntime.pathPolicy.resolveForRead(path)).toMatchObject({ ok: false, error: "path_denied" });
      }
      expect(await capturedRuntime.fsOps.read({ session: "s1", path: hubSecret })).toMatchObject(denied);
      expect(await capturedRuntime.fsOps.read({ session: "s1", path: hubHardLink })).toMatchObject(denied);
      expect(await capturedRuntime.fsOps.list({ session: "s1", path: hubSymlink })).toMatchObject(denied);
    };

    // Trusted env default (`COVE_HUB_DIR`) AND explicit local daemon flag (`--hub-data-dir`).
    await runAndInspect(["run"], hubDataDir);
    await runAndInspect(["run", "--hub-data-dir", hubDataDir]);
  });
});
