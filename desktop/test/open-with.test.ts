import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { freeName, OpenWith, type System, safeName } from "../src/main/open-with";

/** Launch Services as the checks want it: every question and hand-off recorded. */
function fakeSystem(answer: (path: string) => unknown) {
  const asked: string[] = [];
  const steps: string[] = [];
  const system: System = {
    async ask(path) {
      expect(existsSync(path)).toBe(true);
      asked.push(basename(path));
      return JSON.stringify(answer(path));
    },
    async quarantine(path) {
      steps.push(`quarantine ${basename(path)}`);
    },
    async open(path, app) {
      steps.push(`open ${basename(path)} ${app ?? "default"} ${await readFile(path, "utf8")}`);
    },
  };
  return { system, asked, steps };
}

const APPS = {
  kind: "PDF document",
  icon: "AAAA",
  default: "/Applications/Reader.app",
  apps: [
    { path: "/Applications/Reader.app", name: "Reader", icon: "BBBB" },
    { path: "/System/Applications/Viewer.app", name: "Viewer", icon: "" },
  ],
};

let folder = "";
let downloads = "";
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "cove-open-test-"));
  downloads = await mkdtemp(join(tmpdir(), "cove-downloads-test-"));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(downloads, { recursive: true, force: true });
});

describe("open with", () => {
  test("asks Launch Services once per extension, about an empty file of that kind, and leaves nothing behind", async () => {
    const { system, asked } = fakeSystem(() => APPS);
    const open = new OpenWith(system, () => downloads, folder);
    const apps = await open.apps("季度 报告.PDF");
    expect(apps).toEqual({
      kind: "PDF document",
      icon: "data:image/png;base64,AAAA",
      default: { path: "/Applications/Reader.app", name: "Reader", icon: "data:image/png;base64,BBBB" },
      others: [{ path: "/System/Applications/Viewer.app", name: "Viewer", icon: null }],
    });
    await open.apps("other.pdf");
    expect(asked).toEqual(["probe.pdf"]);
    open.forget();
    await open.apps("x.pdf");
    await open.apps("Makefile");
    expect(asked).toEqual(["probe.pdf", "probe.pdf", "probe"]);
    expect(await readdir(folder)).toEqual([]);
  });

  test("an answer it can't read lists no apps", async () => {
    const open = new OpenWith(fakeSystem(() => ({ apps: "nope" })).system, () => downloads, folder);
    expect(await open.apps("a.pdf")).toBeNull();
  });

  test("saves the copy in Downloads under a free name, quarantined, and hands it to the default app or a listed one", async () => {
    const { system, steps } = fakeSystem(() => APPS);
    const open = new OpenWith(system, () => downloads, folder);
    await writeFile(join(downloads, "报告.pdf"), "mine");
    const write = async (path: string) => writeFile(path, "pdf", { flag: "wx" });
    expect(await open.open("../报告.pdf", null, write)).toBe(join(downloads, "_报告.pdf"));
    expect(await open.open("报告.pdf", "/System/Applications/Viewer.app", write)).toBe(join(downloads, "报告 2.pdf"));
    expect(await open.open("报告.pdf", null, write)).toBe(join(downloads, "报告 3.pdf"));
    expect(steps).toEqual([
      "quarantine _报告.pdf",
      "open _报告.pdf default pdf",
      "quarantine 报告 2.pdf",
      "open 报告 2.pdf /System/Applications/Viewer.app pdf",
      "quarantine 报告 3.pdf",
      "open 报告 3.pdf default pdf",
    ]);
    expect(await readFile(join(downloads, "报告.pdf"), "utf8")).toBe("mine");
    expect(await readdir(folder)).toEqual([]);
  });

  test("never hands over a program, an installer, a script or a file without an extension, or to an app not listed", async () => {
    const { system, steps } = fakeSystem(() => APPS);
    const open = new OpenWith(system, () => downloads, folder);
    let written = 0;
    const write = async (path: string) => {
      written += 1;
      await writeFile(path, "x");
    };
    for (const name of ["Tool.app", "setup.pkg", "disk.dmg", "run.command", "build.sh", "main.py", "link.webloc", "README", "x.sh.", "evil.app/"])
      expect(await open.open(name, null, write)).toBe(false);
    expect(await open.open("a.pdf", "/Applications/Terminal.app", write)).toBe(false);
    expect(written).toBe(0);
    expect(steps).toEqual([]);
    expect(await readdir(downloads)).toEqual([]);
  });

  test("a copy that couldn't be written isn't opened; one the app couldn't open stays saved", async () => {
    const { system, steps } = fakeSystem(() => APPS);
    const open = new OpenWith(
      {
        ...system,
        open: async () => {
          throw new Error("no app");
        },
      },
      () => downloads,
      folder,
    );
    await expect(
      open.open("a.pdf", null, async () => {
        throw new Error("unreachable");
      }),
    ).rejects.toThrow("unreachable");
    expect(steps).toEqual([]);
    await expect(open.open("a.pdf", null, async (path) => writeFile(path, "pdf"))).rejects.toThrow("no app");
    expect(await readdir(downloads)).toEqual(["a.pdf"]);
  });

  test("a copy no longer wanted once it arrived stays saved and opens nothing", async () => {
    const { system, steps } = fakeSystem(() => APPS);
    const open = new OpenWith(system, () => downloads, folder);
    expect(
      await open.open(
        "a.pdf",
        null,
        async (path) => writeFile(path, "pdf"),
        () => false,
      ),
    ).toBe(false);
    expect(steps).toEqual(["quarantine a.pdf"]);
    expect(await readdir(downloads)).toEqual(["a.pdf"]);
  });

  test("free names count up before the extension", async () => {
    const taken = new Set(["a.tar.gz", "a.tar 2.gz", "notes", "notes 2"]);
    const free = (name: string) => freeName(name, async (n) => taken.has(n));
    expect(await free("a.tar.gz")).toBe("a.tar 3.gz");
    expect(await free("notes")).toBe("notes 3");
    expect(await free("new.md")).toBe("new.md");
  });

  test("safe names stay one component and keep their extension", () => {
    expect(safeName("../../etc/passwd")).toBe("_.._etc_passwd");
    expect(safeName(".hidden.txt")).toBe("hidden.txt");
    expect(safeName("a\u0000b\nc.md")).toBe("abc.md");
    expect(safeName("C:\\x\\y.csv")).toBe("C__x_y.csv");
    expect(safeName("...")).toBe("file");
    const long = safeName(`${"长".repeat(200)}.xlsx`);
    expect([long.length, extname(long)]).toEqual([120, ".xlsx"]);
    const emoji = Array.from(safeName(`${"😀".repeat(200)}.md`));
    expect([emoji.length, emoji.at(-1), emoji.slice(0, -3).every((ch) => ch === "😀")]).toEqual([120, "d", true]);
    expect(dirname(join("/tmp", safeName("a/b/c.txt")))).toBe("/tmp");
  });
});
