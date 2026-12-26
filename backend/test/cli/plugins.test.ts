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
import { installPlugin, newPlugin } from "../../src/cli/plugins.js";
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
    for (const url of ["https://example.com/a/b.git", "github.com/owner/plugins"]) expect(parse("plugin", "install", url)).toMatchObject({ kind: "plugin_install", from: { url } });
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
  expect(callTimeoutMs("plugin/call_tool")).toBeLessThan(AGENT_TOOL_TIMEOUT_S * 1000);
  await server.stop();
});

describe("cove plugin install", () => {
  type Install = Extract<CliAction, { kind: "plugin_install" }>;
  const action = (given: Partial<Install>): Install => ({ kind: "plugin_install", from: { url: "https://example.com/a" }, requestId: "r1", meta: {} as never, ...given });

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
    expect(await installPlugin(action({ from: { folder: path } }), call)).toEqual({ ok: true, result: "installed" });
    expect(calls[0]?.package).toEqual(["cove-plugin.json", "src/server.ts"]);
    expect(calls.at(-1)).toMatchObject({ op: "plugin/install", params: { request_id: "r1", source: { from: "package", package: "up_1" } } });
  });

  test("asks which one when a library has several", async () => {
    const offers = [offer("mail"), offer("chat")];
    const { calls, call } = hub(offers);
    expect(await installPlugin(action({}), call)).toMatchObject({ ok: false, error: { message: "name one with --plugin: mail, chat" } });
    expect(await installPlugin(action({ plugin: "chat" }), call)).toMatchObject({ ok: true });
    expect(calls.at(-1)).toMatchObject({ op: "plugin/install", params: { source: { from: "library", library: "lib_1", path: "plugins/chat" } } });
  });

  test("upgrades the plugin that is there, and --as names another account", async () => {
    const first = installed("plg_1", "mail");
    const second = installed("plg_2", "work");
    const offers = [offer("mail")];
    const last = async (present: readonly JsonValue[], key?: string) => {
      const { calls, call } = hub(offers, present);
      await installPlugin(action(key === undefined ? {} : { key }), call);
      return calls.at(-1);
    };
    expect(await last([first])).toMatchObject({ op: "plugin/upgrade", params: { plugin: "plg_1" } });
    expect(await last([first, second])).toMatchObject({ op: "plugin/upgrade", params: { plugin: "plg_1" } });
    expect(await last([first, second], "work")).toMatchObject({ op: "plugin/upgrade", params: { plugin: "plg_2" } });
    expect(await last([first], "work")).toMatchObject({ op: "plugin/install", params: { key: "work" } });
  });
});
