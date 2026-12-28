// Unit tests for NodeLauncher (`launch_params`, `launch_id`, 0600 settings_file, ABP_SESSION_ID),
// AttachmentStager (`GET /node/files/{ref}`), CliSocketServer, and offline hook fallback.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookHttpResponse } from "@agent-bridge/bridge";
import { utf8Encode } from "@agent-bridge/protocol";
import * as z from "zod";

import { CliSocketServer } from "../../src/node/cli-socket/server.js";
import { deliverSessionHook } from "../../src/node/hooks/session.js";
import { AttachmentStager } from "../../src/node/launcher/attachments.js";
import { deriveBaseCwd } from "../../src/node/launcher/launch-helpers.js";
import { type LaunchParamsRequest, type LaunchParamsResult, NodeLauncher } from "../../src/node/launcher/launcher.js";
import { createNodePaths, type NodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { SessionTerminals } from "../../src/node/terminal/sessions.js";
import { RepoRegistry } from "../../src/node/worktrees/repos.js";
import type { NodeDownloadRequest, NodeDownloadResponse, NodeHttpClient } from "../../src/platform/http.js";
import { createLogger } from "../../src/shared/log.js";
import { CliSocketResponseSchema } from "../../src/shared/schemas/cli-socket.js";
import { posixHost } from "../support/platform.js";
import { FakeClock, FakeScheduler, FakeUnixTransport, flushMicrotasks } from "./helpers.js";
import { type FakeHostOptions, type FakeProgram, type FakeStartRequest, FakeTerminalDaemon, FakeTerminalHost } from "./terminal-hosts/fake-host.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-launcher-test-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function noopProgram(): FakeProgram {
  return {
    write() {
      // No-op fake program.
    },
    resize() {
      // No-op fake program.
    },
    kill() {
      // No-op fake program.
    },
    onData() {
      return () => undefined;
    },
    onExit() {
      return () => undefined;
    },
    close() {
      // No-op fake program.
    },
  };
}

/** A terminal layer over the in-memory host, recording each started program. */
async function openTerminals(paths: NodePaths, capabilities: FakeHostOptions["capabilities"] = {}) {
  const starts: FakeStartRequest[] = [];
  const daemon = new FakeTerminalDaemon({
    spawn: (request) => {
      starts.push(request);
      return noopProgram();
    },
  });
  const host = new FakeTerminalHost(daemon, { capabilities });
  const terminals = await SessionTerminals.open({ records: new TerminalRecords(paths.terminalsFile), host, scheduler: new FakeScheduler(new FakeClock()) });
  return { starts, daemon, host, terminals };
}

test("deriveBaseCwd strips a recorded subdir case-sensitively on POSIX and handles Windows roots", () => {
  expect(deriveBaseCwd("/work/project/src", "src", "linux")).toBe("/work/project");
  expect(deriveBaseCwd("/work/Project/Src", "src", "linux")).toBe("/work/Project/Src");
  expect(deriveBaseCwd("C:\\Project\\Src", "src", "win32")).toBe("C:\\Project");
  expect(deriveBaseCwd("C:\\Project\\Src", "SRC/packages", "win32")).toBe("C:\\Project\\Src");
  expect(deriveBaseCwd("C:\\Project\\Src\\packages", "SRC\\packages", "win32")).toBe("C:\\Project");
  expect(deriveBaseCwd("C:\\sub", "sub", "win32")).toBe("C:\\");
  expect(deriveBaseCwd("C:/sub", "sub", "win32")).toBe("C:/");
  expect(deriveBaseCwd("\\\\server\\share\\sub", "sub", "win32")).toBe("\\\\server\\share");
  expect(deriveBaseCwd("/sub", "sub", "linux")).toBe("/");
});

describe("node/launcher", () => {
  test("a session on Windows starts the program npm made for Windows, not the shell script beside it", async () => {
    const paths = createNodePaths(makeTempDir());
    const bin = makeTempDir();
    for (const name of ["codex", "codex.cmd"]) writeFileSync(join(bin, name), "");
    const { starts, terminals } = await openTerminals(paths);
    const http: NodeHttpClient = { download: async () => ({ ok: true, status: 200, bytes: utf8Encode("") }) };
    const launcher = new NodeLauncher({
      paths,
      terminals,
      repos: new RepoRegistry({ path: paths.reposFile, clock: new FakeClock(), generateId: () => "ws-1" }),
      attachments: new AttachmentStager({ paths, http, getSource: () => undefined }),
      isHubConnected: () => true,
      defaultCwd: makeTempDir(),
      platform: "win32",
      baseEnv: () => ({ Path: bin, PATHEXT: ".EXE;.cmd" }),
      fetchLaunchParams: async () => ({ env: {} }),
    });
    expect(await launcher.launch("s-win", { abp_session: "s-win", mode: "new" }, { program: "codex", args: ["resume"], env: {} }, {})).toMatchObject({ ok: true });
    expect(starts[0]).toMatchObject({ program: join(bin, "codex.cmd"), args: ["resume"] });
  });

  test("a plain terminal opens the account's shell; a named shell, a command and an unusable SHELL do not", async () => {
    const paths = createNodePaths(makeTempDir());
    const { starts, terminals } = await openTerminals(paths);
    const http: NodeHttpClient = { download: async () => ({ ok: true, status: 200, bytes: utf8Encode("") }) };
    let count = 0;
    const programFor = async (Shell: string | undefined, launch: { readonly config?: Record<string, string>; readonly program?: string; readonly platform?: NodeJS.Platform } = {}) => {
      const launcher = new NodeLauncher({
        paths,
        terminals,
        repos: new RepoRegistry({ path: paths.reposFile, clock: new FakeClock(), generateId: () => "ws-1" }),
        attachments: new AttachmentStager({ paths, http, getSource: () => undefined }),
        isHubConnected: () => true,
        defaultCwd: makeTempDir(),
        platform: launch.platform ?? "linux",
        baseEnv: () => (Shell === undefined ? {} : { SHELL: Shell }),
        fetchLaunchParams: async () => ({ env: {} }),
      });
      const session = `s-${++count}`;
      const request = { abp_session: session, mode: "new" as const, ...(launch.config === undefined ? {} : { config: launch.config }) };
      expect(await launcher.launch(session, request, { program: launch.program ?? "/bin/sh", args: ["-l"], env: {} }, {})).toMatchObject({ ok: true });
      return starts.at(-1)?.program;
    };
    expect(await programFor("/bin/bash")).toBe("/bin/bash");
    expect(await programFor("/bin/bash", { config: { shell: "/bin/sh" } })).toBe("/bin/sh");
    expect(await programFor("/bin/bash", { config: { command: "date" } })).toBe("/bin/sh");
    expect(await programFor("/bin/bash", { program: "claude" })).toBe("claude");
    expect(await programFor("/bin/bash", { platform: "win32" })).toBe("cmd.exe");
    // Not there, not a shell to type into, not set.
    expect(await programFor("/missing/zsh")).toBe("/bin/sh");
    expect(await programFor("/bin/ls")).toBe("/bin/sh");
    expect(await programFor(undefined)).toBe("/bin/sh");
    terminals.detachAll();
    terminals.close();
  });

  test("removes temporary settings when preparation fails after writing settings but before starting the terminal", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const repoDir = makeTempDir();
    const { starts, terminals } = await openTerminals(paths);

    const settingsPath = paths.launchSettingsFile("s-fail");
    const secretInFailure = "fixture-failure-secret-xyz";
    let settingsExistedBeforeFailure = false;
    terminals.start = async () => {
      settingsExistedBeforeFailure = existsSync(settingsPath);
      throw Object.assign(new Error(`terminal host failure ${secretInFailure}`), { code: "ENOSPC" });
    };

    const repos = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => "ws-1" });
    await repos.register(repoDir, "added", "ws-1");
    const http: NodeHttpClient = {
      async download() {
        return { ok: true, status: 200, bytes: utf8Encode("") };
      },
    };
    const attachments = new AttachmentStager({ paths, http, getSource: () => undefined });
    const logs: string[] = [];

    const launcher = new NodeLauncher({
      paths,
      terminals,
      repos,
      attachments,
      isHubConnected: () => true,
      defaultCwd: makeTempDir(),
      log: createLogger({ now: () => clock.now(), write: (line) => logs.push(line) }),
      fetchLaunchParams: async () => ({
        env: { PROVIDER_API_KEY: "fixture-env-key" },
        settings_file: { env: { ANTHROPIC_AUTH_TOKEN: "fixture-settings-key" } },
      }),
    });

    const outcome = await launcher.launch("s-fail", { abp_session: "s-fail", mode: "new" }, { program: "claude", args: [], env: {} }, { workspace: "ws-1" });

    expect(settingsExistedBeforeFailure).toBe(true);
    expect(outcome).toEqual({ ok: false, reason: "ENOSPC" });
    expect(existsSync(settingsPath)).toBe(false);
    expect(existsSync(paths.stagedSessionDir("s-fail"))).toBe(false);
    expect(starts).toEqual([]);
    expect(logs.join("\n").includes(secretInFailure)).toBe(false);
  });

  test("queries launch_params with launch_id, merges 0600 settings_file, adds staged dir, injects ABP_SESSION_ID, and cleans up", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const repoDir = makeTempDir();
    const { starts, terminals } = await openTerminals(paths);
    const providerEnvKey = "fixture-provider-env-key";
    const providerSettingsKey = "fixture-provider-settings-key";
    const repos = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => "ws-1" });
    await repos.register(repoDir, "added", "ws-1");

    const http: NodeHttpClient = {
      async download() {
        return { ok: true, status: 200, bytes: utf8Encode("hi") };
      },
    };
    const attachments = new AttachmentStager({ paths, http, getSource: () => undefined });

    const seenLaunchRequests: LaunchParamsRequest[] = [];
    const logs: string[] = [];
    const launcher = new NodeLauncher({
      paths,
      terminals,
      repos,
      attachments,
      isHubConnected: () => true,
      defaultCwd: makeTempDir(),
      log: createLogger({ now: () => clock.now(), write: (line) => logs.push(line) }),
      fetchLaunchParams: async (req): Promise<LaunchParamsResult> => {
        seenLaunchRequests.push(req);
        return {
          subdir: "packages/app",
          env: { CUSTOM_ENDPOINT: "https://model.example", PROVIDER_API_KEY: providerEnvKey },
          settings_file: {
            env: { ANTHROPIC_AUTH_TOKEN: providerSettingsKey, ANTHROPIC_API_KEY: "" },
            hooks: { Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }] },
          },
          args: ["--verbose"],
        };
      },
    });

    const coveExtKey = "_cove";
    const result = await launcher.launch(
      "s1",
      { abp_session: "s1", mode: "new" },
      {
        program: "claude",
        args: ["--settings", JSON.stringify({ hooks: { PreToolUse: [] }, env: { HOOK_FLAG: "1" } })],
        env: { ABP_SESSION_ID: "s1" },
      },
      { workspace: "ws-1", ext: { [coveExtKey]: { launch: "launch-99" } } },
    );

    expect(result.ok).toBe(true);
    expect(seenLaunchRequests).toEqual([{ session: "s1", launch_id: "launch-99" }]);
    expect(starts).toHaveLength(1);

    const spawned = starts[0];
    expect(spawned?.cwd).toBe(join(repoDir, "packages/app"));
    expect(spawned?.env.CUSTOM_ENDPOINT).toBe("https://model.example");
    expect(spawned?.env.ABP_SESSION_ID).toBe("s1");
    expect(spawned?.env.COVE_NODE_DIR).toBe(paths.root);
    expect(spawned?.env.PROVIDER_API_KEY).toBe(providerEnvKey);

    // 0600 settings file merges inline hooks + launch_params settings_file env!
    const settingsPath = paths.launchSettingsFile("s1");
    expect(existsSync(settingsPath)).toBe(true);
    if (posixHost) expect(statSync(settingsPath).mode & 0o777).toBe(0o600);
    const settingsJson = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(settingsPath, "utf8")));
    expect(settingsJson.hooks).toEqual({
      PreToolUse: [],
      Stop: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
    });
    expect(settingsJson.env).toEqual({ HOOK_FLAG: "1", ANTHROPIC_AUTH_TOKEN: providerSettingsKey, ANTHROPIC_API_KEY: "" });
    const settingsText = JSON.stringify(settingsJson);
    expect(settingsText.includes(providerEnvKey)).toBe(false);
    expect(spawned?.args.filter((a) => a === "--settings")).toHaveLength(1);

    expect(spawned?.args).toContain("--settings");
    expect(spawned?.args).toContain(settingsPath);
    expect(spawned?.args).not.toContain("--add-dir");
    expect(settingsJson.permissions).toEqual({ additionalDirectories: [paths.stagedSessionDir("s1")] });
    expect(spawned?.args).toContain("--verbose");

    const checkNoPlaintext = (contents: string) => {
      for (const secret of [providerEnvKey, providerSettingsKey]) expect(contents.includes(secret)).toBe(false);
    };
    expect(logs).toHaveLength(1);
    checkNoPlaintext(logs.join("\n"));
    checkNoPlaintext(JSON.stringify(spawned?.args));
    for (const entry of readdirSync(paths.root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const filePath = join(entry.parentPath, entry.name);
      if (filePath !== settingsPath) checkNoPlaintext(readFileSync(filePath, "utf8"));
    }

    // Startup cleanup keeps a live session's settings, but discards orphans.
    const stalePath = paths.launchSettingsFile("stale");
    writeFileSync(stalePath, JSON.stringify({ env: { PROVIDER_API_KEY: providerSettingsKey } }), { mode: 0o600 });
    await launcher.cleanupStale(new Set(["s1"]));
    expect(existsSync(stalePath)).toBe(false);
    expect(existsSync(settingsPath)).toBe(true);

    // Session end removes the temporary settings file.
    await launcher.onSessionEnded("s1");
    expect(existsSync(settingsPath)).toBe(false);

    // Reject path traversal subdir.
    const escaping = new NodeLauncher({
      paths,
      terminals,
      repos,
      attachments,
      isHubConnected: () => true,
      defaultCwd: repoDir,
      fetchLaunchParams: async () => ({ subdir: "../../etc", env: {} }),
    });
    const bad = await escaping.launch("s2", { abp_session: "s2", mode: "new" }, { program: "sh", args: [], env: {} }, { workspace: "ws-1" });
    expect(bad.ok).toBe(false);
    expect(bad.reason).toContain("escapes workspace");

    // Login shell binaries like /bin/zsh map to the `shell` agent id in the terminal records so restart reattach finds the adapter.
    const plain = new NodeLauncher({
      paths,
      terminals,
      repos,
      attachments,
      isHubConnected: () => true,
      defaultCwd: repoDir,
      fetchLaunchParams: async () => ({ env: {} }),
    });
    const zshLaunch = await plain.launch("s-zsh", { abp_session: "s-zsh", mode: "new" }, { program: "/bin/zsh", args: ["-l"], env: {} }, { workspace: "ws-1" });
    expect(zshLaunch.ok).toBe(true);
    const recorded = await new TerminalRecords(paths.terminalsFile).load();
    expect(recorded.find((record) => record.session === "s-zsh")?.agent).toBe("shell");

    terminals.detachAll();
    terminals.close();
  });

  test("gives each agent the plugins' tools its own way, and nothing where there are none", async () => {
    const paths = createNodePaths(makeTempDir());
    const { starts, terminals } = await openTerminals(paths);
    const files: unknown[] = [];
    const synced: unknown[] = [];
    const skill = { plugin: "notes", text: "---\ndescription: Notes\n---\n" };
    let tools = true;
    const launcher = new NodeLauncher({
      paths,
      terminals,
      repos: new RepoRegistry({ path: paths.reposFile, clock: new FakeClock(), generateId: () => "ws-1" }),
      attachments: new AttachmentStager({ paths, http: { download: async () => ({ ok: false, status: 404 }) }, getSource: () => undefined }),
      isHubConnected: () => true,
      defaultCwd: makeTempDir(),
      selfCommand: ["/opt/cove", "--flag"],
      addToolServer: async (file, server) => {
        files.push({ file, server });
      },
      syncSkills: async (agent, skills) => {
        synced.push({ agent, skills, running: starts.length });
      },
      fetchLaunchParams: async () => ({ env: {}, ...(tools && { tools: true as const, skills: [skill] }) }),
    });
    const start = async (session: string, program: string) => {
      expect((await launcher.launch(session, { abp_session: session, mode: "new" }, { program, args: ["--prompt"], env: {} }, {})).ok).toBe(true);
      return starts.at(-1)?.args ?? [];
    };
    const env = { COVE_NODE_DIR: paths.root, ABP_SESSION_ID: "s-claude" };
    const [flag = "", value = ""] = (await start("s-claude", "claude")).at(-1)?.split(/=(.*)/s) ?? [];
    expect(flag).toBe("--mcp-config");
    expect(JSON.parse(value)).toEqual({ mcpServers: { cove: { command: "/opt/cove", args: ["--flag", "mcp"], env } } });
    expect((await start("s-codex", "codex")).slice(1)).toEqual(
      ['command="/opt/cove"', 'args=["--flag","mcp"]', "tool_timeout_sec=90", `env.COVE_NODE_DIR=${JSON.stringify(paths.root)}`, 'env.ABP_SESSION_ID="s-codex"'].flatMap((entry) => [
        "-c",
        `mcp_servers.cove.${entry}`,
      ]),
    );
    // Its file is the same for every session.
    expect(await start("s-agy", "agy")).toEqual(["--prompt"]);
    expect(files).toEqual([{ file: ".gemini/config/mcp_config.json", server: { command: "/opt/cove", args: ["--flag", "mcp"], env: { COVE_NODE_DIR: paths.root } } }]);
    expect(await start("s-shell", "/bin/zsh")).toEqual(["--prompt"]);
    // The skills are there before the agent is; a hub that sends none leaves them alone.
    expect(synced.slice(0, 3)).toEqual(["claude-code", "codex", "agy"].map((agent, running) => ({ agent, skills: [skill], running })));
    const before = synced.length;
    tools = false;
    expect(await start("s-none", "codex")).toEqual(["--prompt"]);
    expect(synced).toHaveLength(before);
    terminals.detachAll();
    terminals.close();
  });

  test("keeps long-term keys out of a host that writes startup env, through the cove exec wrapper", async () => {
    const clock = new FakeClock();
    const paths = createNodePaths(makeTempDir());
    const repoDir = makeTempDir();
    const { starts, terminals } = await openTerminals(paths, { writesStartupEnv: true });
    const repos = new RepoRegistry({ path: paths.reposFile, clock, generateId: () => "ws-1" });
    await repos.register(repoDir, "added", "ws-1");
    const http: NodeHttpClient = { download: async () => ({ ok: true, status: 200, bytes: utf8Encode("") }) };
    const attachments = new AttachmentStager({ paths, http, getSource: () => undefined });
    const providerKey = "fixture-provider-key-not-on-disk-in-env";
    const launcher = new NodeLauncher({
      paths,
      terminals,
      repos,
      attachments,
      isHubConnected: () => true,
      defaultCwd: repoDir,
      selfCommand: ["/opt/cove/bin/cove"],
      fetchLaunchParams: async () => ({
        env: { PROVIDER_API_KEY: providerKey, CUSTOM_ENDPOINT: "https://model.example" },
        settings_file: { env: { ANTHROPIC_AUTH_TOKEN: "fixture-settings-key" } },
      }),
    });

    const result = await launcher.launch("s-wrap", { abp_session: "s-wrap", mode: "new" }, { program: "claude", args: ["--verbose"], env: {} }, { workspace: "ws-1" });
    expect(result.ok).toBe(true);
    const started = starts[0];
    const envPath = paths.launchEnvFile("s-wrap");
    expect(started?.program).toBe("/opt/cove/bin/cove");
    expect(started?.args.slice(0, 6)).toEqual(["exec", "--env-file", envPath, "--", "claude", "--verbose"]);
    expect(started?.env.PROVIDER_API_KEY).toBeUndefined();
    expect(started?.env.CUSTOM_ENDPOINT).toBeUndefined();
    expect(started?.env.ABP_SESSION_ID).toBe("s-wrap");
    expect(existsSync(envPath)).toBe(true);
    if (posixHost) expect(statSync(envPath).mode & 0o777).toBe(0o600);
    const envFile = JSON.parse(readFileSync(envPath, "utf8"));
    expect(envFile.env).toEqual({ PROVIDER_API_KEY: providerKey, CUSTOM_ENDPOINT: "https://model.example" });

    await launcher.onSessionEnded("s-wrap");
    expect(existsSync(envPath)).toBe(false);
    terminals.detachAll();
    terminals.close();
  });
});

describe("node/launcher/attachments", () => {
  test("stages attachment over authenticated GET /node/files/{ref} and handles failures cleanly", async () => {
    const paths = createNodePaths(makeTempDir());
    const requests: NodeDownloadRequest[] = [];
    let nextResponse: NodeDownloadResponse = {
      ok: true,
      status: 200,
      bytes: utf8Encode("log line 1\n"),
      contentDisposition: 'attachment; filename="error.log"',
    };

    const http: NodeHttpClient = {
      async download(req) {
        requests.push(req);
        return nextResponse;
      },
    };

    const stager = new AttachmentStager({
      paths,
      http,
      getSource: () => ({ baseAddr: "wss://hub.local:47600", bearerToken: "node-cred", fingerprint: "sha256:aa" }),
    });

    const stagedPath = await stager.stage("s1", "ref-abc");
    expect(stagedPath).toBe(join(paths.stagedSessionDir("s1"), "error.log"));
    expect(requests[0]?.url).toBe("https://hub.local:47600/node/files/ref-abc");
    expect(requests[0]?.bearerToken).toBe("node-cred");
    expect(readFileSync(stagedPath ?? "", "utf8")).toBe("log line 1\n");
    if (posixHost) expect(statSync(stagedPath ?? "").mode & 0o777).toBe(0o600);

    // Unsafe ref rejected without hitting HTTP.
    expect(await stager.stage("s1", "../secret")).toBeUndefined();
    expect(requests).toHaveLength(1);

    // The hub sends a type without a filename for a node download.
    nextResponse = { ok: true, status: 200, bytes: new Uint8Array([0xff, 0xd8, 0xff]), contentType: "image/jpeg; charset=binary" };
    const photo = await stager.stage("s1", "photo-ref");
    expect(photo).toBe(join(paths.stagedSessionDir("s1"), "photo-ref.jpg"));
    if (posixHost) expect(statSync(photo ?? "").mode & 0o777).toBe(0o600);

    // HTTP 404 returns undefined so Bridge reports attachment_unavailable.
    nextResponse = { ok: false, status: 404 };
    expect(await stager.stage("s1", "ref-missing")).toBeUndefined();

    await stager.cleanupSession("s1");
    expect(existsSync(paths.stagedSessionDir("s1"))).toBe(false);
  });
});

describe("node/cli-socket/server", () => {
  test("checks running sessions locally before forwarding and identifies the device when no session is named", async () => {
    const transport = new FakeUnixTransport();
    const paths = createNodePaths(makeTempDir());

    const forwarded: unknown[] = [];
    const server = new CliSocketServer({
      socketPath: paths.cliSocketFile,
      transport,
      sessionAgent: (id) => (id === "s-live" ? "echo" : undefined),
      control: {
        async requestCliCall(params) {
          forwarded.push(params);
          return { ok: true, who: params.identity.kind };
        },
      },
    });
    await server.start();

    const conn = await transport.connect(paths.cliSocketFile);
    const replies: ReturnType<typeof CliSocketResponseSchema.parse>[] = [];
    conn.onLine((line) => replies.push(CliSocketResponseSchema.parse(JSON.parse(line))));

    // 1. An unknown session is rejected before the hub is called.
    conn.sendLine(JSON.stringify({ id: "r1", kind: "call", op: "session/list", params: {}, session_id: "unknown-session" }));
    await flushMicrotasks();
    expect(forwarded).toHaveLength(0);
    expect(replies[0]).toEqual({
      id: "r1",
      ok: false,
      error: { name: "invalid_credentials", retryable: false, message: "session is not running on this node" },
    });

    // 2. A running session id resolves to { kind: "session", session: "s-live" }.
    conn.sendLine(JSON.stringify({ id: "r2", kind: "call", op: "session/list", params: {}, session_id: "s-live" }));
    await flushMicrotasks();
    expect(forwarded[0]).toEqual({ identity: { kind: "session", session: "s-live" }, op: "session/list", params: {} });
    expect(replies[1]).toEqual({ id: "r2", ok: true, result: { ok: true, who: "session" } });

    // 3. Without a session id the caller is the device owner.
    conn.sendLine(JSON.stringify({ id: "r3", kind: "call", op: "device/list", params: {} }));
    await flushMicrotasks();
    expect(forwarded[1]).toEqual({ identity: { kind: "device" }, op: "device/list", params: {} });

    conn.close();
    await server.stop();
  });
});

describe("node/hooks/session", () => {
  test("returns immediate no-decision for held hooks when hub is offline, waits when online", async () => {
    let resolveHook: ((res: HookHttpResponse) => void) | undefined;
    const fakeBridge = {
      onSessionHook() {
        return new Promise<HookHttpResponse>((resolve) => {
          resolveHook = resolve;
        });
      },
    };

    // Hub offline: returns immediate empty 200 without waiting for resolveHook.
    const offline = await deliverSessionHook(fakeBridge, false, "s-live", "{}");
    expect(offline.status).toBe(200);
    expect(offline.body).toBe("");

    // Hub online: waits for the bridge's held hook response.
    const onlinePromise = deliverSessionHook(fakeBridge, true, "s-live", "{}");
    resolveHook?.({ status: 200, headers: { "content-type": "application/json" }, body: utf8Encode('{"decision":"allow"}') });
    const online = await onlinePromise;
    expect(online.body).toBe('{"decision":"allow"}');
  });
});
