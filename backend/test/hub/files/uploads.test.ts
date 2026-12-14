// Uploads, downloads and `file_uses` on a real Postgres (PGlite by default) and a temporary files directory. One
// domain, one user: a paired client reads any stored content; uploads are not owned.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { InputPart } from "@agent-bridge/protocol";

import { insertDevice } from "../../../src/hub/db/repos/devices.js";
import { completeUpload, getUpload, recordUses } from "../../../src/hub/db/repos/files.js";
import { insertNode } from "../../../src/hub/db/repos/nodes.js";
import { type AttachmentAccessDeps, checkAttachments, clientDownload, nodeDownload } from "../../../src/hub/files/access.js";
import { LocalAttachmentStore } from "../../../src/hub/files/store.js";
import { type UploadStep, Uploads } from "../../../src/hub/files/uploads.js";
import type { Outcome } from "../../../src/hub/outcome.js";
import type { SqlDatabase } from "../../../src/platform/db.js";
import { DEFAULT_ATTACHMENT_MAX_BYTES, MAX_ATTACHMENTS_PER_MESSAGE, UNSENT_UPLOAD_TTL_MS } from "../../../src/shared/constants.js";
import { createSchemaTemplate, type TestDatabase, useDatabaseTemplate } from "../../db/database.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const START = Date.parse("2020-12-07T09:00:00.000Z");
let nowMs = START;
const clock = { now: () => new Date(nowMs) };
const openDatabase = useDatabaseTemplate(() => createSchemaTemplate(seed));
let harness: TestDatabase;
let db: SqlDatabase;
let root: string;
let store: LocalAttachmentStore;
let uploads: Uploads;
let counter = 0;
const newId = () => `id-${String(++counter).padStart(6, "0")}`;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const enc = (s: string) => new TextEncoder().encode(s);

async function* body(...parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  for (const p of parts) yield p;
}

async function* breaksAfter(...parts: Uint8Array[]): AsyncIterable<Uint8Array> {
  yield* body(...parts);
  throw new Error("connection reset");
}

function value<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`refused: ${outcome.error}`);
  return outcome.value;
}

/** Uploads `bytes` in one go; returns the ref. */
async function uploaded(name: string, bytes: Uint8Array, mime = "application/octet-stream"): Promise<string> {
  const { upload } = value(await uploads.create({ name, mime, size: bytes.length }));
  const step = value(await uploads.append(upload, 0, body(bytes)));
  if (!step.done) throw new Error("not done");
  return step.file.ref;
}

async function seed(fixture: SqlDatabase): Promise<void> {
  const now = new Date(START);
  for (const id of ["d1", "d2"]) {
    await insertDevice(fixture, { id, hardware_id: `hw-${id}`, name: id, platform: "macos" }, now);
    await insertNode(fixture, { device_id: id, host_id: `host-${id}`, version: "0.1.0", protocol: 1, install: "direct" }, now);
  }
  await fixture.query(
    `insert into sessions (id, node_device_id, created_by, opened_at, created_at, updated_at)
     values ('s1', 'd1', '{"kind":"device","device":"d1"}'::text::jsonb, $1, $1, $1)`,
    [now.toISOString()],
  );
}

beforeEach(async () => {
  nowMs = START;
  counter = 0;
  harness = await openDatabase();
  db = harness.db;
  root = await mkdtemp(join(tmpdir(), "cove-uploads-"));
  store = new LocalAttachmentStore(root);
  uploads = new Uploads({ db, clock, newId, store });
});

afterEach(async () => {
  await Promise.all([harness.close(), rm(root, { recursive: true, force: true })]);
});

describe("uploads", () => {
  test("opens within the domain limit, with a clean name", async () => {
    expect(await uploads.create({ name: "big.zip", mime: "application/zip", size: DEFAULT_ATTACHMENT_MAX_BYTES + 1 })).toEqual({
      ok: false,
      error: "attachment_too_large",
      data: { max_bytes: DEFAULT_ATTACHMENT_MAX_BYTES },
    });
    expect(await uploads.create({ name: "  ", mime: "text/plain", size: 1 })).toEqual({ ok: false, error: "invalid_params" });
    expect(await uploads.create({ name: "a\nb", mime: "text/plain", size: 1 })).toEqual({ ok: false, error: "invalid_params" });
    const opened = value(await uploads.create({ name: " notes.txt ", mime: "text/plain", size: 3 }));
    expect(opened).toEqual({ upload: opened.upload, offset: 0, max_bytes: DEFAULT_ATTACHMENT_MAX_BYTES });
    expect((await getUpload(db, opened.upload))?.name).toBe("notes.txt");
  });

  test("a broken upload resumes at the offset HEAD gives, and the type comes from the bytes", async () => {
    const bytes = new Uint8Array([...PNG, ...enc("rest of the picture")]);
    const { upload } = value(await uploads.create({ name: "shot.png", mime: "application/octet-stream", size: bytes.length }));
    expect(await uploads.append(upload, 0, breaksAfter(bytes.subarray(0, 10)))).toEqual({ ok: true, value: { done: false, offset: 10 } });
    expect(await uploads.offset(upload)).toEqual({ ok: true, value: 10 });
    // A chunk sent again from the start is told where to continue.
    expect(await uploads.append(upload, 0, body(bytes))).toEqual({ ok: false, error: "offset_mismatch", data: { offset: 10 } });
    const done = await uploads.append(upload, 10, body(bytes.subarray(10)));
    const file = { ref: sha(bytes), kind: "image", mime: "image/png", size: bytes.length, name: "shot.png" };
    expect(done).toEqual({ ok: true, value: { done: true, file } });
    expect(new Uint8Array(await readFile(store.pathOf(sha(bytes))))).toEqual(bytes);
    // The answer was lost: asking again with the full offset answers it again; HEAD says it is all there.
    expect(await uploads.append(upload, bytes.length, body())).toEqual({ ok: true, value: { done: true, file } });
    expect(await uploads.offset(upload)).toEqual({ ok: true, value: bytes.length });
    expect(await uploads.append(upload, 3, body())).toEqual({ ok: false, error: "offset_mismatch", data: { offset: bytes.length } });
  });

  test("more bytes than opened with count for nothing", async () => {
    const { upload } = value(await uploads.create({ name: "a.txt", mime: "text/plain", size: 3 }));
    expect(await uploads.append(upload, 0, body(enc("abcd")))).toEqual({ ok: false, error: "attachment_too_large", data: { max_bytes: 3 } });
    expect(await uploads.offset(upload)).toEqual({ ok: true, value: 0 });
  });

  test("an empty file finishes on its first PATCH", async () => {
    const { upload } = value(await uploads.create({ name: "empty", mime: "", size: 0 }));
    const step: Outcome<UploadStep> = await uploads.append(upload, 0, body());
    expect(step.ok && step.value.done && step.value.file.size).toBe(0);
  });

  test("an upload past its expiry is not found", async () => {
    const { upload } = value(await uploads.create({ name: "a.txt", mime: "text/plain", size: 1 }));
    nowMs += UNSENT_UPLOAD_TTL_MS;
    expect(await uploads.offset(upload)).toEqual({ ok: false, error: "not_found" });
    expect(await uploads.append(upload, 0, body(enc("a")))).toEqual({ ok: false, error: "not_found" });
  });

  test("the same content twice is stored once; each upload keeps its own name", async () => {
    const bytes = enc("same content");
    const first = await uploaded("one.txt", bytes, "text/plain");
    const { upload } = value(await uploads.create({ name: "two.txt", mime: "text/plain", size: bytes.length }));
    const step = value(await uploads.append(upload, 0, body(bytes)));
    expect(step).toEqual({ done: true, file: { ref: first, kind: "file", mime: "text/plain", size: bytes.length, name: "two.txt" } });
    expect(await store.partials()).toEqual([]);
  });

  test("after a restart, a finished upload whose content was not placed is placed; orphans go", async () => {
    const bytes = enc("placed after a crash");
    const ref = sha(bytes);
    const { upload } = value(await uploads.create({ name: "c.txt", mime: "text/plain", size: bytes.length }));
    await store.append(upload, 0, body(bytes), bytes.length);
    await db.transaction((tx) => completeUpload(tx, upload, { ref, size: bytes.length, mime: "text/plain", kind: "file" }, clock.now()));
    await store.append("gone-upload", 0, body(enc("x")), 1);
    await uploads.recover();
    expect(await readFile(store.pathOf(ref), "utf8")).toBe("placed after a crash");
    expect(await store.partials()).toEqual([]);
    nowMs += UNSENT_UPLOAD_TTL_MS;
    expect(await uploads.cleanup()).toEqual({ uploads: 1, files: 1 });
  });
});

describe("cleanup", () => {
  test("expired uploads go; content goes once nothing uses it, content a session uses stays", async () => {
    const unsent = enc("never sent");
    const sent = enc("sent in s1");
    const unsentRef = await uploaded("unsent.txt", unsent);
    const sentRef = await uploaded("sent.txt", sent);
    const { upload: partial } = value(await uploads.create({ name: "half", mime: "", size: 4 }));
    value(await uploads.append(partial, 0, breaksAfter(enc("ha"))));
    await recordUses(db, { session: "s1", refs: [sentRef], newId }, clock.now());

    nowMs += UNSENT_UPLOAD_TTL_MS - 1;
    expect(await uploads.cleanup()).toEqual({ uploads: 0, files: 0 });
    nowMs += 1;
    expect(await uploads.cleanup()).toEqual({ uploads: 2, files: 1 });
    expect(await store.partials()).toEqual([]);
    await expect(readFile(store.pathOf(unsentRef))).rejects.toThrow();
    expect(await readFile(store.pathOf(sentRef), "utf8")).toBe("sent in s1");
    expect(await uploads.cleanup()).toEqual({ uploads: 0, files: 0 });
  });
});

describe("cleanup and a finishing upload", () => {
  test("content uploaded again just before cleanup keeps its row and its file", async () => {
    const bytes = enc("uploaded twice, a week apart");
    const ref = await uploaded("first.txt", bytes);
    nowMs += UNSENT_UPLOAD_TTL_MS;
    await uploaded("again.txt", bytes);
    await db.query("delete from uploads where ref = $1", [ref]);
    // No upload refers to it any more, but it was written moments ago: an upload may be placing it now.
    expect((await uploads.cleanup()).files).toBe(0);
    expect(await readFile(store.pathOf(ref), "utf8")).toBe("uploaded twice, a week apart");
    nowMs += UNSENT_UPLOAD_TTL_MS;
    expect(await uploads.cleanup()).toEqual({ uploads: 0, files: 1 });
  });
});

describe("access", () => {
  let launching = new Set<string>();
  const deps = (): AttachmentAccessDeps => ({
    db,
    store,
    launching: (device, ref) => launching.has(`${device}/${ref}`),
  });

  test("any paired client reads stored content; the name is the upload's own", async () => {
    const ref = await uploaded("theirs.txt", enc("hello attachment"), "text/plain");
    expect(await clientDownload(deps(), { ref, range: "bytes=6-" })).toEqual({
      ok: true,
      value: { path: store.pathOf(ref), size: 16, mime: "text/plain", name: "theirs.txt", range: { kind: "part", start: 6, end: 15 } },
    });
    expect(await clientDownload(deps(), { ref: "0".repeat(64) })).toEqual({ ok: false, error: "forbidden" });
    expect(await clientDownload(deps(), { ref: "../x" })).toEqual({ ok: false, error: "forbidden" });
  });

  test("a node reads what a session on it uses or a launch in flight to it carries", async () => {
    const ref = await uploaded("for-node.txt", enc("for the node"));
    expect(await nodeDownload(deps(), "d1", { ref })).toEqual({ ok: false, error: "forbidden" });
    launching = new Set([`d2/${ref}`]);
    expect((await nodeDownload(deps(), "d2", { ref })).ok).toBe(true);
    expect(await nodeDownload(deps(), "d1", { ref })).toEqual({ ok: false, error: "forbidden" });
    launching = new Set();
    await recordUses(db, { session: "s1", refs: [ref], newId }, clock.now());
    expect(value(await nodeDownload(deps(), "d1", { ref, range: "bytes=-4" })).range).toEqual({ kind: "part", start: 8, end: 11 });
    expect(await nodeDownload(deps(), "d2", { ref })).toEqual({ ok: false, error: "forbidden" });
  });

  test("a message carries a finished upload, or one its session already uses, up to the limit", async () => {
    const mine = await uploaded("mine.bin", enc("m1 bytes"));
    const theirs = await uploaded("theirs.bin", enc("m2 bytes"));
    const part = (ref: string): InputPart => ({ type: "attachment", ref, name: "f" });
    const now = clock.now();
    expect(await checkAttachments(db, { parts: [{ type: "text", text: "hi" }, part(mine), { type: "image", ref: mine, mime: "image/png" }] }, now)).toEqual({
      ok: true,
      value: [mine],
    });
    expect(await checkAttachments(db, { session: "s1", parts: [part("0".repeat(64))] }, now)).toEqual({ ok: false, error: "attachment_unavailable" });
    await recordUses(db, { session: "s1", refs: [theirs], newId }, now);
    expect(await checkAttachments(db, { session: "s1", parts: [part(theirs)] }, now)).toEqual({ ok: true, value: [theirs] });
    const many = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 1 }, (_, i) => part(String(i).padStart(64, "0")));
    expect(await checkAttachments(db, { parts: many }, now)).toEqual({ ok: false, error: "invalid_params" });
  });

  test("sending keeps its upload past its expiry", async () => {
    const ref = await uploaded("kept.txt", enc("kept with the session"));
    await recordUses(db, { session: "s1", refs: [ref, ref], newId }, clock.now());
    nowMs += UNSENT_UPLOAD_TTL_MS * 3;
    await uploads.cleanup();
    expect(value(await checkAttachments(db, { parts: [{ type: "attachment", ref, name: "kept.txt" }] }, clock.now()))).toEqual([ref]);
    expect(await readFile(store.pathOf(ref), "utf8")).toBe("kept with the session");
  });
});
