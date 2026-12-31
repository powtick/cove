import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalBackupTarget } from "../../../src/hub/backup/local-target.js";

let root: string;
let source: string;
let target: LocalBackupTarget;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cove-backup-target-"));
  source = join(root, "files");
  await mkdir(join(source, "ab"), { recursive: true });
  await writeFile(join(source, "ab", "one"), "first attachment");
  await writeFile(join(source, "two"), "second");
  target = new LocalBackupTarget(join(root, "backups"));
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("LocalBackupTarget", () => {
  test("a backup is a directory under the backup path, files private to the hub", async () => {
    const backup = target.locate("b1");
    expect(backup).toBe(join(root, "backups", "b1"));
    await target.create(backup);
    await target.writeFile(backup, "data/config.json", new TextEncoder().encode("{}"));
    expect(await readFile(join(backup, "data", "config.json"), "utf8")).toBe("{}");
    expect((await stat(backup)).mode & 0o777).toBe(0o700);
    expect((await stat(join(backup, "data", "config.json"))).mode & 0o777).toBe(0o600);
  });

  test("the next backup hard-links what the previous one has and copies what is new", async () => {
    const first = target.locate("b1");
    expect(await target.copyTree(first, source, "data/files", undefined)).toEqual(["ab/one", "two"]);
    await writeFile(join(source, "three"), "new since");
    const second = target.locate("b2");
    await target.create(second);
    expect(await target.copyTree(second, source, "data/files", { previous: first })).toEqual(["ab/one", "three", "two"]);
    const inode = async (dir: string, rel: string) => (await stat(join(dir, "data", "files", rel))).ino;
    expect(await inode(second, "ab/one")).toBe(await inode(first, "ab/one"));
    expect(await readFile(join(second, "data", "files", "three"), "utf8")).toBe("new since");
    expect(await target.size(second)).toBe("first attachment".length + "second".length + "new since".length);
  });

  test("files that change under the same name are copied anew, without what is still being written", async () => {
    const data = join(root, "data");
    await mkdir(join(data, "memory"), { recursive: true });
    await writeFile(join(data, "memory", "page.md"), "before");
    await writeFile(join(data, "memory", ".draft"), "half");
    const copy = async (name: string) => {
      const backup = target.locate(name);
      await target.create(backup);
      expect(await target.copyTree(backup, data, "data/plugins/data", "changing")).toEqual(["memory/page.md"]);
      return join(backup, "data", "plugins", "data", "memory", "page.md");
    };
    const first = await copy("changing-1");
    await writeFile(join(data, "memory", "page.md"), "after");
    const second = await copy("changing-2");
    expect([await readFile(first, "utf8"), await readFile(second, "utf8")]).toEqual(["before", "after"]);
  });

  test("a missing tree copies nothing; removing twice is fine", async () => {
    const backup = target.locate("b3");
    await target.create(backup);
    expect(await target.copyTree(backup, join(root, "no-such-dir"), "data/files", undefined)).toEqual([]);
    await target.remove(backup);
    await target.remove(backup);
    expect(await target.size(backup)).toBe(0);
  });

  test("copies completed attachments but does not traverse or list transient dot directories", async () => {
    const files = join(root, "files-with-staging");
    for (const rel of [".uploads", ".retiring", ".calls/.uploads", "ab/.staging"]) {
      await mkdir(join(files, rel), { recursive: true });
      await writeFile(join(files, rel, "transient"), "may disappear during backup");
    }
    await writeFile(join(files, "ab", "kept"), "complete");
    const backup = target.locate("b-staging");
    await target.create(backup);
    expect(await target.copyTree(backup, files, "data/files", undefined)).toEqual(["ab/kept"]);
    expect(await readFile(join(backup, "data", "files", "ab", "kept"), "utf8")).toBe("complete");
    for (const rel of [".uploads", ".retiring", ".calls/.uploads", "ab/.staging"]) {
      await expect(stat(join(backup, "data", "files", rel))).rejects.toMatchObject({ code: "ENOENT" });
    }
  });
});
