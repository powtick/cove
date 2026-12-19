// `fs/search` walks the session folder with the file system alone and skips `.git` and ignored paths.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isIgnored, parseIgnoreFile } from "../../src/node/fs/gitignore.js";
import { handleFsSearch } from "../../src/node/fs/search.js";

const dirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "cove-search-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function write(root: string, relative: string, text = "x"): void {
  const file = join(root, ...relative.split("/"));
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text, "utf8");
}

test("walks files and directories without git, skipping .git and .gitignore entries", async () => {
  const root = makeTempDir();
  write(root, ".gitignore", "*.log\nnode_modules/\n!keep.log\n");
  write(root, ".git/config");
  write(root, "README.md");
  write(root, "notes.log");
  write(root, "keep.log");
  write(root, "node_modules/pkg/readme.md");
  write(root, "node_modules/pkg/app.ts");
  write(root, "src/app.ts");
  write(root, "src/index.ts");
  write(root, "src/deep/app-helper.ts");

  const found = await handleFsSearch({ session: "s1", query: "app" }, { resolveSessionCwd: () => root });
  expect(found.ok).toBe(true);
  if (!found.ok) return;
  const result = found.result as { items: { path: string; kind: string }[] };
  expect(result.items).toEqual([
    { path: join(root, "src", "app.ts"), kind: "file" },
    { path: join(root, "src", "deep", "app-helper.ts"), kind: "file" },
  ]);
  const dirs = await handleFsSearch({ session: "s1", query: "src" }, { resolveSessionCwd: () => root });
  expect(dirs).toEqual({
    ok: true,
    result: {
      items: [
        { path: join(root, "src"), kind: "dir" },
        { path: join(root, "src", "deep"), kind: "dir" },
        { path: join(root, "src", "app.ts"), kind: "file" },
        { path: join(root, "src", "index.ts"), kind: "file" },
        { path: join(root, "src", "deep", "app-helper.ts"), kind: "file" },
      ],
    },
  });

  const logs = await handleFsSearch({ session: "s1", query: "log" }, { resolveSessionCwd: () => root });
  expect(logs.ok).toBe(true);
  if (logs.ok) {
    const paths = (logs.result as { items: { path: string }[] }).items.map((item) => item.path);
    expect(paths).toContain(join(root, "keep.log"));
    expect(paths).not.toContain(join(root, "notes.log"));
  }

  const nested = await handleFsSearch({ session: "s1", query: "src/app.ts", limit: 200 }, { resolveSessionCwd: () => root });
  expect(nested).toEqual({ ok: true, result: { items: [{ path: join(root, "src", "app.ts"), kind: "file" }] } });
});

test("a Windows query may use backslashes; on POSIX a backslash stays part of the name", async () => {
  const root = makeTempDir();
  write(root, "src/app.ts");
  const search = (query: string, platform: NodeJS.Platform) => handleFsSearch({ session: "s1", query }, { resolveSessionCwd: () => root, platform });
  const forward = await search("src/app.ts", "win32");
  expect(forward.ok && (forward.result as { items: unknown[] }).items.length).toBe(1);
  expect(await search("src\\app.ts", "win32")).toEqual(forward);
  expect(await search("src\\app.ts", "linux")).toEqual({ ok: true, result: { items: [] } });
});

test("skips denied directories before descending and unknown sessions return not_found", async () => {
  const root = makeTempDir();
  write(root, "private/secret.ts");
  write(root, "public/secret.ts");
  const seen: string[] = [];
  const found = await handleFsSearch(
    { session: "s1", query: "secret" },
    {
      resolveSessionCwd: () => root,
      isDenied: async (path) => {
        seen.push(path);
        return path.includes(join(root, "private"));
      },
    },
  );
  expect(found).toEqual({ ok: true, result: { items: [{ path: join(root, "public", "secret.ts"), kind: "file" }] } });
  expect(seen).toContain(join(root, "private"));
  expect(seen).not.toContain(join(root, "private", "secret.ts"));
  expect(await handleFsSearch({ session: "missing", query: "x" }, { resolveSessionCwd: () => undefined })).toMatchObject({
    ok: false,
    error: { name: "not_found" },
  });
});

test("gitignore ** rules follow git's segment rules", () => {
  const rules = parseIgnoreFile("dist/**\nbuild/**\nphotos/**/*.jpg\na/**/b\n", "");
  expect(isIgnored(rules, "dist/a.js", "a.js", false)).toBe(true);
  expect(isIgnored(rules, "dist/sub/b.js", "b.js", false)).toBe(true);
  expect(isIgnored(rules, "dist", "dist", true)).toBe(false);
  expect(isIgnored(rules, "build/out.js", "out.js", false)).toBe(true);
  expect(isIgnored(rules, "build", "build", true)).toBe(false);
  expect(isIgnored(rules, "photos/a.jpg", "a.jpg", false)).toBe(true);
  expect(isIgnored(rules, "photos/2020/a.jpg", "a.jpg", false)).toBe(true);
  expect(isIgnored(rules, "photos/2020/a.png", "a.png", false)).toBe(false);
  expect(isIgnored(rules, "a/b", "b", false)).toBe(true);
  expect(isIgnored(rules, "a/x/y/b", "b", false)).toBe(true);
  expect(isIgnored(rules, "a/x/y/c", "c", false)).toBe(false);
  expect(isIgnored(parseIgnoreFile("**", ""), "a/b", "b", false)).toBe(true);
  const glob = parseIgnoreFile("x/a**b", "");
  expect(isIgnored(glob, "x/axb", "axb", false)).toBe(true);
  expect(isIgnored(glob, "x/a/yb", "yb", false)).toBe(false);
});

test("walks skip dist/** and everything matched by **", async () => {
  const root = makeTempDir();
  write(root, ".gitignore", "dist/**\n");
  write(root, "dist/a.ts");
  write(root, "dist/sub/b.ts");
  write(root, "src/a.ts");
  const found = await handleFsSearch({ session: "s1", query: "a" }, { resolveSessionCwd: () => root });
  expect(found).toEqual({ ok: true, result: { items: [{ path: join(root, "src", "a.ts"), kind: "file" }] } });

  const ignored = makeTempDir();
  write(ignored, ".gitignore", "**\n");
  write(ignored, "a.ts");
  write(ignored, "src/b.ts");
  expect(await handleFsSearch({ session: "s1", query: "" }, { resolveSessionCwd: () => ignored })).toEqual({ ok: true, result: { items: [] } });
});

test("nested .gitignore anchors and negations apply within their directory", async () => {
  const root = makeTempDir();
  write(root, ".gitignore", "*.log\n!src/keep.log\n");
  write(root, "src/.gitignore", "/local.txt\n");
  write(root, "drop.log");
  write(root, "keep.log");
  write(root, "src/keep.log");
  write(root, "src/local.txt");
  write(root, "src/sub/local.txt");

  const logs = await handleFsSearch({ session: "s1", query: "log" }, { resolveSessionCwd: () => root });
  expect(logs).toEqual({ ok: true, result: { items: [{ path: join(root, "src", "keep.log"), kind: "file" }] } });
  const local = await handleFsSearch({ session: "s1", query: "local" }, { resolveSessionCwd: () => root });
  expect(local).toEqual({ ok: true, result: { items: [{ path: join(root, "src", "sub", "local.txt"), kind: "file" }] } });
});
