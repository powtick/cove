// Windows global hook commands, attribution and the hook pointer file.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";

import { reconcileHookSocket } from "../../src/node/integrations/hook-socket.js";
import { hookCommand, ownsHookCommand, planHooks, validHookBinary } from "../../src/node/integrations/plan.js";
import { AGENT_HOOKS } from "../../src/shared/agent-hooks.js";
import { cliSocketPath, encodeHookSocketPointer, readHookSocketPointer } from "../../src/shared/node-socket.js";
import type { AgentFileStatus } from "../../src/shared/schemas/device.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-win-hooks-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("Windows hook commands double-quote the executable and belong only to Cove's exact forms", () => {
  const bin = "C:\\Program Files\\Cove\\cove.exe";
  expect(hookCommand({ source: AGENT_HOOKS.get("codex")!, target: { scope: "user", format: "json" }, agent: "codex", bin }, "win32")).toBe(`"${bin}" hook codex`);
  // Codex rejects a leading quoted word from its cmd wrapper, so a plain path stays unquoted for it only.
  const plain = "C:\\Users\\me\\.cove\\bin\\cove.exe";
  expect(hookCommand({ source: AGENT_HOOKS.get("codex")!, target: { scope: "user", format: "json" }, agent: "codex", bin: plain }, "win32")).toBe(`${plain} hook codex`);
  expect(hookCommand({ source: AGENT_HOOKS.get("claude-code")!, target: { scope: "user", format: "json" }, agent: "claude-code", bin: plain }, "win32")).toBe(`"${plain}" hook claude-code`);
  const source = hookCommand(
    {
      source: AGENT_HOOKS.get("codex")!,
      target: { scope: "user", format: "json" },
      agent: "codex",
      bin: "C:\\tools\\bun.exe",
      args: ["--conditions=source", "C:\\src dir\\cli.ts"],
    },
    "win32",
  );
  expect(source).toBe('C:\\tools\\bun.exe --conditions=source "C:\\src dir\\cli.ts" hook codex');
  for (const command of [`"${bin}" hook agy`, source, `"${bin}" "hook" codex`, "C:\\cove.exe hook codex", '"C:\\old disk\\cove.exe" hook retired-agent']) {
    expect(ownsHookCommand(command, "win32")).toBe(true);
  }
  for (const command of [
    "cove hook agy",
    '"C:\\Program Files\\Cove\\cove.exe" hook agy & echo mine',
    '"C:\\Program Files\\Cove\\cove.exe" hook agy | more',
    '"C:\\Program Files\\Cove\\cove.exe" hook agy > out',
    '"C:\\Program Files\\Cove\\cove.exe" hook',
    '"C:\\Program Files\\Cove\\cove.exe" hooks agy',
    '"C:\\Program Files\\Cove\\cove.exe" hook A',
    "bun --conditions=source C:\\src\\cli.ts hook codex",
    "C:\\tools\\bun.exe --preload C:\\src\\cli.ts hook codex",
    "C:\\tools\\bun.exe --conditions=source C:\\src\\mine.ts hook codex",
    'C:\\Program Files\\Cove\\cove.exe" hook agy',
    '-n "$ABP_SESSION_ID" ] || exit 0; exec /old/cove hook agy',
  ]) {
    expect(ownsHookCommand(command, "win32")).toBe(false);
  }
  expect(validHookBinary("C:\\bin\\other.exe", [], true, "win32")).toBe(false);
  expect(validHookBinary("relative\\cove.exe", [], true, "win32")).toBe(false);
  expect(validHookBinary("C:\\bin\\cove.exe", [], true, "win32")).toBe(true);
  expect(ownsHookCommand(`"${bin}" hook codex`, "linux")).toBe(false);
});

for (const [agent, source] of AGENT_HOOKS) {
  test(`Windows ${agent} hooks install idempotently with native paths and uninstall cleanly`, () => {
    const target = source.targets({ facts: { home: "C:\\Users\\me" } }).find((entry) => entry.scope === "user")!;
    const path = win32.normalize(target.path!);
    expect(path.startsWith("C:\\Users\\me\\")).toBe(true);
    expect(path.includes("/")).toBe(false);
    const file = { source, target: { ...target, path }, agent, bin: "C:\\Program Files\\Cove\\cove.exe" };
    const user = { type: "command", command: "my-tool hook agy" };
    const pristine =
      agent === "agy"
        ? { one: { Stop: [user] } }
        : agent === "claude-code"
          ? { model: "mine", permissions: {}, hooks: { Stop: [{ hooks: [user] }] } }
          : { description: "my hooks", hooks: { Stop: [{ hooks: [user] }] } };
    const existing = JSON.stringify(pristine);
    const installed = planHooks(file, existing, "install", "win32");
    if (!installed.ok) throw new Error(installed.error);
    const expected = JSON.stringify('"C:\\Program Files\\Cove\\cove.exe" hook ' + agent);
    expect(installed.value.changed).toBe(true);
    expect(installed.value.after.split(expected).length - 1).toBe(source.required.length);
    expect(planHooks(file, installed.value.after, "install", "win32")).toMatchObject({ ok: true, value: { changed: false } });
    const removed = planHooks(file, installed.value.after, "uninstall", "win32");
    if (!removed.ok) throw new Error(removed.error);
    expect(JSON.parse(removed.value.after)).toEqual(pristine);
  });
}

test("Windows hooks pointer file follows the selected node directory without symlinks", async () => {
  const home = makeTempDir();
  const status = (agent: string): AgentFileStatus => ({ agent, kind: "hooks", state: "ok" });
  const files = () => [status("codex")];
  const pointer = join(home, ".cove", "hook.json");
  const custom = "C:\\Users\\me\\custom node";
  const moved = "C:\\Users\\me\\moved node";
  const run = async (mode: "check" | "install" | "uninstall", nodeDir?: string) => {
    const list = files();
    await reconcileHookSocket(home, nodeDir ?? join(home, ".cove", "node"), mode, list, "win32");
    return list[0]?.state;
  };
  expect(await run("check", custom)).toBe("needs_repair");
  expect(await run("install", custom)).toBe("repaired");
  expect(readFileSync(pointer, "utf8")).toContain("C:\\\\Users\\\\me\\\\custom node");
  expect(readHookSocketPointer(home)).toBe(cliSocketPath(custom, "win32"));
  expect(await run("check", custom)).toBe("ok");
  expect(await run("check", moved)).toBe("needs_repair");
  expect(await run("install", moved)).toBe("repaired");
  expect(readHookSocketPointer(home)).toBe(cliSocketPath(moved, "win32"));
  expect(await run("install")).toBe("repaired");
  expect(readHookSocketPointer(home)).toBeUndefined();
  expect(await run("install", custom)).toBe("repaired");
  expect(await run("uninstall")).toBe("repaired");
  expect(readHookSocketPointer(home)).toBeUndefined();
  writeFileSync(pointer, "user data");
  expect(await run("install", moved)).toBe("error");
  expect(readFileSync(pointer, "utf8")).toBe("user data");
});

test("a Windows hook pointer only names absolute node directories", () => {
  const home = makeTempDir();
  mkdirSync(join(home, ".cove"), { recursive: true });
  writeFileSync(join(home, ".cove", "hook.json"), encodeHookSocketPointer("C:\\Users\\me\\node"));
  expect(readHookSocketPointer(home)).toBe(cliSocketPath("C:\\Users\\me\\node", "win32"));
});
