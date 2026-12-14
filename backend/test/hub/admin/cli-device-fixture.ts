// Preloaded only in the smoke test's CLI subprocess. Setup and join must see the
// same local hardware even when the test host has no machine ID.
import { mock } from "bun:test";
import { fileURLToPath } from "node:url";

import * as system from "../../../src/platform/system.js";

const readNodeFacts: typeof system.readNodeFacts = async ({ nodeVersion, install }) => ({
  node_version: nodeVersion,
  install,
  hostname: "smoke node",
  platform: "linux",
  arch: "arm64",
  os_version: "fixture",
  hardware_id: "cove-smoke-hardware",
});

mock.module(fileURLToPath(new URL("../../../src/platform/system.ts", import.meta.url)), () => ({ ...system, readNodeFacts }));
