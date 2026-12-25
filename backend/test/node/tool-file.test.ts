// The `cove` entry in Antigravity's list of MCP servers: only Cove's own entry is ever touched.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toolServer } from "../../src/node/agents/tool-server.js";
import { reconcileAgentFiles } from "../../src/node/integrations/reconcile.js";
import { reconcileToolFile, type ToolFileMode } from "../../src/node/integrations/tool-file.js";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function setup(text?: string) {
  const homeDir = mkdtempSync(join(tmpdir(), "cove-tools-"));
  homes.push(homeDir);
  mkdirSync(join(homeDir, ".gemini/config"), { recursive: true });
  const path = join(homeDir, ".gemini/config/mcp_config.json");
  if (text !== undefined) writeFileSync(path, text);
  const run = (mode: ToolFileMode, bin = "/opt/cove") => reconcileToolFile({ path, server: toolServer([bin], "/node"), mode, clock: { now: () => 5 }, platform: "linux" });
  return { homeDir, path, run, read: () => JSON.parse(readFileSync(path, "utf8")) };
}
const entry = (command: string) => ({ command, args: ["mcp"], env: { COVE_NODE_DIR: "/node" } });

test("enters the tools into a missing, an empty and a used file, and leaves the other servers alone", async () => {
  for (const text of [undefined, "", "{}"]) {
    const { read, run } = setup(text);
    expect(await run("add")).toEqual({ state: "repaired" });
    expect(await run("add")).toEqual({ state: "ok" });
    expect(read()).toEqual({ mcpServers: { cove: entry("/opt/cove") } });
  }
  const others = { theme: "dark", mcpServers: { docs: { url: "https://example.com" } } };
  const { read, run } = setup(JSON.stringify(others));
  await run("add");
  expect(read()).toEqual({ ...others, mcpServers: { ...others.mcpServers, cove: entry("/opt/cove") } });
  expect(await run("uninstall")).toEqual({ state: "repaired" });
  expect(read()).toEqual(others);
});

test("never creates the entry by itself, but keeps one that is there up to date", async () => {
  const fresh = setup();
  for (const mode of ["check", "install", "uninstall"] as const) expect(await fresh.run(mode)).toBeUndefined();
  expect(existsSync(fresh.path)).toBe(false);
  const { read, run } = setup();
  await run("add");
  expect(await run("check", "/new/cove")).toEqual({ state: "needs_repair" });
  expect(await run("install", "/new/cove")).toEqual({ state: "repaired" });
  expect(read().mcpServers.cove).toEqual(entry("/new/cove"));
});

test("a server of the user's own named cove, and a file that is not JSON, stay as they are", async () => {
  for (const [text, state] of [
    [JSON.stringify({ mcpServers: { cove: { command: "/usr/bin/other", args: ["mcp"] } } }), "conflict"],
    ["{ // mine", "corrupt"],
    ["[]", "corrupt"],
    [JSON.stringify({ mcpServers: null }), "corrupt"],
  ] as const) {
    const { path, run } = setup(text);
    expect(await run("add")).toMatchObject({ state });
    for (const mode of ["install", "uninstall"] as const) expect(await run(mode)).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(text);
  }
});

test("the node's check of the agent files covers the entry once it is there", async () => {
  const { homeDir, path, run } = setup();
  const kinds = async (mode: "install" | "uninstall") =>
    (await reconcileAgentFiles({ homeDir, bin: "/opt/cove", nodeDir: "/node", platform: "linux", clock: { now: () => 5 }, programExists: async () => true }, mode)).filter(
      (file) => file.kind === "tools",
    );
  expect(await kinds("install")).toEqual([]);
  await run("add");
  expect(await kinds("install")).toEqual([{ agent: "agy", kind: "tools", state: "ok" }]);
  expect(await kinds("uninstall")).toEqual([{ agent: "agy", kind: "tools", state: "repaired" }]);
  expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ mcpServers: {} });
});
