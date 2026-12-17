// Windows path containment and secret-directory catalog used by the node's file access policy.
import { expect, test } from "bun:test";

import { deniedRelativePathsFor, isDeniedCanonicalPath, isPathWithin } from "../../src/node/fs/policy-rules.js";

test("Windows containment compares drive and UNC paths case-insensitively with either separator", () => {
  expect(isPathWithin("C:\\Users\\Me\\.ssh\\id_rsa", "c:/users/me/.ssh")).toBe(true);
  expect(isPathWithin("C:\\Users\\Me\\.ssh", "C:\\Users\\Me\\.ssh")).toBe(true);
  expect(isPathWithin("C:\\Users\\Me\\.ssh2\\id_rsa", "C:\\Users\\Me\\.ssh")).toBe(false);
  expect(isPathWithin("C:\\Users\\Me\\.ssh", "/Users/me/.ssh")).toBe(false);
  expect(isPathWithin("\\\\server\\share\\secrets\\key", "\\\\SERVER\\Share")).toBe(true);
  expect(isPathWithin("\\\\server\\shareX\\key", "\\\\server\\share")).toBe(false);
  expect(isPathWithin("/home/me/.ssh/id_rsa", "/home/me/.ssh")).toBe(true);
});

test("the Windows secret catalog covers credentials, vaults and browser profiles under AppData", () => {
  const paths = deniedRelativePathsFor("windows");
  expect(paths).toEqual(
    expect.arrayContaining([
      ".ssh",
      ".aws",
      ".gnupg",
      ".cove/node",
      ".cove/hub",
      ".codex/auth.json",
      ".claude/.credentials.json",
      "AppData/Local/Microsoft/Credentials",
      "AppData/Roaming/Microsoft/Credentials",
      "AppData/Local/Microsoft/Vault",
      "AppData/Local/Google/Chrome/User Data",
    ]),
  );
  expect(isDeniedCanonicalPath("C:\\Users\\ME\\.SSH\\id_rsa", ["C:\\Users\\Me\\.ssh"])).toBe(true);
});
