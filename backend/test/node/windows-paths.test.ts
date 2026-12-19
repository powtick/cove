// Windows path containment and secret-directory catalog used by the node's file access policy.
import { expect, test } from "bun:test";

import { parseGitStatusPorcelainZ } from "../../src/node/fs/git-diff-parse.js";
import { deniedRelativePathsFor, isDeniedCanonicalPath, isPathWithin, normalizeFsPath } from "../../src/node/fs/policy-rules.js";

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

test("git porcelain status paths join onto a Windows repository with native separators", () => {
  const parsed = parseGitStatusPorcelainZ("## main\0 M src/app.ts\0?? new.txt\0R  moved.ts\0old.ts\0", "C:\\Repo", "win32");
  expect(parsed.branch).toBe("main");
  expect(parsed.items).toEqual([
    { path: "C:\\Repo\\moved.ts", status: "A" },
    { path: "C:\\Repo\\new.txt", status: "U" },
    { path: "C:\\Repo\\old.ts", status: "D" },
    { path: "C:\\Repo\\src\\app.ts", status: "M" },
  ]);
  expect(parseGitStatusPorcelainZ(" M a.ts\0", "/repo").items).toEqual([{ path: "/repo/a.ts", status: "M" }]);
});

test("Windows path normalization trims trailing backslashes but keeps roots", () => {
  expect(normalizeFsPath("C:\\Users\\Me\\dir\\", "windows")).toBe("C:\\Users\\Me\\dir");
  expect(normalizeFsPath("C:\\Users\\Me\\dir/", "windows")).toBe("C:\\Users\\Me\\dir");
  expect(normalizeFsPath("C:\\", "windows")).toBe("C:\\");
  expect(normalizeFsPath("\\\\server\\share\\", "windows")).toBe("\\\\server\\share\\");
  expect(normalizeFsPath("/home/me/", "linux")).toBe("/home/me");
});
