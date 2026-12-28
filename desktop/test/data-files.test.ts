// Drive the same file-panel state and operations as the window, with MockHub on
// the other end of the ABP byte stream and its in-process HTTP download handler.
import { afterEach, describe, expect, test } from "bun:test";
import { SHARED_CONSTANTS } from "@cove/backend/ops";
import { lineMarks } from "../../design/fixtures/files.js";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { sessionFiles } from "../src/renderer/src/data/session-file";
import { scoped } from "../src/renderer/src/data/view";
import { changedTree, remoteEntries } from "../src/renderer/src/files/entries";
import { canCheckOrSave, isDirty, newPanel, panelOf, setFile, setPanel, useFiles } from "../src/renderer/src/files/panels";
import { RemotePanels } from "../src/renderer/src/files/remote";
import type { HubBridge } from "../src/shared/bridge";
import { HUB_ID, MockBridge, MockWire, StepClock, TOKEN } from "./data-wire";

const KEY = scoped(HUB_ID, "0190a8f0-0000-7000-8000-000000000203");
/** Another session, on the same device. */
const OTHER = "0190a8f0-0000-7000-8000-000000000204";
const ROOT = "/home/dev/code/harbor";
const SRC = `${ROOT}/src`;
const FILE = `${SRC}/retry.ts`;
const NOTE = `${ROOT}/README.md`;
const file = () => {
  const f = panelOf(KEY)?.file;
  if (!f) throw new Error("expected an open file");
  return f;
};

async function setup() {
  const wire = new MockWire();
  const bridge = new MockBridge(wire);
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  let serial = 0;
  const ids = { next: () => `files-${++serial}` };
  const download: HubBridge["downloadFile"] = async ({ hub_id, ref, source }) => {
    expect([hub_id, source]).toEqual([HUB_ID, "workspace"]);
    const reply = await wire.hub.handleHttp(new Request(`https://hub.invalid/fs/downloads/${ref}`, { headers: { authorization: `Bearer ${TOKEN}` } }));
    expect(reply.status).toBe(200);
    return { ok: true, value: { bytes: new Uint8Array(await reply.arrayBuffer()), mime: reply.headers.get("content-type") ?? "" } };
  };
  const ops = sessionFiles(runtime, KEY, ids, download);
  const panels = new RemotePanels(runtime, ids, download);
  panels.show([KEY]);
  useFiles.setState({ panels: { [KEY]: newPanel(ops.root, true) } });
  await wire.settle();
  const active = () => {
    const p = panels.panel(KEY);
    if (!p) throw new Error("expected a visible panel");
    return p;
  };
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const result = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await wire.settle();
    const settled = await result;
    if (!settled.ok) throw settled.error;
    return settled.value;
  };
  const paths = (except?: string) =>
    [...wire.hub.state.fsWatches.values()]
      .filter((w) => w.conn !== except)
      .map((w) => w.path)
      .sort();
  const count = (op: string) => wire.methods.filter((m) => m === `_cove/fs/${op}`).length;
  const stop = () => {
    panels.show([]);
    runtime.stop();
  };
  clean = stop;
  return { wire, runtime, ops, panels, active, run, count, paths, download };
}

let clean: () => void;
afterEach(() => {
  clean?.();
  useFiles.setState({ panels: {} });
});

describe("file panel over the session domain", () => {
  test("lists and marks page to the end, search only inserts paths relative to the checkout", async () => {
    const h = await setup();
    expect(h.ops.root).toBe(ROOT);
    const tree = panelOf(KEY)?.remote;
    if (!tree) throw new Error("missing tree");
    expect(tree.home).toBe("/home/dev");
    expect(remoteEntries(tree, ROOT).map((e) => e.path)).toEqual([SRC, NOTE]);
    expect((await h.run(h.ops.list(ROOT, 1))).length).toBe(2);
    expect(h.count("list")).toBe(3);
    expect(await h.run(h.ops.status(1))).toEqual({ [FILE]: "M", [`${SRC}/export.ts`]: "A" });
    expect(h.count("git_status")).toBe(3);
    const changes = changedTree(tree, ROOT);
    expect(remoteEntries(tree, ROOT, changes)).toEqual([{ path: SRC, kind: "dir", name: "src", changed: true }]);
    expect(remoteEntries(tree, SRC, changes).map((e) => e.git)).toEqual(["A", "M"]);
    expect(await h.run(h.ops.search("RET"))).toEqual([{ rel: "src/retry.ts", kind: "file" }]);
    expect(await h.run(h.ops.search("src"))).toContainEqual({ rel: "src", kind: "dir" });
    expect(await h.run(h.ops.search("compass"))).toEqual([]);
    expect(h.count("download")).toBe(0);
  });

  test("a linked file outside the checkout does not change the tree or list its parent", async () => {
    const h = await setup();
    const path = "/home/dev/other/readme.md";
    const entry = h.wire.hub.state.fs.get(NOTE);
    if (!entry) throw new Error("missing sample");
    h.wire.hub.state.fs.set(path, { ...entry, content: "linked" });
    await h.run(h.active().open(path));
    expect(file().text).toEqual(["linked"]);
    expect(h.paths()).toEqual([ROOT, path]);
    setPanel(KEY, { file: null });
    await h.wire.settle();
    expect(h.paths()).toEqual([ROOT]);
    expect(Object.keys(panelOf(KEY)?.remote?.folders ?? {})).toEqual([ROOT]);
    expect(h.count("list")).toBe(1);
  });

  test("only open paths are watched, clean text reloads, dirty text survives notifications and reconnect", async () => {
    const h = await setup();
    setPanel(KEY, { expanded: [SRC] });
    await h.run(h.active().open(FILE, { at: 2 }));
    expect(h.paths()).toEqual([ROOT, SRC, FILE]);
    expect(file().at).toBe(2);
    expect(lineMarks(file().hunks ?? [])).toEqual([{ hunk: 0, line: 2, kind: "mod" }]);
    const saved = await h.run(h.ops.write(FILE, "changed", file().version));
    expect(file().text).toEqual(["changed"]);
    expect(isDirty(file())).toBe(false);
    setFile(KEY, { text: ["my draft"] });
    const remote = await h.run(h.ops.write(FILE, "other", saved.version));
    expect(file().text).toEqual(["my draft"]);
    // Subscriptions belong to a connection. The mock retains its records for closed links.
    const old = [...h.wire.hub.state.fsWatches.values()][0]?.conn;
    expect(old).toBeTruthy();
    h.wire.drop();
    await h.wire.settle();
    expect(h.panels.panel(KEY)).toBeUndefined();
    h.wire.connect();
    await h.wire.settle();
    expect(h.ops.current()).toBe(false);
    expect(h.paths(old)).toEqual([ROOT, SRC, FILE]);
    expect(file().text).toEqual(["my draft"]);
    expect(await h.run(h.active().save(file(), file().version))).toBe(false);
    expect(file().conflict).toBe(remote.version);
    expect(await h.run(h.active().save(file(), file().conflict))).toBe(true);
    expect(h.wire.hub.state.fs.get(FILE)?.content).toBe("my draft");
    expect(file().conflict).toBeNull();
    setPanel(KEY, { open: false });
    await h.wire.settle();
    expect(h.paths(old)).toEqual([]);
    expect(h.count("unwatch")).toBe(3);
  });

  test("two sessions on screen are watched side by side, and choosing a file in one leaves the other's alone", async () => {
    const h = await setup();
    const other = scoped(HUB_ID, OTHER);
    useFiles.setState(({ panels }) => ({ panels: { ...panels, [other]: newPanel(ROOT, true) } }));
    h.panels.show([KEY, other]);
    await h.wire.settle();
    const [mine, theirs] = [h.active(), h.panels.panel(other)];
    if (!theirs) throw new Error("expected both panels");
    expect(h.paths()).toEqual([ROOT, ROOT]);
    const reading = Promise.all([mine.open(FILE), theirs.open(NOTE)]);
    await h.wire.settle();
    await reading;
    expect(file().path).toBe(FILE);
    expect(panelOf(other)?.file?.path).toBe(NOTE);
    h.panels.show([KEY]);
    await h.wire.settle();
    expect(h.panels.panel(other)).toBeUndefined();
    expect(h.active()).toBe(mine);
    expect(h.paths()).toEqual([ROOT, FILE]);
  });

  test("an unchanged selection and a session update on the same link do not resync watches", async () => {
    const h = await setup();
    const p = h.active();
    let syncs = 0;
    const sync = p.sync.bind(p);
    p.sync = (panel) => {
      syncs++;
      sync(panel);
    };
    h.panels.show([KEY]);
    h.runtime.store.setState(({ domains }) => ({ domains: { ...domains, [HUB_ID]: { ...domains[HUB_ID]!, synced: {} } } }));
    expect(syncs).toBe(0);
    setPanel(KEY, { expanded: [SRC] });
    await h.wire.settle();
    expect(syncs).toBe(1);
    expect(h.paths()).toEqual([ROOT, SRC]);
  });

  test("a late diff rejection cannot report a failure on the new file", async () => {
    const h = await setup();
    const p = h.active();
    const diff = p.ops.diff;
    const late = Promise.withResolvers<never>();
    p.ops.diff = (path, file) => (path === FILE ? late.promise : diff(path, file));
    await h.run(p.open(FILE));
    await h.run(p.open(NOTE));
    late.reject(new Error("old diff failed"));
    await h.wire.settle();
    expect(file().path).toBe(NOTE);
    expect(panelOf(KEY)?.error).toBeNull();
  });

  test("only a fresh diff clears the current file's diff error", async () => {
    const h = await setup();
    const p = h.active();
    const diff = p.ops.diff;
    p.ops.diff = async () => {
      throw new Error("diff failed");
    };
    await h.run(p.open(FILE));
    const rootWatch = [...h.wire.hub.state.fsWatches.keys()][0]!;
    p.changed(rootWatch);
    await h.wire.settle();
    expect(panelOf(KEY)?.error).toBe("files.gitFailed");
    p.ops.diff = diff;
    setFile(KEY, { text: ["changed"] });
    await h.run(p.save(file(), file().version));
    expect(panelOf(KEY)?.error).toBeNull();
  });

  test("a failed Git status clears on refresh, independently of directory results", async () => {
    const h = await setup();
    const p = h.active();
    const watch = [...h.wire.hub.state.fsWatches.keys()][0]!;
    const status = p.ops.status;
    p.ops.status = async () => {
      throw new Error("status failed");
    };
    p.changed(watch);
    await h.wire.settle();
    expect(panelOf(KEY)?.error).toBe("files.gitFailed");
    p.ops.status = status;
    p.changed(watch);
    await h.wire.settle();
    expect(panelOf(KEY)?.error).toBeNull();
  });

  test("only listing the failed folder again dismisses its error", async () => {
    const h = await setup();
    const p = h.active();
    const watch = [...h.wire.hub.state.fsWatches.keys()][0]!;
    const list = p.ops.list;
    p.ops.list = async () => {
      throw new Error("list failed");
    };
    p.changed(watch);
    await h.wire.settle();
    expect(panelOf(KEY)?.error).toBe("detail.fileUnavailable");
    p.ops.list = list;
    setPanel(KEY, { expanded: [SRC] });
    await h.wire.settle();
    expect(panelOf(KEY)?.error).toBe("detail.fileUnavailable");
    p.changed(watch);
    await h.wire.settle();
    expect(panelOf(KEY)?.error).toBeNull();
  });

  test("a lost save reply is checked by request id, never replayed after reconnect", async () => {
    const h = await setup();
    await h.run(h.active().open(NOTE));
    setFile(KEY, { text: ["sent"] });
    const saving = h.active().save(file(), file().version);
    // Hand over just the request. Drop the link before its response is delivered.
    h.wire.queue.shift()?.();
    expect(h.wire.hub.state.fs.get(NOTE)?.content).toBe("sent");
    h.wire.drop();
    await h.run(saving);
    expect(file().saveError).toBe("errors.saveUnknown");
    expect(file().unknown?.path).toBe(NOTE);
    h.wire.connect();
    await h.wire.settle();
    setFile(KEY, { text: file().saved });
    expect(isDirty(file())).toBe(false);
    expect(canCheckOrSave(file())).toBe(true);
    setFile(KEY, { text: ["typed later"] });
    expect(await h.run(h.active().save(file(), file().version))).toBe(false);
    expect(file().saved).toEqual(["sent"]);
    expect(file().text).toEqual(["typed later"]);
    expect(file().unknown).toBeNull();
    expect(h.count("write")).toBe(1);
    expect(h.wire.methods).toContain("_cove/request/get");
  });

  test("conflict reload and exclusive copy, numbered if occupied, then trash", async () => {
    const h = await setup();
    const p = h.active();
    await h.run(p.open(FILE));
    setFile(KEY, { text: ["mine"] });
    await h.run(h.ops.write(FILE, "theirs", file().version));
    await h.run(p.save(file(), file().version));
    expect(file().conflict).toBeString();
    p.reload();
    await h.wire.settle();
    expect(file().text).toEqual(["theirs"]);
    expect(file().conflict).toBeNull();
    const first = `${SRC}/retry copy.ts`;
    const next = `${SRC}/retry copy 2.ts`;
    await h.run(h.ops.write(first, "old copy", null));
    setFile(KEY, { text: ["draft"] });
    await h.run(h.ops.write(FILE, "updated", file().version));
    await h.run(p.save(file(), file().version));
    expect(file().conflict).toBeString();
    expect(await h.run(p.save(file(), null, "copy"))).toBe(true);
    expect(file().path).toBe(next);
    expect(h.paths()).toEqual([ROOT, next]);
    expect(h.wire.hub.state.fs.get(next)?.content).toBe("draft");
    expect(h.wire.hub.state.fs.get(first)?.content).toBe("old copy");
    expect(h.wire.hub.state.fs.get(FILE)?.content).toBe("updated");
    setPanel(KEY, { file: null });
    await h.run(p.trash(next));
    expect(h.wire.hub.state.fs.has(next)).toBe(false);
    await h.run(p.trash("/etc/hosts"));
    expect(h.count("trash")).toBe(1);
  });

  test("a late read or a save acknowledgement cannot overwrite a newer choice or draft", async () => {
    const h = await setup();
    const p = h.active();
    await h.run(Promise.all([p.open(FILE), p.open(NOTE)]));
    expect(file().path).toBe(NOTE);
    setFile(KEY, { text: ["a"] });
    const saved = p.save(file(), file().version);
    const again = p.save(file(), file().version);
    setFile(KEY, { text: ["b"] });
    expect(await h.run(Promise.all([saved, again]))).toEqual([false, false]);
    expect(h.count("write")).toBe(1);
    expect(file().saved).toEqual(["a"]);
    expect(file().text).toEqual(["b"]);
    expect(isDirty(file())).toBe(true);
    setPanel(KEY, { expanded: [SRC] });
    h.panels.show([]);
    await h.wire.settle();
    expect(h.paths()).toEqual([]);
    h.panels.show([KEY]);
    await h.wire.settle();
    expect(file().text).toEqual(["b"]);
    expect(h.paths()).toEqual([ROOT, NOTE, SRC]);
    await h.runtime.forget(HUB_ID);
    expect(panelOf(KEY)).toBeUndefined();
  });

  for (const smaller of ["node", "hub"]) {
    test("a lower " + smaller + " edit limit keeps large files in paged source and blocks uploads", async () => {
      const h = await setup();
      const limit = 1024 * 1024;
      const text = "x".repeat(limit + 1);
      const entry = h.wire.hub.state.fs.get(NOTE);
      const hello = h.runtime.store.getState().domains[HUB_ID]?.hello;
      if (!entry || !hello) throw new Error("missing README or hello");
      if (smaller === "hub") Object.assign(hello.constants, { fs_edit_max_bytes: limit, fs_chunk_bytes: undefined });
      h.wire.hub.state.fs.set(NOTE, { ...entry, content: text, ...(smaller === "node" ? { editLimit: limit } : {}) });
      const ops = sessionFiles(h.runtime, KEY, { next: () => "too-large" });
      const read = await h.run(ops.read(NOTE));
      expect(read).toMatchObject({ limit, paged: true, editable: false });
      expect(read.page?.text.length).toBe(limit);
      expect(h.count("read")).toBe(1);
      expect((await h.run(read.page!.next!())).text).toBe("x");
      await expect(h.run(ops.write(NOTE, text, read.version, smaller === "node" ? read.limit : undefined))).rejects.toMatchObject({ name: "file_too_large" });
      expect(h.count("write_chunk")).toBe(0);
      expect(h.count("write")).toBe(0);
    });
  }

  test("a busy upload keeps the draft and shows the retry-later message", async () => {
    const h = await setup();
    await h.run(h.active().open(NOTE));
    setFile(KEY, { text: ["unsaved"] });
    h.active().ops.write = async () => {
      throw new CoveError("rate_limited");
    };
    await h.run(h.active().save(file(), file().version));
    expect(file()).toMatchObject({ text: ["unsaved"], saving: false, saveError: "errors.saveFailed" });
    expect(isDirty(file())).toBe(true);
  });

  test("a multi-chunk document shows progress, can stop between reads and saves in a single commit", async () => {
    const h = await setup();
    const entry = h.wire.hub.state.fs.get(NOTE);
    if (!entry) throw new Error("missing README");
    const text = "x".repeat(SHARED_CONSTANTS.fs_chunk_bytes - 1) + "🧪\r\n";
    h.wire.hub.state.fs.set(NOTE, { ...entry, git: "U", content: text });
    await expect(h.run(h.ops.read(NOTE, undefined, () => false))).rejects.toMatchObject({ name: "cancelled" });
    expect(h.count("read")).toBe(1);
    const progress: number[] = [];
    const read = await h.run(
      h.ops.read(NOTE, undefined, (percent) => {
        progress.push(percent);
        return true;
      }),
    );
    expect(progress).toEqual([99]);
    expect(read.page?.text).toBe(text);
    expect(read.editable).toBe(true);
    expect(read.page?.next).toBeUndefined();
    const saved = text.split("\r\n");
    const hunks = await h.run(h.ops.diff(NOTE, { version: read.version, saved }));
    expect(hunks[0]?.lines).toEqual(["+" + saved[0]]);
    expect(await h.run(h.ops.diff(NOTE, { version: "different", saved }))).toEqual([]);
    await h.run(h.ops.write(NOTE, text + "!", read.version));
    expect(h.count("write_chunk")).toBe(2);
    expect(h.count("write")).toBe(1);
    expect(h.wire.hub.state.fs.get(NOTE)?.content).toBe(text + "!");
    await expect(h.run(h.ops.write(NOTE, text, read.version, 1024 * 1024))).rejects.toMatchObject({ name: "file_too_large" });
    expect(h.count("write_chunk")).toBe(2);
  });

  test("split UTF-8, lazy large reads, version drift and binary downloads with no text conversion", async () => {
    const h = await setup();
    const entry = h.wire.hub.state.fs.get(NOTE);
    if (!entry) throw new Error("missing README");
    const text = "\uFEFF\u6D4B\u8BD5\r\n\u{1f9ea}";
    h.wire.hub.state.fs.set(NOTE, { ...entry, content: text });
    expect((await h.run(h.ops.read(NOTE, 2))).page?.text).toBe(text);
    await h.run(h.active().open(NOTE));
    setFile(KEY, { text: [...file().text, "last"] });
    await h.run(h.active().save(file(), file().version));
    expect(h.wire.hub.state.fs.get(NOTE)?.content).toBe(`${text}\r\nlast`);
    h.wire.hub.state.fs.set(NOTE, { ...entry, content: "x".repeat(SHARED_CONSTANTS.fs_edit_max_bytes + 1) });
    const before = h.count("read");
    const large = await h.run(h.ops.read(NOTE, 8));
    expect(large.editable).toBe(false);
    expect(large.paged).toBe(true);
    expect(large.page?.text).toBe("xxxxxxxx");
    expect(h.count("read")).toBe(before + 1);
    const second = await h.run(large.page!.next!());
    expect(second.text).toBe("xxxxxxxx");
    h.wire.hub.state.fs.set(NOTE, { ...entry, content: "changed" });
    await expect(h.run(second.next!())).rejects.toMatchObject({ name: "file_changed" });
    h.wire.hub.state.fs.set(NOTE, { ...entry, content: "a\0b" });
    const binary = await h.run(h.ops.read(NOTE));
    expect(binary.editable).toBe(false);
    expect(binary.binary?.size).toBe(3);
    expect(binary.page).toBeUndefined();
    if (!binary.binary) throw new Error("expected binary");
    // The copy for the open actions reuses the staging the read made while it lasts, then stages again.
    const staged = await h.run(h.ops.stage(NOTE, binary.binary, 0));
    expect([staged.name, staged.size, staged.source]).toEqual(["README.md", 3, "workspace"]);
    const response = await h.download({ hub_id: staged.hub_id, ref: staged.ref, source: "workspace" });
    if (!response.ok) throw new Error("expected bytes");
    expect([...response.value.bytes]).toEqual([97, 0, 98]);
    expect(h.count("download")).toBe(1);
    await h.run(h.ops.stage(NOTE, binary.binary, Infinity));
    expect(h.count("download")).toBe(2);
    await h.run(h.ops.stage(NOTE, undefined, 0));
    expect(h.count("download")).toBe(3);
  });

  test("a denied folder stays closed and cannot be trashed", async () => {
    const h = await setup();
    const path = `${ROOT}/.ssh`;
    setPanel(KEY, { expanded: [path] });
    await h.wire.settle();
    expect(panelOf(KEY)?.remote?.denied).toContain(path);
    expect(panelOf(KEY)?.expanded).toEqual([]);
    expect(h.paths()).toEqual([ROOT]);
    await h.run(h.active().trash(path));
    expect(h.count("trash")).toBe(0);
  });
});
