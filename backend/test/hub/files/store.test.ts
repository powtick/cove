// The attachment store on a temporary directory: partial files, content by hash, retiring content.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalAttachmentStore } from "../../../src/hub/files/store.js";

let root: string;
let store: LocalAttachmentStore;
const text = (s: string) => new TextEncoder().encode(s);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function* chunks(...parts: string[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield text(p);
}

/** A body that breaks off after its parts, like a connection that dropped. */
async function* broken(...parts: string[]): AsyncIterable<Uint8Array> {
  yield* chunks(...parts);
  throw new Error("connection reset");
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cove-files-"));
  store = new LocalAttachmentStore(root);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("LocalAttachmentStore", () => {
  test("appends from an offset, dropping what a broken write left after it", async () => {
    expect(await store.append("u1", 0, chunks("hello ", "wor"), 11)).toEqual({ offset: 9, over: false, broken: false });
    expect(await store.append("u1", 6, chunks("world"), 11)).toEqual({ offset: 11, over: false, broken: false });
    expect(await store.digest("u1")).toEqual({ ref: sha("hello world"), size: 11, head: text("hello world") });
  });

  test("a body that breaks off keeps what arrived", async () => {
    expect(await store.append("u1", 0, broken("abc", "de"), 10)).toEqual({ offset: 5, over: false, broken: true });
    expect(await store.append("u1", 5, chunks("fghij"), 10)).toEqual({ offset: 10, over: false, broken: false });
    expect((await store.digest("u1")).ref).toBe(sha("abcdefghij"));
  });

  test("stops at the limit", async () => {
    expect(await store.append("u1", 0, chunks("abc", "defg"), 5)).toEqual({ offset: 5, over: true, broken: false });
  });

  test("places content once; the second upload of it is dropped", async () => {
    await store.append("u1", 0, chunks("same"), 4);
    await store.append("u2", 0, chunks("same"), 4);
    const ref = sha("same");
    await store.place("u1", ref);
    await store.place("u2", ref);
    expect(await readFile(store.pathOf(ref), "utf8")).toBe("same");
    expect(await store.partials()).toEqual([]);
    expect((await stat(store.pathOf(ref))).mode & 0o777).toBe(0o600);
  });

  test("retire removes content, or puts it back when it is wanted again", async () => {
    await store.append("u1", 0, chunks("keep"), 4);
    const ref = sha("keep");
    await store.place("u1", ref);
    await store.retire(ref, async () => true);
    expect(await readFile(store.pathOf(ref), "utf8")).toBe("keep");
    await store.retire(ref, async () => false);
    await expect(stat(store.pathOf(ref))).rejects.toThrow();
    // Already gone: nothing to do.
    await store.retire(ref, async () => false);
  });

  test("an upload placed while its content is being retired keeps it", async () => {
    await store.append("u1", 0, chunks("race"), 4);
    const ref = sha("race");
    await store.place("u1", ref);
    await store.append("u2", 0, chunks("race"), 4);
    // The second upload places its copy after cleanup moved the content aside, before cleanup checks the row.
    await store.retire(ref, async () => {
      await store.place("u2", ref);
      return true;
    });
    expect(await readFile(store.pathOf(ref), "utf8")).toBe("race");
  });

  test("lists partial files and refuses ids and refs that are not", async () => {
    expect(await store.partials()).toEqual([]);
    await store.append("u2", 0, chunks("x"), 1);
    await store.append("u1", 0, chunks("y"), 1);
    expect(await store.partials()).toEqual(["u1", "u2"]);
    await store.discard("u1");
    expect(await store.partials()).toEqual(["u2"]);
    await expect(store.append("../x", 0, chunks("x"), 1)).rejects.toThrow();
    expect(() => store.pathOf("../../etc/passwd")).toThrow();
  });
});
