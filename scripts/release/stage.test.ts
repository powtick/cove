import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("public Actions artifacts carry only authenticated files for this release, including executable modes", () => {
  const dir = mkdtempSync(join(tmpdir(), "release-transfer-"));
  const key = "ab".repeat(32);
  const env = { RUNNER_TEMP: dir, COVE_RELEASE_ARTIFACT_KEY: key, GITHUB_RUN_ID: "100", GITHUB_SHA: "abc", COVE_APP_VERSION: "1.2.3", PATH: "/usr/bin:/bin" };
  function stage(action: string, extra: NodeJS.ProcessEnv = {}) {
    const result = Bun.spawnSync([process.execPath, join(import.meta.dir, "stage.ts"), action, "ios"], { env: { ...env, ...extra } });
    const log = result.stdout.toString() + result.stderr.toString();
    expect(log).not.toContain(key);
    if (extra.COVE_RELEASE_ARTIFACT_KEY) expect(log).not.toContain(extra.COVE_RELEASE_ARTIFACT_KEY);
    if (result.exitCode) expect(log).toContain(`Cannot ${action} ios release files.`);
    if (extra.GITHUB_SHA === "") expect(log).toContain("Missing release context.");
    expect(existsSync(join(dir, "ios.tar.gz"))).toBe(false);
    return result.exitCode;
  }
  const source = join(dir, "ios");
  const file = join(source, "Cove");
  const sealed = join(dir, "ios.sealed");
  try {
    mkdirSync(source);
    writeFileSync(file, "internal archive", { mode: 0o755 });
    expect(stage("seal", { GITHUB_SHA: "" })).toBe(1);
    expect(stage("seal")).toBe(0);
    rmSync(source, { recursive: true });
    const bytes = readFileSync(sealed);
    expect(bytes.includes("internal archive")).toBe(false);
    for (const mismatch of [{ GITHUB_RUN_ID: "101" }, { GITHUB_SHA: "def" }, { COVE_APP_VERSION: "2.0.0" }, { COVE_RELEASE_ARTIFACT_KEY: "cd".repeat(32) }]) {
      expect(stage("open", mismatch)).toBe(1);
      expect(existsSync(source)).toBe(false);
    }
    writeFileSync(sealed, bytes.subarray(0, -1));
    expect(stage("open")).toBe(1);
    expect(existsSync(source)).toBe(false);
    writeFileSync(sealed, bytes);
    expect(stage("open")).toBe(0);
    expect(readFileSync(file, "utf8")).toBe("internal archive");
    expect(statSync(file).mode & 0o100).toBe(0o100);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
