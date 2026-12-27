// What the hub accepts as a plugin or a library, and how it finds a repository's files.
import { describe, expect, test } from "bun:test";
import { gzipSync } from "node:zlib";

import { openPackage } from "../../../src/hub/modules/plugins/libraries.js";
import { archiveUrls, downloadCommit, headCommit, latestCommit, type RepositoryHttp, repositoryUrl } from "../../../src/hub/modules/plugins/repository.js";
import { PLUGIN_ICON_MAX_BYTES, PLUGIN_SKILL_MAX_BYTES } from "../../../src/shared/constants.js";
import { tarParts } from "../../../src/shared/plugin-package.js";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1]);
const manifest = { schema: 1, id: "one", name: "One", description: "Does one thing", version: "1.0.0", server: ["bun", "a.ts"] };

export function packed(files: Readonly<Record<string, object | string | Uint8Array>>): Uint8Array {
  const bytes = (value: object | string | Uint8Array) => (value instanceof Uint8Array ? value : new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)));
  return gzipSync(Buffer.concat(tarParts(Object.entries(files).map(([path, value]) => ({ path, bytes: bytes(value) })))));
}

async function content(files: Parameters<typeof packed>[0], version = "0.2.0") {
  const opened = await openPackage(packed(files), version);
  return opened.ok ? opened.value.content : opened;
}

describe("a package", () => {
  test("is a library when it has cove-library.json, in the archive's one folder too", async () => {
    const library = {
      "repo-abc/cove-library.json": { schema: 1, name: "Mine" },
      "repo-abc/plugins/one/cove-plugin.json": { ...manifest, icon: "icon.png" },
      "repo-abc/plugins/one/icon.png": PNG,
      "repo-abc/plugins/two/cove-plugin.json": { ...manifest, id: "two", future: true },
      "repo-abc/plugins/two/deep/cove-plugin.json": { ...manifest, id: "deep" },
    };
    const found = await content(library);
    expect(found).toMatchObject({ name: "Mine", single: false, root: "repo-abc/", skipped: [] });
    expect("offers" in found && found.offers.map((offer) => [offer.path, offer.manifest.id, offer.icon !== undefined])).toEqual([
      ["plugins/one", "one", true],
      ["plugins/two", "two", false],
    ]);
  });

  test("is one plugin when cove-plugin.json is at its root", async () => {
    expect(await content({ "cove-plugin.json": manifest })).toMatchObject({ name: "One", single: true, root: "", offers: [{ path: "" }] });
  });

  test("is refused as missing when it has neither, and when it is no archive", async () => {
    expect(await content({ "README.md": "hi" })).toMatchObject({ ok: false, error: "plugin_invalid", data: { reason: "missing" } });
    expect(await openPackage(new TextEncoder().encode("<html>"), "0.2.0")).toMatchObject({ ok: false, error: "plugin_invalid" });
  });

  test("runs on the hub it names, on a later one and on one built from source", async () => {
    const archive = packed({ "cove-plugin.json": { ...manifest, cove: "0.1.18" } });
    const accepted = await Promise.all(["0.1.17", "0.1.18", "0.2.0", "0.0.0"].map(async (hub) => (await openPackage(archive, hub)).ok));
    expect(accepted).toEqual([false, true, true, true]);
  });

  test.each([
    ["a name that would break tool names", { id: "a__b" }, "id"],
    ["a version that is no version", { version: "1.0" }, "version"],
    ["two tools with one name", { tools: [1, 2].map(() => ({ name: "t", title: "T", description: "d", input_schema: {} })) }, "tools"],
    ["a Cove that is newer than the hub", { cove: "9.0.0" }, "cove"],
    ["a picture that is not there", { icon: "none.png" }, "icon"],
    ["a picture that is no PNG", { icon: "a.svg" }, "icon"],
    ["a picture that is too large", { icon: "big.png" }, "icon"],
  ])("refuses %s and names the field", async (_, change, field) => {
    const big = new Uint8Array(PLUGIN_ICON_MAX_BYTES + 1);
    big.set(PNG);
    const files = { "cove-plugin.json": { ...manifest, ...change }, "a.svg": "<svg/>", "big.png": big };
    expect(await content(files)).toMatchObject({ ok: false, error: "plugin_invalid", data: { field } });
  });

  test("has the skill it names, with a header that says when to use it", async () => {
    const reading = (text: string | Uint8Array | undefined) => content({ "cove-plugin.json": { ...manifest, skill: "skill/SKILL.md" }, ...(text !== undefined && { "skill/SKILL.md": text }) });
    expect(await reading("---\r\ndescription: When asked\r\n---\r\nDo it.")).toMatchObject({ offers: [{ manifest: { skill: "skill/SKILL.md" } }] });
    const long = `---\ndescription: Long\n---\n${"x".repeat(PLUGIN_SKILL_MAX_BYTES)}`;
    for (const text of [undefined, "Do it.", "---\nname: one\n---\nDo it.", new Uint8Array([0xff, 0xfe]), long]) {
      expect(await reading(text)).toMatchObject({ ok: false, error: "plugin_invalid", data: { field: "skill" } });
    }
  });

  test("one bad plugin does not take the library's others with it", async () => {
    const found = await content({
      "cove-library.json": { schema: 1, name: "Mine" },
      "plugins/a/cove-plugin.json": manifest,
      "plugins/b/cove-plugin.json": manifest,
      "plugins/c/cove-plugin.json": "{",
    });
    expect(found).toMatchObject({ offers: [{ path: "plugins/a" }], skipped: [{ path: "plugins/b" }, { path: "plugins/c" }] });
  });

  test("long paths survive packing", async () => {
    const long = `${"deep/".repeat(30)}file.txt`;
    const opened = await openPackage(packed({ "cove-plugin.json": manifest, [long]: "here" }), "0.2.0");
    expect(opened.ok && new TextDecoder().decode(await opened.value.archive.bytes(long))).toBe("here");
  });
});

describe("a repository", () => {
  test.each([
    ["https://github.com/you/plugins", "https://github.com/you/plugins"],
    [" github.com/you/plugins.git/ ", "https://github.com/you/plugins"],
    ["https://gitlab.com/group/sub/plugins?x=1#y", "https://gitlab.com/group/sub/plugins"],
    ["http://github.com/you/plugins", undefined],
    ["git@github.com:you/plugins.git", undefined],
    ["https://user:pass@github.com/you/plugins", undefined],
    ["https://github.com/you", undefined],
    ["", undefined],
  ])("%p is kept as %p", (input, kept) => {
    expect(repositoryUrl(input)).toBe(kept);
  });

  const commit = "a".repeat(40);
  const refs = `001e# service=git-upload-pack\n0000014f${commit} HEAD\0multi_ack symref=HEAD:refs/heads/main\n003f${"b".repeat(40)} refs/heads/dev\n0000`;

  test("the default branch's commit is the one HEAD names", () => {
    expect(headCommit(refs)).toBe(commit);
    expect(headCommit("<!doctype html> HEAD")).toBeUndefined();
  });

  const serve =
    (pages: Record<string, () => Response>): RepositoryHttp =>
    async (url) =>
      pages[url]?.() ?? new Response(null, { status: 404 });
  const repository = "https://git.example/you/plugins";
  const [github = "", gitlab = ""] = archiveUrls(repository, commit);

  test("reads refs and archive, following redirects that stay on https", async () => {
    const http = serve({
      [`${repository}.git/info/refs?service=git-upload-pack`]: () => new Response(refs),
      [github]: () => new Response(null, { status: 302, headers: { Location: "https://files.example/x" } }),
      "https://files.example/x": () => new Response(packed({ a: "b" })),
    });
    expect(await latestCommit(http, repository)).toEqual({ ok: true, value: commit });
    expect((await downloadCommit(http, repository, commit)).ok).toBe(true);
  });

  test("takes GitLab's address when the first one has no archive, even if it answers a page", async () => {
    const http = serve({ [github]: () => new Response("<html>"), [gitlab]: () => new Response(packed({ a: "b" })) });
    expect((await downloadCommit(http, repository, commit)).ok).toBe(true);
  });

  test("names what went wrong", async () => {
    expect(await latestCommit(serve({}), repository)).toEqual({ ok: false, reason: "not_found" });
    expect(await downloadCommit(serve({ [github]: () => new Response("<html>") }), repository, commit)).toEqual({ ok: false, reason: "unsupported" });
    const down: RepositoryHttp = async () => {
      throw new Error("offline");
    };
    expect(await latestCommit(down, repository)).toEqual({ ok: false, reason: "network" });
    const insecure = serve({ [github]: () => new Response(null, { status: 302, headers: { Location: "http://files.example/x" } }) });
    expect(await downloadCommit(insecure, repository, commit)).toEqual({ ok: false, reason: "network" });
  });
});
