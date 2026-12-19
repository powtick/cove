import { expect, test } from "bun:test";
import { readHookEnvironment } from "../../src/shared/env.js";
import { cliSocketPath } from "../../src/shared/node-socket.js";

test("hook socket resolution follows the node directory then the selected home", () => {
  const markers = { ABP_SESSION_ID: "fixture", HOME: "/fixture/home" };
  expect(readHookEnvironment(markers, "linux")?.socketPath).toBe("/fixture/home/.cove/node/cli.sock");
  expect(readHookEnvironment({ ...markers, COVE_HOME: "/fixture/cove" }, "linux")?.socketPath).toBe("/fixture/cove/.cove/node/cli.sock");
  expect(readHookEnvironment({ ...markers, COVE_NODE_DIR: "/fixture/node" }, "linux")?.socketPath).toBe("/fixture/node/cli.sock");
});

test("Windows prefers USERPROFILE over HOME and reads terminal ids case-insensitively", () => {
  expect(readHookEnvironment({ ABP_SESSION_ID: "fixture", HOME: "/home/me", USERPROFILE: "C:\\Users\\me" }, "win32")?.socketPath).toBe(cliSocketPath("C:\\Users\\me\\.cove\\node", "win32"));
  const env = { hc_terminal_id: "t9", HOME: "/home/me", USERPROFILE: "C:\\Users\\me" };
  expect(readHookEnvironment(env, "win32")?.terminal).toBe("t9");
});
