import { describe, expect, test } from "bun:test";
import { FILE_LIMITS } from "../../design/fixtures/file-kinds.js";
import { Resources, rawBytes } from "../src/renderer/src/files/resources";

const MiB = 1024 * 1024;
/** A `data:` picture standing for `bytes` raw bytes. */
const picture = (bytes: number) => `data:image/png;base64,${"A".repeat(Math.ceil(bytes / 3) * 4)}`;

describe("what a document pulls in by itself", () => {
  test("raw bytes, not the base64 the page holds", () => {
    expect(rawBytes("data:image/png;base64,QUJD")).toBe(3);
    expect(rawBytes("data:image/png;base64,QUI=")).toBe(2);
    // An escaped payload counts as written, which is never less than its bytes.
    expect(rawBytes("data:image/svg+xml,%3Csvg%3E")).toBe(9);
    expect(rawBytes("h1{color:红}")).toBe(13);
  });

  test("each file is read once, and a read that fails is only that file missing", async () => {
    const asked: string[] = [];
    const resources = new Resources(async (url) => {
      asked.push(url);
      if (url === "gone.png") throw new Error("not_found");
      return picture(10);
    }, FILE_LIMITS.pageResources);
    const got = await Promise.all(["a.png", "a.png", "gone.png", "a.png"].map((url) => resources.get(url, "picture")));
    expect(got.map((g) => g !== null)).toEqual([true, true, false, true]);
    expect(asked).toEqual(["a.png", "gone.png"]);
    expect(resources.skipped).toBe(false);
  });

  test("a document reads at most its count of files, each within the size for one", async () => {
    const resources = new Resources(async (url) => (url === "big.png" ? picture(FILE_LIMITS.resourceBytes + 1) : picture(1)), 2);
    expect(await resources.get("big.png", "picture")).toBeNull();
    expect(resources.skipped).toBe(true);
    expect(await resources.get("one.png", "picture")).not.toBeNull();
    expect(await resources.get("two.png", "picture")).toBeNull();
  });

  test("reads finishing together never pass the total", async () => {
    const each = 7 * MiB;
    const resources = new Resources(async () => picture(each), FILE_LIMITS.pageResources);
    const got = await Promise.all(["a", "b", "c", "d", "e"].map((url) => resources.get(url, "picture")));
    const kept = got.filter((g) => g !== null).length;
    expect(kept).toBe(Math.floor(FILE_LIMITS.resourceTotalBytes / each));
    expect(resources.skipped).toBe(true);
  });
});
