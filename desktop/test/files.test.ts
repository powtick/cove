import { describe, expect, test } from "bun:test";
import { SHARED_CONSTANTS } from "@cove/backend/ops";
import type { Snapshot } from "../../design/fixtures/attention.js";
import {
  changedFiles,
  copyPath,
  type Disk,
  diffHunks,
  diskOf,
  type FilesData,
  FS_EDIT_MAX_BYTES,
  FS_SEARCH_LIMIT,
  gitStatus,
  hunkHeader,
  lineMarks,
  list,
  read,
  search,
  sessionRoot,
  trash,
  write,
} from "../../design/fixtures/files.js";
import filesJson from "../../design/fixtures/files.json";
import sampleJson from "../../design/fixtures/sample.json";

const data: FilesData = filesJson;
const snap = sampleJson as Snapshot;
const session = (id: string) => {
  const s = snap.sessions.find((x) => x.id === id);
  if (!s) throw new Error(id);
  return s;
};
const mini = () => diskOf(data, snap, "mini");
const fix = "/Users/mira/code/harbor.worktrees/fix-retry-backoff";

function names(disk: Disk, dir: string) {
  const r = list(disk, dir);
  if ("error" in r) throw new Error(r.error);
  return r.entries.map((e) => `${e.kind === "dir" ? "/" : ""}${e.name}${e.git ? ` ${e.git}` : ""}${e.changed ? " •" : ""}${e.denied ? " 🔒" : ""}${e.ignored ? " ~" : ""}`);
}

function text(disk: Disk, path: string) {
  const r = read(disk, path);
  if ("error" in r || !r.text) throw new Error(path);
  return r;
}

describe("the sample disk", () => {
  test("a session starts at its checkout", () => {
    const disk = mini();
    expect(sessionRoot(disk, snap, session("s01"))).toBe(fix);
    expect(sessionRoot(disk, snap, session("s04"))).toBe("/Users/mira/code/harbor.worktrees/feat-export-csv");
    expect(sessionRoot(diskOf(data, snap, "build-01"), snap, session("s12"))).toBe("/home/mira/code/fieldnotes");
  });

  test("new checkouts keep edits and deletions in the existing ones", () => {
    const first = mini();
    const path = `${fix}/src/retry.ts`;
    const saved = write(first, path, ["local"], text(first, path).version);
    if ("error" in saved) throw new Error(saved.error);
    const removed = trash(saved.disk, `${fix}/README.md`);
    if ("error" in removed) throw new Error(removed.error);
    const worktree = snap.worktrees.find((x) => x.machine === "mini" && x.repo === "harbor");
    if (!worktree) throw new Error("missing worktree");
    const next = diskOf(data, { ...snap, worktrees: [...snap.worktrees, { ...worktree, path: "~/code/feature" }] }, "mini", removed.disk);
    expect(text(next, path).text).toEqual(["local"]);
    expect(gitStatus(next, fix)[`${fix}/README.md`]).toBe("D");
    expect(next.files["/Users/mira/code/feature/README.md"]).toBeDefined();
    expect(removed.disk.files["/Users/mira/code/feature/README.md"]).toBeUndefined();
  });

  test("folders first, git marks on files, a dot on folders with changes, D stays in place", () => {
    const disk = mini();
    expect(names(disk, fix)).toEqual(["/.github", "/dist ~", "/docs •", "/src •", "/test •", ".gitignore", "bun.lock", "package.json", "README.md", "tsconfig.json"]);
    expect(names(disk, `${fix}/src`)).toEqual(["/db", "/export", "/queue", "index.ts", "retry-legacy.ts D", "retry.ts M"]);
    expect(names(disk, `${fix}/test`)).toEqual(["/fixtures •", "export.test.ts", "retry.test.ts M"]);
    expect(names(disk, `${fix}/docs`)).toEqual(["architecture.pdf", "backoff.png", "jitter.md U", "retries.md"]);
    expect(gitStatus(disk, fix)[`${fix}/test/fixtures/jitter.json`]).toBe("A");
  });

  test("the main checkout has no changes; the home is not a repository", () => {
    const disk = mini();
    expect(changedFiles(disk, "/Users/mira/code/harbor")).toEqual([]);
    expect(gitStatus(disk, "/Users/mira")).toEqual({});
    expect(changedFiles(disk, fix).map((f) => f.slice(fix.length + 1))).toEqual(["docs/jitter.md", "src/retry-legacy.ts", "src/retry.ts", "test/fixtures/jitter.json", "test/retry.test.ts"]);
  });

  test("secrets list but never open", () => {
    const disk = mini();
    expect(names(disk, "/Users/mira")).toContain("/.ssh 🔒");
    expect(names(disk, "/Users/mira/Library")).toEqual(["/Application Support", "/Keychains 🔒", "/Safari 🔒"]);
    expect(list(disk, "/Users/mira/.ssh")).toEqual({ error: "path_denied" });
  });

  test("what can be changed: text in the home up to 32 MiB", () => {
    const disk = mini();
    expect(text(disk, `${fix}/src/retry.ts`).editable).toBe(true);
    expect(text(disk, `${fix}/bun.lock`).editable).toBe(true);
    expect(text(disk, "/etc/hosts").editable).toBe(false);
    const png = read(disk, `${fix}/docs/backoff.png`);
    expect("binary" in png && png.binary?.mime).toBe("image/png");
    expect(FS_EDIT_MAX_BYTES).toBe(SHARED_CONSTANTS.fs_edit_max_bytes);
  });
});

describe("writing", () => {
  test("against the version read; a stale one is file_changed with the new version", () => {
    const disk = mini();
    const path = `${fix}/src/retry.ts`;
    const first = text(disk, path);
    const saved = write(disk, path, [...(first.text ?? []), "// one"], first.version);
    if (!("disk" in saved)) throw new Error("not saved");
    const stale = write(saved.disk, path, ["// two"], first.version);
    expect(stale).toEqual({ error: "file_changed", version: saved.version });
    const forced = write(saved.disk, path, ["// two"], saved.version);
    expect("disk" in forced && text(forced.disk, path).text).toEqual(["// two"]);
  });

  test("outside the home is read-only; a new file needs a free name", () => {
    const disk = mini();
    expect(write(disk, "/etc/hosts", [""], text(disk, "/etc/hosts").version)).toEqual({ error: "read_only_path" });
    expect(write(disk, `${fix}/src/retry.ts`, [""], null)).toEqual({ error: "file_exists" });
  });

  test("a copy is “name copy.ext”, then numbered; it shows as untracked", () => {
    const disk = mini();
    const at = copyPath(disk, `${fix}/src/retry.ts`, "副本");
    expect(at).toBe(`${fix}/src/retry 副本.ts`);
    const saved = write(disk, at, ["x"], null);
    if (!("disk" in saved)) throw new Error("not saved");
    expect(copyPath(saved.disk, `${fix}/src/retry.ts`, "副本")).toBe(`${fix}/src/retry 副本 2.ts`);
    expect(gitStatus(saved.disk, fix)[at]).toBe("U");
  });

  test("trash: a tracked file then lists as D; outside the home it is refused", () => {
    const disk = mini();
    const gone = trash(disk, `${fix}/src/index.ts`);
    if (!("disk" in gone)) throw new Error("not trashed");
    expect(names(gone.disk, `${fix}/src`)).toContain("index.ts D");
    expect(trash(disk, "/etc/hosts")).toEqual({ error: "read_only_path" });
  });
});

describe("diff and marks", () => {
  test("unified diff context and no-newline annotations never get a mark", () => {
    expect(lineMarks([{ old_start: 3, old_lines: 5, new_start: 3, new_lines: 5, lines: [" same", "-before", "+after", " same", "-gone", " same", "+new", "\\ No newline at end of file"] }])).toEqual([
      { line: 4, kind: "mod", hunk: 0 },
      { line: 5, kind: "del", hunk: 0 },
      { line: 7, kind: "add", hunk: 0 },
    ]);
  });

  test("hunks against HEAD, git's numbering, and the marks beside the lines", () => {
    const disk = mini();
    const file = text(disk, `${fix}/src/retry.ts`);
    const hunks = diffHunks(file.head ?? [], file.text ?? []);
    expect(hunks.map(hunkHeader)).toEqual(["@@ -11,2 +11,7 @@", "@@ -17,1 +21,0 @@", "@@ -25,0 +30,3 @@"]);
    const marks = lineMarks(hunks);
    expect(marks.filter((m) => m.kind === "mod").map((m) => m.line)).toEqual([11, 12, 13, 14, 15, 16, 17]);
    expect(marks.find((m) => m.kind === "del")).toEqual({ line: 21, kind: "del", hunk: 1 });
    expect(marks.filter((m) => m.kind === "add").map((m) => m.line)).toEqual([30, 31, 32]);
  });

  test("an added file is all new; an untracked one has no marks", () => {
    const disk = mini();
    expect(text(disk, `${fix}/test/fixtures/jitter.json`).head).toEqual([]);
    expect(text(disk, `${fix}/docs/jitter.md`).head).toBeNull();
  });
});

describe("navigating and @", () => {
  test("the tree stays in the session's own clone even when the branch names match", () => {
    const original = session("s01");
    const clone = { machine: original.machine, repo: original.repo, branch: original.branch, project: "second", path: "~/second" };
    const both = { ...snap, worktrees: [...snap.worktrees, clone] };
    expect(sessionRoot(mini(), both, { ...original, project: clone.project })).toBe("/Users/mira/second");
    expect(sessionRoot(mini(), both, original)).toBe(fix);
    expect(sessionRoot(mini(), both, { ...original, project: "missing" })).toBeUndefined();
  });

  test("search ranks names before paths and skips ignored files", () => {
    const disk = mini();
    const rel = (q: string) => search(disk, fix, q).map((h) => h.path.slice(fix.length + 1));
    expect(rel("retry")).toEqual(["src/retry.ts", "test/retry.test.ts"]);
    expect(rel("re").slice(0, 4)).toEqual(["README.md", "src/retry.ts", "docs/retries.md", "test/retry.test.ts"]);
    expect(rel("dist")).toEqual([]);
    expect(rel("queue")).toEqual(["src/queue", "src/queue/job.ts", "src/queue/worker.ts"]);
    expect(FS_SEARCH_LIMIT).toBe(SHARED_CONSTANTS.fs_search_default_limit);
    expect(rel("")).toHaveLength(FS_SEARCH_LIMIT);
    expect(search(disk, fix, "", 3).map((h) => h.path.slice(fix.length + 1))).toEqual(["src", "docs", "test"]);
  });

  test("Windows sample disks keep native backslashes, fold case on reads and protect Windows secret folders", () => {
    const winSnap: Snapshot = {
      ...snap,
      machines: [...snap.machines, { id: "win", platform: "windows", domain: "studio", name: "Windows PC" }],
      worktrees: [...snap.worktrees, { id: "wt-win", machine: "win", repo: "harbor", branch: "main", path: "~\\code\\harbor", main: true }],
    };
    const winData: FilesData = {
      ...data,
      home: { ...data.home, win: "C:\\Users\\mira" },
      around_windows: {
        "~\\AppData\\Roaming\\Microsoft": { dirs: ["Credentials"], files: {} },
        "C:\\Windows\\System32\\drivers\\etc": { dirs: [], files: { hosts: ["127.0.0.1 localhost"] } },
      },
    };
    const disk = diskOf(winData, winSnap, "win");
    const root = "C:\\Users\\mira\\code\\harbor";
    expect(disk.platform).toBe("windows");
    expect(names(disk, root)).toContain("/src");
    expect(text(disk, "c:\\users\\mira\\code\\harbor\\src\\RETRY.TS").editable).toBe(true);
    expect(list(disk, "C:\\Users\\mira\\AppData\\Roaming\\Microsoft\\Credentials")).toEqual({ error: "path_denied" });
    expect(text(disk, "C:\\Windows\\System32\\drivers\\etc\\hosts").editable).toBe(false);
    expect(write(disk, "C:\\Windows\\System32\\drivers\\etc\\hosts", ["x"], text(disk, "C:\\Windows\\System32\\drivers\\etc\\hosts").version)).toEqual({ error: "read_only_path" });
    expect(copyPath(disk, `${root}\\src\\retry.ts`, "copy")).toBe(`${root}\\src\\retry copy.ts`);
    expect(search(disk, root, "src\\retry").map((h) => h.path)).toEqual([`${root}\\src\\retry.ts`, `${root}\\src\\retry-legacy.ts`]);
    expect(search(disk, root, "src/retry").map((h) => h.path)).toEqual([`${root}\\src\\retry.ts`, `${root}\\src\\retry-legacy.ts`]);
  });
});
