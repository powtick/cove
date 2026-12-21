import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { handleFsBrowse, PathPolicy } from "../../src/node/index.js";
import { NodeBrowseResultSchema } from "../../src/ops/fs.js";
import { windowsDrives } from "../../src/platform/windows-drives.js";
import { FS_DRIVE_PROBE_TIMEOUT_MS, FS_MAX_IN_FLIGHT } from "../../src/shared/constants.js";
import { createBrowseOptions, FakeClock, FakeScheduler, flushMicrotasks } from "./helpers.js";

test("drive probes run in parallel, omit missing, failed and stalled drives, and preserve letter order", async () => {
  const scheduler = new FakeScheduler(new FakeClock());
  const first = Promise.withResolvers<string>();
  const stalled = Promise.withResolvers<string>();
  const seen: string[] = [];
  const result = windowsDrives(async (root) => {
    seen.push(root);
    if (root === "C:\\") return first.promise;
    if (root === "D:\\") throw new Error("no media");
    if (root === "X:\\") return stalled.promise;
    if (root === "Z:\\") return "\\\\server\\team";
    return undefined;
  }, scheduler);
  expect(seen).toHaveLength(26);
  first.resolve("C:\\");
  await flushMicrotasks();
  await scheduler.advanceBy(FS_DRIVE_PROBE_TIMEOUT_MS);
  expect(await result).toEqual([
    { path: "C:\\", realPath: "C:\\" },
    { path: "Z:\\", realPath: "\\\\server\\team" },
  ]);
  expect(await windowsDrives(async () => undefined, scheduler)).toEqual([]);
  expect(scheduler.pendingCount()).toBe(0);
});

test("only the first Windows home page probes drives and the directory policy also applies to drive aliases", async () => {
  const homeDir = await mkdtemp(join(tmpdir(), "cove-drive-"));
  try {
    const denied = join(homeDir, ".ssh");
    await mkdir(denied);
    for (const platform of ["windows", "macos", "linux"] as const) {
      const policy = new PathPolicy({ homeDir, nodeDir: join(homeDir, "node"), platform });
      const browse = policy.browseRules.bind(policy);
      const probes: string[] = [];
      const closed: string[] = [];
      let active = 0;
      let peak = 0;
      spyOn(policy, "browseRules").mockImplementation(async (...args) => {
        const rules = await browse(...args);
        const open = rules.openChild;
        // Map letters to local directories so the real policy verifies both allowed and denied paths.
        rules.openChild = async (path) => {
          probes.push(path);
          active++;
          peak = Math.max(peak, active);
          const drive = await open(path === "C:\\" ? homeDir : denied);
          active--;
          if (drive.ok) {
            const close = drive.handle.close.bind(drive.handle);
            spyOn(drive.handle, "close").mockImplementation(async () => {
              await close();
              closed.push(path);
              throw new Error("close failed after verification");
            });
          }
          return drive;
        };
        return rules;
      });
      const params = { device: "dev" };
      const options = createBrowseOptions(policy);
      const page = await handleFsBrowse(params, options);
      if (!page.ok) throw new Error(page.error.name);
      const result = NodeBrowseResultSchema.parse(page.result);
      if (platform === "windows") {
        expect(result.drives).toEqual([{ path: "C:\\", real_path: await realpath(homeDir) }]);
        expect(closed).toEqual(["C:\\"]);
        expect(probes).toHaveLength(26);
        expect(peak).toBe(FS_MAX_IN_FLIGHT);
      } else {
        expect(result).not.toHaveProperty("drives");
        expect(probes).toHaveLength(0);
      }
      probes.length = 0;
      for (const extra of [{ path: homeDir }, { after: "a" }]) {
        const other = await handleFsBrowse({ ...params, ...extra }, options);
        if (!other.ok) throw new Error(other.error.name);
        expect(other.result).not.toHaveProperty("drives");
      }
      expect(probes).toHaveLength(0);
      expect(options.scheduler.pendingCount()).toBe(0);
    }
  } finally {
    await rm(homeDir, { recursive: true, force: true });
  }
});
