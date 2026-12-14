import { expect, test } from "bun:test";
import { appBuild } from "./app-version.js";
import { loadConfig } from "./common.js";

const version = "1.2.3";
const actions = { GITHUB_ACTIONS: "true", COVE_APP_VERSION: version, GITHUB_RUN_NUMBER: "1", GITHUB_RUN_ATTEMPT: "1", COVE_BUILD_NUMBER: "11" };

test("the same release uses a distinct build for each dispatch and re-run, regardless of repository counters", () => {
  expect(appBuild(actions)).toEqual({ version, number: "1000.1.1" });
  expect(appBuild({ ...actions, GITHUB_RUN_ATTEMPT: "2" }).number).toBe("1000.1.2");
  expect(appBuild({ ...actions, GITHUB_RUN_NUMBER: "99", GITHUB_RUN_ATTEMPT: "99" }).number).toBe("1000.99.99");
  expect(appBuild({ ...actions, GITHUB_RUN_NUMBER: "100" }).number).toBe("1001.0.1");
  expect(appBuild({ ...actions, GITHUB_RUN_NUMBER: "899999" }).number).toBe("9999.99.1");
  for (const run of ["", "-2", "0", "1.5", "0x10", "1e2", "invalid", "900000"]) expect(() => appBuild({ ...actions, GITHUB_RUN_NUMBER: run })).toThrow("run number");
  for (const attempt of ["0", "-1", "100", "1.5", "invalid", ""]) expect(() => appBuild({ ...actions, GITHUB_RUN_ATTEMPT: attempt })).toThrow("attempt");
});

test("assignment selects the exact uploaded build and only local checks use project defaults", () => {
  const local = { version: "0.1.0", number: "11" };
  expect(appBuild({}, local)).toEqual(local);
  expect(appBuild({ COVE_APP_VERSION: version, COVE_BUILD_NUMBER: "3.1" })).toEqual({ version, number: "3.1" });
  expect(appBuild(actions, undefined, "1000.2.3")).toEqual({ version, number: "1000.2.3" });
  expect(() => appBuild({ COVE_APP_VERSION: version })).toThrow("COVE_BUILD_NUMBER");
  for (const bad of ["", "v1.2.3", "01.2.3", "1.2.3-beta", "1.2.3/other", "1.2"]) expect(() => appBuild({ ...actions, COVE_APP_VERSION: bad })).toThrow("COVE_APP_VERSION");
  for (const bad of ["0", "01", "10000", "1.100", "1.2.03", "1.1.1.1", "../artifacts", ""]) expect(() => appBuild(actions, undefined, bad)).toThrow("CFBundleVersion");
});

test("a runner takes the team, identifiers and key location from the environment alone", () => {
  const vars = { DEVELOPMENT_TEAM: "TEST000001", COVE_BUNDLE_ID_PREFIX: "org.example", COVE_ASC_KEY_ID: "TEST000002", COVE_ASC_KEY_PATH: "/private/key.p8" };
  expect(loadConfig({ ...actions, ...vars, COVE_RELEASE_CONFIG: "/missing/file", COVE_ASC_PRIVATE_KEY: "sensitive" })).toEqual(vars);
});
