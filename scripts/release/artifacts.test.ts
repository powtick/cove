import { afterEach, beforeEach, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishArchive, publishDesktop, verifyAppNotices, withBuildDirectory } from "./artifacts.js";
import { NOTICES, root } from "./common.js";

let output: string;
let prefix: string;
beforeEach(() => {
  output = mkdtempSync(join(tmpdir(), "release-outputs-"));
  prefix = join(output, "Cove.pending");
});
afterEach(() => rmSync(output, { recursive: true, force: true }));

for (const [platform, directory] of [
  ["ios", ""],
  ["macos", "Contents/Resources"],
] as const) {
  test(`the ${platform} app must include the complete notices in its resources`, () => {
    const app = join(output, "Cove.app");
    const resources = join(app, directory);
    mkdirSync(resources, { recursive: true });
    const file = join(resources, NOTICES);
    expect(() => verifyAppNotices(app, platform)).toThrow(NOTICES);
    for (const data of ["", "incomplete"]) {
      writeFileSync(file, data);
      expect(() => verifyAppNotices(app, platform)).toThrow(`Invalid ${NOTICES}`);
    }
    copyFileSync(join(root, NOTICES), file);
    expect(() => verifyAppNotices(app, platform)).not.toThrow();
  });
}

function archive(dir: string, name: string): string {
  const path = join(dir, name);
  mkdirSync(join(path, "Products/Applications/Cove.app"), { recursive: true });
  return path;
}

test("a successful archive replaces earlier completed archives and removes only its own workspace", async () => {
  archive(output, "Cove-0.1.0-1.xcarchive");
  archive(output, "Cove-0.1.0-2-check.xcarchive");
  archive(output, "Cove-1.2.3-1000.1.1.xcarchive");
  archive(output, "Other-0.1.0-1.xcarchive");
  mkdirSync(join(output, "Cove-0.1.0-3.xcarchive"));
  mkdirSync(join(output, "Cove.pending-other"));
  mkdirSync(join(output, "DerivedData"));
  await withBuildDirectory(prefix, (work) => {
    mkdirSync(join(work, "DerivedData"));
    mkdirSync(join(work, "upload-4"));
    writeFileSync(join(work, "ExportOptions.plist"), "options");
    publishArchive(work, archive(work, "Cove-0.1.0-4.xcarchive"));
  });
  expect(readdirSync(output).sort()).toEqual(["Cove-0.1.0-3.xcarchive", "Cove-0.1.0-4.xcarchive", "Cove.pending-other", "DerivedData", "Other-0.1.0-1.xcarchive"]);
});

test("a failure after upload retains the archive and intermediates, including across the next success", async () => {
  const previous = archive(output, "Cove-0.1.0-5.xcarchive");
  let failed = "";
  await expect(
    withBuildDirectory(prefix, async (work) => {
      failed = work;
      archive(work, "Cove-0.1.0-6.xcarchive");
      mkdirSync(join(work, "DerivedData"));
      mkdirSync(join(work, "upload-6"));
      throw new Error("group verification failed");
    }),
  ).rejects.toThrow("group verification failed");
  expect(existsSync(previous)).toBe(true);
  await withBuildDirectory(prefix, (work) => publishArchive(work, archive(work, "Cove-0.1.0-7.xcarchive")));
  expect(readdirSync(failed).sort()).toEqual(["Cove-0.1.0-6.xcarchive", "DerivedData", "upload-6"]);
  expect(existsSync(previous)).toBe(false);
});

test("simulator cleanup drops only the build's derived data", async () => {
  const previous = archive(output, "Cove-0.1.0-5.xcarchive");
  await withBuildDirectory(prefix, (work) => {
    mkdirSync(join(work, "DerivedData"));
  });
  expect(existsSync(previous)).toBe(true);
  expect(readdirSync(output)).toHaveLength(1);
});

test("desktop promotion restores all three Mac products if the release zip is missing", async () => {
  const dest = join(output, "Cove-test");
  const app = "mac-arm64/Cove.app";
  await withBuildDirectory(prefix, (work) => {
    mkdirSync(join(work, app), { recursive: true });
    writeFileSync(join(work, app, "version"), "first");
    writeFileSync(join(work, "Cove-test.dmg"), "signed");
    writeFileSync(join(work, "builder.json"), "settings");
    mkdirSync(join(work, "out"));
    writeFileSync(join(work, "Cove-test.zip"), "verified");
    expect(publishDesktop(work, dest, "Cove-test.zip")).toBe(join(dest, "Cove-test.dmg"));
  });
  expect(readdirSync(output)).toEqual(["Cove-test"]);
  expect(readdirSync(dest).sort()).toEqual(["Cove-test.dmg", "Cove-test.zip", "mac-arm64"]);
  let failed = "";
  await expect(
    withBuildDirectory(prefix, (work) => {
      failed = work;
      mkdirSync(join(work, app), { recursive: true });
      writeFileSync(join(work, "Cove-test.dmg"), "new");
      publishDesktop(work, dest, "Cove-test.zip");
    }),
  ).rejects.toThrow();
  expect(existsSync(join(failed, app))).toBe(true);
  expect(readFileSync(join(dest, "Cove-test.zip"), "utf8")).toBe("verified");
  expect(readFileSync(join(dest, app, "version"), "utf8")).toBe("first");
  expect(readFileSync(join(dest, "Cove-test.dmg"), "utf8")).toBe("signed");
});
