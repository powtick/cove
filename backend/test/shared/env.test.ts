import { expect, test } from "bun:test";
import { readHookEnvironment } from "../../src/shared/env.js";

test("hook socket resolution follows the node directory then the selected home", () => {
  const markers = { ABP_SESSION_ID: "fixture", HOME: "/fixture/home" };
  expect(readHookEnvironment(markers)?.socketPath).toBe("/fixture/home/.cove/node/cli.sock");
  expect(readHookEnvironment({ ...markers, COVE_HOME: "/fixture/cove" })?.socketPath).toBe("/fixture/cove/.cove/node/cli.sock");
  expect(readHookEnvironment({ ...markers, COVE_NODE_DIR: "/fixture/node" })?.socketPath).toBe("/fixture/node/cli.sock");
});
