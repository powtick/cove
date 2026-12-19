// Local endpoint discovery on Windows: named pipes derived from the node directory and the hook pointer file.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { envValue, readHookEnvironment } from "../../src/shared/env.js";
import { scrubEnv } from "../../src/shared/launch-env.js";
import {
  cliSocketPath,
  encodeHookSocketPointer,
  hookSocketPointerPath,
  hookSocketTargetFile,
  isNamedPipePath,
  nodePipePath,
  readHookSocketPointer,
  readHookSocketTarget,
} from "../../src/shared/node-socket.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-win-endpoint-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("a node directory maps to one stable named pipe on Windows and keeps cli.sock elsewhere", () => {
  const pipe = cliSocketPath("C:\\Users\\Me\\AppData\\Local\\cove\\node", "win32");
  expect(isNamedPipePath(pipe)).toBe(true);
  expect(pipe.length).toBeLessThan(256);
  expect(pipe).toBe(nodePipePath("c:/users/me/AppData/Local/cove/node/"));
  expect(pipe).toBe(cliSocketPath("C:\\USERS\\ME\\APPDATA\\LOCAL\\COVE\\NODE", "win32"));
  expect(pipe).not.toBe(cliSocketPath("C:\\Users\\Me\\AppData\\Local\\cove\\other", "win32"));
  expect(cliSocketPath("/Users/me/.cove/node", "darwin")).toBe("/Users/me/.cove/node/cli.sock");
  expect(cliSocketPath("C:\\Users\\me\\.cove\\node", "win32")).not.toBe(cliSocketPath("C:\\Users\\me\\.cove\\node", "linux"));
});

test("the hook pointer file records the node directory and resolves to its pipe", () => {
  const home = makeTempDir();
  expect(hookSocketPointerPath("C:\\Users\\me", "win32")).toBe("C:\\Users\\me\\.cove\\hook.json");
  expect(hookSocketTargetFile(home, "win32")).toBe(hookSocketPointerPath(home));
  expect(hookSocketTargetFile("/Users/me", "linux")).toBe("/Users/me/.cove/hook.sock");
  expect(readHookSocketPointer(home)).toBeUndefined();
  const nodeDir = "C:\\Users\\me\\custom node";
  mkdirSync(join(home, ".cove"), { recursive: true });
  writeFileSync(join(home, ".cove", "hook.json"), encodeHookSocketPointer(nodeDir));
  expect(readHookSocketPointer(home)).toBe(cliSocketPath(nodeDir, "win32"));
  expect(readHookSocketTarget(home, "win32")).toBe(cliSocketPath(nodeDir, "win32"));
  expect(readHookSocketTarget(home, "linux")).toBeUndefined();
});

test("a malformed hook pointer is rejected rather than falling through to the default node", () => {
  const home = makeTempDir();
  mkdirSync(join(home, ".cove"), { recursive: true });
  for (const content of ["not json", "{}", JSON.stringify({ format: 2, node_dir: "C:\\node" }), JSON.stringify({ format: 1, node_dir: "relative\\node" })]) {
    writeFileSync(join(home, ".cove", "hook.json"), content);
    expect(() => readHookSocketPointer(home)).toThrow(/Unrecognized hook socket pointer/);
  }
});

test("hook environment uses the pipe when the platform is Windows", () => {
  const home = makeTempDir();
  expect(readHookEnvironment({ ABP_SESSION_ID: "s1", COVE_NODE_DIR: "C:\\node dir" }, "win32")).toEqual({
    session: "s1",
    socketPath: cliSocketPath("C:\\node dir", "win32"),
  });
  expect(readHookEnvironment({ HC_TERMINAL_ID: "t1", HOME: "C:\\Users\\me" }, "win32")?.socketPath).toBe(cliSocketPath("C:\\Users\\me\\.cove\\node", "win32"));
  mkdirSync(join(home, ".cove"), { recursive: true });
  writeFileSync(join(home, ".cove", "hook.json"), encodeHookSocketPointer("C:\\custom\\node"));
  expect(readHookEnvironment({ HC_TERMINAL_ID: "t1", HOME: home }, "win32")?.socketPath).toBe(cliSocketPath("C:\\custom\\node", "win32"));
  expect(readHookEnvironment({ HC_TERMINAL_ID: "t1", HOME: "/home/me" }, "linux")?.socketPath).toBe("/home/me/.cove/node/cli.sock");
});

test("Windows environment names are case-insensitive while POSIX keeps exact names", () => {
  const env = { Path: "C:\\Windows", abp_session_id: "s1", herdr_pane: "1", TERM: "vt100" };
  expect(envValue(env, "PATH", "win32")).toBe("C:\\Windows");
  expect(envValue(env, "ABP_SESSION_ID", "win32")).toBe("s1");
  expect(envValue(env, "PATH", "linux")).toBeUndefined();
  expect(scrubEnv(env, ["HERDR_*"], "win32")).toEqual({ Path: "C:\\Windows", abp_session_id: "s1", TERM: "vt100" });
  expect(scrubEnv(env, ["HERDR_*"], "linux")).toEqual(env);
});
