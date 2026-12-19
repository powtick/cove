import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileReads } from "../../src/node/fs/reads.js";
import { sha256Hex } from "../../src/platform/crypto.js";
import { hashFileHandle } from "../../src/platform/safe-fs.js";
import { FS_CHUNK_BYTES, FS_EDIT_MAX_BYTES, FS_VERSION_CACHE_ENTRIES } from "../../src/shared/constants.js";

const dirs: string[] = [];
function file() {
  const dir = mkdtempSync(join(tmpdir(), "cove-reads-"));
  dirs.push(dir);
  return join(dir, "page.html");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function read(reads: FileReads, path: string, offset = 0) {
  const handle = await open(path, "r");
  try {
    return await reads.read(handle, true, { offset, length: FS_CHUNK_BYTES });
  } finally {
    await handle.close();
  }
}

test("a full 32 MiB read hashes once across separate descriptors and invalidates on same-size edits", async () => {
  const path = file();
  const bytes = Buffer.alloc(FS_EDIT_MAX_BYTES, 65);
  writeFileSync(path, bytes);
  utimesSync(path, 1, 1);
  let hashes = 0;
  const reads = new FileReads((handle) => {
    ++hashes;
    return hashFileHandle(handle);
  });
  const version = sha256Hex(bytes);
  for (let offset = 0; offset < bytes.length; offset += FS_CHUNK_BYTES) {
    expect(await read(reads, path, offset)).toMatchObject({ ok: true, result: { version, editable: true, eof: offset + FS_CHUNK_BYTES === bytes.length } });
  }
  expect(hashes).toBe(1);
  bytes[0] = 66;
  writeFileSync(path, bytes);
  utimesSync(path, 2, 2);
  expect(await read(reads, path)).toMatchObject({ result: { version: sha256Hex(bytes) } });
  expect(hashes).toBe(2);
  reads.clear();
  await read(reads, path);
  expect(hashes).toBe(3);
});

test("a change during a read never publishes or caches a mixed version", async () => {
  const path = file();
  writeFileSync(path, "a");
  let hashes = 0;
  const reads = new FileReads(async (handle) => {
    const version = await hashFileHandle(handle);
    if (++hashes === 1) writeFileSync(path, "bb");
    return version;
  });
  expect(await read(reads, path)).toMatchObject({ ok: false, error: { name: "conflict" } });
  expect(await read(reads, path)).toMatchObject({ result: { version: sha256Hex("bb") } });
  expect(hashes).toBe(2);
});

test("the node evicts the least recently read version", async () => {
  const first = file();
  let hashes = 0;
  const reads = new FileReads((handle) => {
    ++hashes;
    return hashFileHandle(handle);
  });
  for (let i = 0; i <= FS_VERSION_CACHE_ENTRIES; i++) {
    const path = first + i;
    writeFileSync(path, "a");
    if (i === FS_VERSION_CACHE_ENTRIES) await read(reads, first + 0);
    await read(reads, path);
  }
  await read(reads, first + 0);
  expect(hashes).toBe(FS_VERSION_CACHE_ENTRIES + 1);
  await read(reads, first + 1);
  expect(hashes).toBe(FS_VERSION_CACHE_ENTRIES + 2);
});
