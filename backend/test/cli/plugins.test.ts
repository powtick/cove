// `cove plugin` on files of this device: what is written, what is packed, and which plugin an install goes to.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { JsonObject, JsonValue } from "@agent-bridge/protocol";

import { CliSocketClient } from "../../src/cli/client.js";
import type { CliAction } from "../../src/cli/index.js";
import { parseCliArgs } from "../../src/cli/index.js";
import { type GitHere, installPlugin, newPlugin } from "../../src/cli/plugins.js";
import { callWithFiles } from "../../src/cli/tool-files.js";
import type { CliCaller } from "../../src/cli/wait.js";
import { CliSocketServer } from "../../src/node/cli-socket/server.js";
import { callTimeoutMs } from "../../src/ops/index.js";
import { AGENT_TOOL_TIMEOUT_S, NODE_REQUEST_TIMEOUT_MS, PLUGIN_FETCH_TIMEOUT_MS, PLUGIN_PACKAGES_TIMEOUT_MS, PLUGIN_START_TIMEOUT_MS, PLUGIN_TOOL_TIMEOUT_MS } from "../../src/shared/constants.js";
import { pluginManifest } from "../contract/plugin-fixture.js";
import { FakeClock, FakeScheduler, FakeUnixTransport } from "../node/helpers.js";

const folders: string[] = [];
const folder = () => {
  const made = mkdtempSync(join(tmpdir(), "cv-plugin-"));
  folders.push(made);
  return made;
};
afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
});

const offer = (id: string): JsonObject => ({ path: `plugins/${id}`, manifest: { ...JSON.parse(JSON.stringify(pluginManifest)), id } });
const installed = (id: string, key: string): JsonObject => ({
  id,
  kind: "mail",
  key,
  name: "Mail",
  description: "Mail",
  installed_version: "1.0.0",
  state: "running",
  tools: [],
  has_login: false,
  has_settings: false,
  created_at: "2026-12-26T00:00:00Z",
  version: 1,
});

const parse = (...args: string[]) => parseCliArgs(args, { generateRequestId: () => "r1", resolveCwd: (path = ".") => `/here/${path}` });
const meta = expect.anything();

describe("cove plugin arguments", () => {
  test("tells a repository from a folder", () => {
    for (const url of ["https://example.com/a/b.git", "github.com/owner/plugins", "git@github.com:owner/plugins.git", "ssh://git@github.com/owner/plugins"])
      expect(parse("plugin", "install", url)).toMatchObject({ kind: "plugin_install", from: { url } });
    for (const path of ["plugins", "./github.com/owner", "../x", "my.plugins"]) expect(parse("plugin", "install", path)).toMatchObject({ from: { folder: `/here/${path}` } });
  });

  test("builds each command", () => {
    expect(parse("plugin", "new", "lib", "--id", "mail", "--name", "Mail")).toEqual({ kind: "plugin_new", folder: "/here/lib", id: "mail", name: "Mail", meta });
    expect(parse("plugin", "install", "lib", "--plugin", "mail", "--as", "work")).toMatchObject({ plugin: "mail", key: "work", requestId: "r1" });
    expect(parse("plugin", "list")).toMatchObject({ op: "plugin/list" });
    expect(parse("plugin", "list", "mail")).toMatchObject({ op: "plugin/get", params: { plugin: "mail" } });
    expect(parse("plugin", "events", "mail", "--type", "received", "--limit", "5")).toMatchObject({ op: "plugin/events", params: { plugin: "mail", type: "received", limit: 5 } });
    expect(parse("plugin", "logs", "mail")).toMatchObject({ op: "plugin/logs", params: { plugin: "mail" } });
    expect(parse("plugin", "call", "mail", "send", '{"to":"a"}')).toMatchObject({ op: "plugin/call_tool", params: { request_id: "r1", plugin: "mail", tool: "send", arguments: { to: "a" } } });
  });

  test("refuses what it cannot read", () => {
    for (const args of [["install"], ["install", "a", "b"], ["new"], ["logs"], ["call", "mail"], ["call", "mail", "send", "{to"], ["call", "mail", "send", "[1]"], ["remove", "mail"]])
      expect(parse("plugin", ...args).kind).toBe("error");
  });
});

describe("cove plugin new", () => {
  const run = (path: string, given: { id?: string; name?: string } = {}) => newPlugin({ kind: "plugin_new", folder: path, ...given, meta: {} as never });
  const json = (path: string) => JSON.parse(readFileSync(path, "utf8"));

  test("writes a library, then adds a second plugin and leaves the first alone", async () => {
    const path = join(folder(), "library");
    expect(await run(path)).toMatchObject({ ok: true });
    expect(json(join(path, "cove-library.json"))).toMatchObject({ name: expect.any(String) });
    expect(readFileSync(join(path, "plugins/notes/icon.png")).subarray(1, 4).toString()).toBe("PNG");
    writeFileSync(join(path, "README.md"), "mine");
    expect(await run(path, { id: "mail", name: "Mail" })).toMatchObject({ ok: true });
    expect(json(join(path, "plugins/mail/cove-plugin.json"))).toMatchObject({ id: "mail", name: "Mail" });
    expect(readFileSync(join(path, "README.md"), "utf8")).toBe("mine");
    expect(await run(path, { id: "mail" })).toMatchObject({ ok: false, error: { name: "invalid_params" } });
  });

  test("writes nothing into a folder with other things in it, or under a bad id", async () => {
    const path = folder();
    writeFileSync(join(path, "notes.txt"), "mine");
    expect(await run(path)).toMatchObject({ ok: false });
    expect(await run(join(path, "library"), { id: "../up" })).toMatchObject({ ok: false });
    expect(readdirSync(path)).toEqual(["notes.txt"]);
  });
});

test("the node uploads the package and names it, and waits for a hub that starts a plugin", async () => {
  const transport = new FakeUnixTransport();
  const forwarded: unknown[] = [];
  const server = new CliSocketServer({
    socketPath: "/node/cli.sock",
    transport,
    control: {
      requestCliCall: async ({ op, params }) => {
        forwarded.push({ op, params });
        return null;
      },
    },
    uploadFile: async (path) =>
      path === "/gone" ? { ok: false, error: { name: "invalid_params" } } : { ok: true, part: { type: "attachment", ref: `ref of ${path}`, name: "plugin.tar.gz", mime: "application/gzip" } },
  });
  await server.start();
  const client = new CliSocketClient({ socketPath: "/node/cli.sock", transport, scheduler: new FakeScheduler(new FakeClock()) });
  const preview = (files: string[]) => client.call({ op: "plugin/preview", params: { package: "upload" }, files });
  expect(await preview(["/tmp/a"])).toMatchObject({ ok: true });
  expect(forwarded).toEqual([{ op: "plugin/preview", params: { package: "ref of /tmp/a" } }]);
  for (const files of [["/gone"], ["/a", "/b"]]) expect(await preview(files)).toMatchObject({ ok: false, error: { name: "invalid_params" } });
  expect(forwarded).toHaveLength(1);
  expect(callTimeoutMs("session/list")).toBe(NODE_REQUEST_TIMEOUT_MS);
  expect(callTimeoutMs("plugin/install")).toBeGreaterThan(PLUGIN_FETCH_TIMEOUT_MS + PLUGIN_PACKAGES_TIMEOUT_MS + PLUGIN_START_TIMEOUT_MS);
  expect(callTimeoutMs("plugin/call_tool")).toBeGreaterThan(PLUGIN_TOOL_TIMEOUT_MS);
  expect(callTimeoutMs("plugin/answer")).toBeGreaterThan(PLUGIN_TOOL_TIMEOUT_MS + NODE_REQUEST_TIMEOUT_MS);
  expect(callTimeoutMs("plugin/call_tool")).toBeLessThan(AGENT_TOOL_TIMEOUT_S * 1000);
  await server.stop();
});

describe("cove plugin install", () => {
  type Install = Extract<CliAction, { kind: "plugin_install" }>;
  const action = (given: Partial<Install>): Install => ({ kind: "plugin_install", from: { url: "https://example.com/a" }, requestId: "r1", meta: {} as never, ...given });

  const noGit: GitHere = {
    runner: {
      exec: async () => {
        throw new Error("no git here");
      },
    },
    env: {},
  };

  function hub(offers: readonly JsonValue[], present: readonly JsonValue[] = []) {
    const calls: { op: string; params: JsonObject; package?: string[] }[] = [];
    const replies: Record<string, (params: JsonObject) => JsonValue> = {
      "plugin/preview": () => ({ package: "up_1", offers: [...offers] }),
      "plugin/library_add": () => ({ library: { id: "lib_1", url: "https://example.com/a", name: "A", single: false, offers: [...offers], skipped: [], checked_at: "2026-12-26T00:00:00Z" } }),
      "plugin/list": () => ({ items: [...present], cursor: { epoch: 1, seq: 1 } }),
      "plugin/install": () => "installed",
      "plugin/upgrade": () => "upgraded",
    };
    const call: CliCaller = {
      call: async (op, params, files) => {
        const names = files?.[0] === undefined ? undefined : tarNames(gunzipSync(readFileSync(files[0])));
        calls.push({ op, params: params as JsonObject, ...(names && { package: names }) });
        return { ok: true, result: replies[op]?.(params as JsonObject) ?? null };
      },
    };
    return { calls, call };
  }

  function tarNames(bytes: Uint8Array): string[] {
    const names: string[] = [];
    for (let at = 0; at + 512 <= bytes.length && bytes[at] !== 0; ) {
      const text = (from: number, length: number) =>
        Buffer.from(bytes.subarray(at + from, at + from + length))
          .toString()
          .split("\0")[0] ?? "";
      names.push([text(345, 155), text(0, 100)].filter(Boolean).join("/"));
      at += 512 + Math.ceil(Number.parseInt(text(124, 12), 8) / 512) * 512;
    }
    return names;
  }

  test("packs the folder without links, dependencies and hidden files", async () => {
    const path = folder();
    for (const directory of ["src", "node_modules/x", ".git"]) mkdirSync(join(path, directory), { recursive: true });
    for (const file of ["cove-plugin.json", "src/server.ts", "node_modules/x/index.js", ".git/config", ".env"]) writeFileSync(join(path, file), "{}");
    symlinkSync("/etc/hosts", join(path, "hosts"));
    const { calls, call } = hub([offer("mail")]);
    expect(await installPlugin(action({ from: { folder: path } }), call, noGit)).toEqual({ ok: true, result: "installed" });
    expect(calls[0]?.package).toEqual(["cove-plugin.json", "src/server.ts"]);
    expect(calls.at(-1)).toMatchObject({ op: "plugin/install", params: { request_id: "r1", source: { from: "package", package: "up_1" } } });
  });

  /** Git that clones one plugin's files, or fails. */
  function git(stderr?: string) {
    const runs: { args: readonly string[]; prompt: string | undefined; path: string | undefined }[] = [];
    const exec: GitHere["runner"]["exec"] = async (_, args, options) => {
      runs.push({ args: args.slice(0, -1), prompt: options?.env?.GIT_TERMINAL_PROMPT, path: options?.env?.PATH });
      if (stderr !== undefined) return { exitCode: 128, stdout: "", stderr };
      mkdirSync(join(args.at(-1) ?? "", ".git"), { recursive: true });
      for (const file of ["cove-plugin.json", ".git/config"]) writeFileSync(join(args.at(-1) ?? "", file), "{}");
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    return { runs, here: { runner: { exec }, env: { PATH: "/bin" } } };
  }

  /** A hub that cannot read the repository. */
  function blind(reason: string) {
    const { calls, call } = hub([offer("mail")]);
    const refusing: CliCaller = {
      call: async (op, params, files) => (op === "plugin/library_add" ? { ok: false, error: { name: "library_unreachable", retryable: true, reason } } : call.call(op, params, files)),
    };
    return { calls, call: refusing };
  }

  test("clones what the hub cannot read with this device's git, and never waits for an answer to git", async () => {
    const { calls, call } = blind("not_found");
    for (const [url, cloned] of [
      ["https://git.example/ada/private", "https://git.example/ada/private"],
      ["git.example/ada/private", "https://git.example/ada/private"],
      ["git@git.example:ada/private.git", "git@git.example:ada/private.git"],
      ["ssh://git@git.example/ada/private", "ssh://git@git.example/ada/private"],
    ] as const) {
      const { runs, here } = git();
      expect(await installPlugin(action({ from: { url } }), call, here)).toEqual({ ok: true, result: "installed" });
      expect(runs).toEqual([{ args: ["clone", "--quiet", "--depth", "1", "--", cloned], prompt: "0", path: "/bin" }]);
      expect(calls.at(-3)?.package).toEqual(["cove-plugin.json"]);
      expect(calls.at(-1)).toMatchObject({ op: "plugin/install", params: { source: { from: "package", package: "up_1" } } });
    }
  });

  test("says what git said, and does not clone when the hub's network is the trouble", async () => {
    const failing = git("Cloning into 'x'...\nfatal: Authentication failed");
    expect(await installPlugin(action({}), blind("not_found").call, failing.here)).toMatchObject({
      ok: false,
      error: { name: "library_unreachable", message: "git clone: fatal: Authentication failed" },
    });
    const unused = git();
    expect(await installPlugin(action({}), blind("network").call, unused.here)).toMatchObject({ ok: false, error: { reason: "network" } });
    expect(unused.runs).toEqual([]);
  });

  test("asks which one when a library has several", async () => {
    const offers = [offer("mail"), offer("chat")];
    const { calls, call } = hub(offers);
    expect(await installPlugin(action({}), call, noGit)).toMatchObject({ ok: false, error: { message: "name one with --plugin: mail, chat" } });
    expect(await installPlugin(action({ plugin: "chat" }), call, noGit)).toMatchObject({ ok: true });
    expect(calls.at(-1)).toMatchObject({ op: "plugin/install", params: { source: { from: "library", library: "lib_1", path: "plugins/chat" } } });
  });

  test("upgrades the plugin that is there, and --as names another account", async () => {
    const first = installed("plg_1", "mail");
    const second = installed("plg_2", "work");
    const offers = [offer("mail")];
    const last = async (present: readonly JsonValue[], key?: string) => {
      const { calls, call } = hub(offers, present);
      await installPlugin(action(key === undefined ? {} : { key }), call, noGit);
      return calls.at(-1);
    };
    expect(await last([first])).toMatchObject({ op: "plugin/upgrade", params: { plugin: "plg_1" } });
    expect(await last([first, second])).toMatchObject({ op: "plugin/upgrade", params: { plugin: "plg_1" } });
    expect(await last([first, second], "work")).toMatchObject({ op: "plugin/upgrade", params: { plugin: "plg_2" } });
    expect(await last([first], "work")).toMatchObject({ op: "plugin/install", params: { key: "work" } });
  });
});

test("plugin call resolves file slots on the session device and abandons incomplete uploads before asking for approval", async () => {
  const transport = new FakeUnixTransport();
  const forwarded: unknown[] = [];
  const paths: string[] = [];
  const discarded: string[] = [];
  const transfers: string[] = [];
  const tool = {
    plugin: "plg_1",
    plugin_key: "example",
    plugin_name: "Example",
    name: "export",
    title: "Export",
    description: "Export files.",
    access: "write",
    input_schema: { type: "object", properties: { docs: { type: "array", items: { type: "string", format: "file" } } } },
  };
  const server = new CliSocketServer({
    socketPath: "/node/cli.sock",
    transport,
    sessionDirectory: () => "/repo",
    sessionAgent: () => "codex",
    cancelTransfer: async (id) => {
      discarded.push(id);
    },
    control: {
      requestCliCall: async ({ op, params }) => {
        if (op === "plugin/tools") return { revision: "1", tools: [tool] };
        forwarded.push({ op, params });
        return null;
      },
    },
    uploadFile: async (path, id) => {
      paths.push(path);
      transfers.push(id!);
      const name = path.split("/").at(-1)!;
      if (name.startsWith("bad-")) return { ok: false, error: { name: name.slice(4) } };
      return { ok: true, part: { type: "attachment", ref: "uploaded", name, mime: "application/octet-stream" } };
    },
  });
  await server.start();
  try {
    const client = new CliSocketClient({ socketPath: "/node/cli.sock", transport, scheduler: new FakeScheduler(new FakeClock()) });
    const call = (docs: string[]) =>
      callWithFiles((op, params, files) => client.call({ op, params, ...(files && { files }), sessionId: "session" }), { request_id: "test", plugin: "example", tool: "export", arguments: { docs } });
    expect(await call(["a", "/home/b"])).toMatchObject({ ok: true });
    expect(paths).toEqual(["/repo/a", "/home/b"]);
    expect(transfers[0]).toBeTruthy();
    expect(transfers[0]).toBe(transfers[1]);
    expect(forwarded).toMatchObject([{ op: "plugin/call_tool", params: { arguments: { docs: ["0", "1"] }, transfer: transfers[0] } }]);
    for (const name of ["not_found", "not_a_file", "permission_denied", "attachment_too_large"]) {
      const result = await call(["a", "/private/bad-" + name]);
      expect(result).toMatchObject({ ok: false, error: { name: "invalid_arguments", message: expect.stringContaining("bad-" + name) } });
      expect(JSON.stringify(result)).not.toContain("/private/");
      expect(discarded.at(-1)).toBe(transfers.at(-1));
    }
    expect(new Set(discarded).size).toBe(4);
    expect(forwarded).toHaveLength(1);
  } finally {
    await server.stop();
  }
});
