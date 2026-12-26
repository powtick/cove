// Live-mode file links and read errors over MockHub with scoped session IDs
// across main checkouts, worktrees, plain folders and multiple domains.
import { afterEach, describe, expect, test } from "bun:test";
import type { Snapshot } from "../../design/fixtures/attention.js";
import { diskOf, type FilesData, read } from "../../design/fixtures/files.js";
import filesJson from "../../design/fixtures/files.json";
import sampleJson from "../../design/fixtures/sample.json";
import { makeT } from "../../design/strings/format.js";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { locationOf } from "../src/renderer/src/data/session-file";
import { scoped } from "../src/renderer/src/data/view";
import { linkedFolder, readLinked } from "../src/renderer/src/files/link-lookup";
import { newPanel, openProblem, panelOf, setPanel, useFiles } from "../src/renderer/src/files/panels";
import { RemotePanels } from "../src/renderer/src/files/remote";
import type { HubBridge, LinkState } from "../src/shared/bridge";
import strings from "../src/shared/strings.json";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const HUB_ID_2 = "hub-two";
const MAIN_SESSION = "0190a8f0-0000-7000-8000-000000000203";
const WORKTREE_SESSION = "0190a8f0-0000-7000-8000-000000000204";
const HARBOR = "/home/dev/code/harbor";
const WORKTREE_ROOT = "/home/dev/code/harbor.worktrees/feat-export-csv";

function makeDomain(hubId: string, name: string) {
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo({ hub_id: hubId, name }));
  return { hubId, wire, bridge };
}

/** Combines one or more per-domain MockBridges into the single HubBridge the renderer consumes. */
function multiBridge(domains: readonly ReturnType<typeof makeDomain>[]): HubBridge {
  const byId = new Map(domains.map((d) => [d.hubId, d.bridge]));
  const frames = new Set<(hubId: string, link: number, bytes: Uint8Array) => void>();
  const states = new Set<(hubId: string, state: LinkState) => void>();
  for (const d of domains) {
    d.bridge.onFrame((_h, link, bytes) => {
      for (const f of frames) f(d.hubId, link, bytes);
    });
    d.bridge.onState((_h, state) => {
      for (const s of states) s(d.hubId, state);
    });
  }
  const bridgeOf = (hubId: string) => {
    const b = byId.get(hubId);
    if (!b) throw new Error(`unknown hub ${hubId}`);
    return b;
  };
  return {
    list: async () => domains.map((d) => ({ ...d.bridge.info, state: d.bridge.state })),
    pair: async () => ({ ok: false as const, error: { name: "unreachable" } }),
    leave: async (hubId) => bridgeOf(hubId).leave(),
    uploadFile: async (input) => bridgeOf(input.hub_id).uploadFile(input),
    uploadPluginFolder: async (input) => bridgeOf(input.hub_id).uploadPluginFolder(),
    saveFile: async (input) => bridgeOf(input.hub_id).saveFile(),
    previewFile: async (input) => bridgeOf(input.hub_id).previewFile(),
    fileApps: async () => null,
    openFile: async (input) => bridgeOf(input.hub_id).openFile(),
    cancelFile: () => undefined,
    downloadFile: async (input) => bridgeOf(input.hub_id).downloadFile(),
    open: (hubId) => bridgeOf(hubId).open(),
    close: (hubId) => bridgeOf(hubId).close(),
    send: (hubId, link, bytes) => bridgeOf(hubId).send(hubId, link, bytes),
    drop: (hubId, link) => bridgeOf(hubId).drop(hubId, link),
    setAddrs: (hubId, addrs) => bridgeOf(hubId).setAddrs(hubId, addrs),
    setPush: (hubId, on, timing) => bridgeOf(hubId).setPush(hubId, on, timing),
    showLocalNotice: (notice) => domains[0]?.bridge.showLocalNotice(notice),
    withdrawLocalNotices: (ids) => domains[0]?.bridge.withdrawLocalNotices(ids),
    closing: (hubId, link, reason) => bridgeOf(hubId).closing(hubId, link, reason),
    onFrame: (handler) => {
      frames.add(handler);
      return () => frames.delete(handler);
    },
    onState: (handler) => {
      states.add(handler);
      return () => states.delete(handler);
    },
  };
}

let cleanup: (() => void) | undefined;
afterEach(() => {
  cleanup?.();
  cleanup = undefined;
  useFiles.setState({ panels: {} });
});

async function setup(secondDomain = false) {
  const first = makeDomain(HUB_ID, "Workshop");
  const domains = secondDomain ? [first, makeDomain(HUB_ID_2, "Laboratory")] : [first];
  const settleAll = async () => {
    for (let i = 0; i < 6; i++) {
      for (const d of domains) await d.wire.settle();
    }
  };
  const runtime = startHubData({
    bridge: multiBridge(domains),
    clock: new StepClock(),
    version: "0.1.0",
    cache: () => memoryBackend(),
  });
  await runtime.refresh();
  await settleAll();
  let serial = 0;
  const ids = { next: () => `link-${++serial}` };
  const panels = new RemotePanels(runtime, ids);
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await settleAll();
    const out = await settled;
    if (!out.ok) throw out.error;
    return out.value;
  };
  const openViaLink = async (key: string, link: string, base?: string, prose = true) => {
    panels.show(key);
    const resolved = await run(panels.resolveLink(key, link, base, prose));
    if (typeof resolved === "string") return { problem: resolved, panel: panelOf(key) };
    const { path, line, anchor, suffix } = resolved;
    const found = resolved.folder || resolved.orFolder ? await run(panels.find(key, resolved)) : undefined;
    if (found === null || typeof found === "string") return { problem: found, panel: panelOf(key) };
    if (found?.kind === "folder") {
      panels.showFolder(key, found);
      await settleAll();
      return { problem: null, resolved, panel: panelOf(key) };
    }
    const loc = locationOf(runtime, key);
    if (!loc) throw new Error(`missing location for ${key}`);
    if (!panelOf(key)?.open) useFiles.setState((s) => ({ panels: { ...s.panels, [key]: newPanel(loc.root, true) } }));
    await settleAll();
    const active = panels.panel(key);
    if (!active) throw new Error(`missing active panel for ${key}`);
    await run(active.open(found?.path ?? path, { at: line, anchor, suffix, found, linked: true }));
    return { problem: null, resolved, panel: panelOf(key) };
  };
  cleanup = () => {
    panels.show(null);
    runtime.stop();
  };
  return { first, second: domains[1], runtime, panels, run, settleAll, openViaLink };
}

describe("live file links and read errors over MockHub", () => {
  test("relative, line-numbered, absolute, home, worktree, plain-folder and second-domain links still open", async () => {
    const h = await setup(true);
    const second = h.second!;
    const mainKey = scoped(HUB_ID, MAIN_SESSION);
    const wtKey = scoped(HUB_ID, WORKTREE_SESSION);
    const secondKey = scoped(HUB_ID_2, MAIN_SESSION);

    // Seed a file inside the worktree root and distinct content on the second domain.
    const readme = h.first.wire.hub.state.fs.get(`${HARBOR}/README.md`)!;
    h.first.wire.hub.state.fs.set(`${WORKTREE_ROOT}/README.md`, { ...readme, path: `${WORKTREE_ROOT}/README.md`, content: "worktree readme" });
    const retry2 = second.wire.hub.state.fs.get(`${HARBOR}/src/retry.ts`)!;
    second.wire.hub.state.fs.set(`${HARBOR}/src/retry.ts`, { ...retry2, content: "from second domain" });

    // `~/…` works even before the file panel has opened and cached `home`.
    const home = await h.openViaLink(mainKey, "~/code/harbor/README.md");
    expect(home.problem).toBeNull();
    expect(home.panel?.error).toBeNull();
    expect(home.panel?.file?.path).toBe(`${HARBOR}/README.md`);
    expect(h.first.wire.methods).toContain("_cove/fs/browse");

    // Relative path, `path:line`, and absolute path on the same scoped session.
    const rel = await h.openViaLink(mainKey, "src/retry.ts");
    expect(rel.panel?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
    expect(rel.panel?.error).toBeNull();

    const atLine = await h.openViaLink(mainKey, "src/retry.ts:2");
    expect(atLine.panel?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
    expect(atLine.panel?.file?.at).toBe(2);

    const abs = await h.openViaLink(mainKey, `${HARBOR}/README.md`);
    expect(abs.panel?.file?.path).toBe(`${HARBOR}/README.md`);

    // Worktree session resolves against its own worktree path.
    const wt = await h.openViaLink(wtKey, "README.md");
    expect(wt.panel?.file?.path).toBe(`${WORKTREE_ROOT}/README.md`);
    expect(wt.panel?.file?.text).toEqual(["worktree readme"]);

    // Second domain opens over its own hub connection with scoped session ID.
    const domain2 = await h.openViaLink(secondKey, "src/retry.ts");
    expect(domain2.panel?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
    expect(domain2.panel?.file?.text).toEqual(["from second domain"]);

    // Plain directory session (without `worktree` field) falls back to `workspaces[workspace.id].path`.
    const sessionRec = h.runtime.store.getState().domains[HUB_ID]!.data.sessions[MAIN_SESSION]!;
    const { worktree: _dropped, ...withoutWorktree } = sessionRec;
    h.runtime.store.setState(({ domains }) => ({
      domains: {
        ...domains,
        [HUB_ID]: {
          ...domains[HUB_ID]!,
          data: { ...domains[HUB_ID]!.data, sessions: { ...domains[HUB_ID]!.data.sessions, [MAIN_SESSION]: withoutWorktree } },
        },
      },
    }));
    expect(locationOf(h.runtime, mainKey)?.root).toBe(HARBOR);
    const plain = await h.openViaLink(mainKey, "src/retry.ts");
    expect(plain.panel?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
  });

  test("not_found, path_denied and general read errors each map to their own sentence", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);

    // Missing file (no file open yet) -> detail.fileNotFound.
    const missing = await h.openViaLink(key, "src/missing.ts");
    expect(missing.problem).toBeNull();
    expect(missing.panel?.file).toBeNull();
    expect(missing.panel?.error).toBe("detail.fileNotFound");

    // A tool row's path is only ever that file: a folder there -> node answers not_found -> detail.fileNotFound.
    for (const path of ["src", "src/"]) {
      const folder = await h.openViaLink(key, path, undefined, false);
      expect(folder.panel).toMatchObject({ file: null, folder: null, expanded: [], error: "detail.fileNotFound" });
    }
    expect((await h.openViaLink(key, "/", undefined, false)).problem).toBe("detail.fileUnavailable");

    // Protected location -> node answers path_denied -> detail.fileDenied.
    const denied = await h.openViaLink(key, "~/.ssh/id_rsa.pub");
    expect(denied.panel?.file).toBeNull();
    expect(denied.panel?.error).toBe("detail.fileDenied");

    // General / unknown error -> detail.fileUnavailable.
    const active = h.panels.panel(key)!;
    const realRead = active.ops.read;
    active.ops.read = async () => {
      throw new CoveError("internal");
    };
    await h.run(active.open(`${HARBOR}/README.md`));
    expect(panelOf(key)?.error).toBe("detail.fileUnavailable");

    // With a file already open, not_found / path_denied still report their specific sentences under the file bar.
    active.ops.read = realRead;
    await h.run(active.open(`${HARBOR}/src/retry.ts`));
    expect(panelOf(key)?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
    expect(panelOf(key)?.error).toBeNull();

    await h.run(active.open(`${HARBOR}/src/missing.ts`));
    expect(panelOf(key)?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
    expect(panelOf(key)?.file?.saveError).toBe("detail.fileNotFound");

    await h.run(active.open("/home/dev/.ssh/id_rsa"));
    expect(panelOf(key)?.file?.saveError).toBe("detail.fileDenied");

    active.ops.read = async () => {
      throw new CoveError("internal");
    };
    await h.run(active.open(`${HARBOR}/README.md`));
    expect(panelOf(key)?.file?.saveError).toBe("detail.fileUnavailable");

    // Reloading the currently open file on a general failure keeps errors.readFailed.
    await h.run(active.open(`${HARBOR}/src/retry.ts`));
    expect(panelOf(key)?.file?.saveError).toBe("errors.readFailed");

    // Deleted worktree (file read and root list both answer not_found) -> detail.fileNotFound.
    const wtKey = scoped(HUB_ID, WORKTREE_SESSION);
    const deletedWt = await h.openViaLink(wtKey, "README.md");
    expect(deletedWt.panel?.file).toBeNull();
    expect(deletedWt.panel?.error).toBe("detail.fileNotFound");
    const wtActive = h.panels.panel(wtKey)!;
    const wtWatch = [...h.first.wire.hub.state.fsWatches.keys()].at(-1)!;
    wtActive.ops.list = async () => {
      throw new CoveError("not_found");
    };
    wtActive.changed(wtWatch);
    await h.settleAll();
    expect(panelOf(wtKey)?.error).toBe("detail.fileNotFound");

    // Translated copy in both languages gives four distinct one-sentence messages.
    for (const table of [strings.en, strings.zh]) {
      const t = makeT(table);
      const sentences = [t("detail.fileNotFound"), t("detail.fileAmbiguous"), t("detail.fileDenied"), t("detail.fileUnavailable")];
      expect(new Set(sentences).size).toBe(4);
      for (const s of sentences) expect(s.length).toBeGreaterThan(0);
    }

    // Sample-disk read errors map through the same helper.
    const filesData: FilesData = filesJson;
    const disk = diskOf(filesData, sampleJson as Snapshot, "mini");
    const sampleMissing = read(disk, `${disk.home}/code/harbor/does-not-exist.ts`);
    const sampleDenied = read(disk, `${disk.home}/.ssh/id_rsa`);
    expect("error" in sampleMissing ? openProblem(sampleMissing.error) : null).toBe("detail.fileNotFound");
    expect("error" in sampleDenied ? openProblem(sampleDenied.error) : null).toBe("detail.fileDenied");
  });

  test("reply links below the session folder fall back once to fs/search, while direct hits and non-reply links do not", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);
    const seed = (path: string, content: string, kind: "file" | "dir" = "file") => {
      const base = h.first.wire.hub.state.fs.get(`${HARBOR}/README.md`)!;
      h.first.wire.hub.state.fs.set(path, { ...base, path, kind, content });
    };
    const searches = () => h.first.wire.requests.filter((r) => r.method === "_cove/fs/search");

    // Seed unique nested file, segment-boundary / case distractors, an outside-root file, and a doc with anchor.
    seed(`${HARBOR}/src/event/domain/x.ts`, "export const x = 1;");
    seed(`${HARBOR}/src/xevent/domain/x.ts`, "export const wrongSegment = 1;");
    seed(`${HARBOR}/src/event/domain/X.ts`, "export const wrongCase = 1;");
    seed(`${WORKTREE_ROOT}/src/event/domain/x.ts`, "export const otherRoot = 1;");
    seed(`${HARBOR}/packages/docs/guide.md`, "# Install\nsteps");

    // Existing path at the session root opens directly without calling fs/search.
    const direct = await h.openViaLink(key, "src/retry.ts");
    expect(direct.panel?.file?.path).toBe(`${HARBOR}/src/retry.ts`);
    expect(searches()).toHaveLength(0);

    // Reply link written from below src/ resolves once via fs/search (query without line, limit 200) and keeps :12.
    const nested = await h.openViaLink(key, "event/domain/x.ts:12");
    expect(nested.panel?.error).toBeNull();
    expect(nested.panel?.file?.path).toBe(`${HARBOR}/src/event/domain/x.ts`);
    expect(nested.panel?.file?.at).toBe(12);
    expect(nested.panel?.file?.text).toEqual(["export const x = 1;"]);
    expect(searches()).toHaveLength(1);
    expect(searches()[0]?.params).toMatchObject({ query: "event/domain/x.ts", limit: 200 });

    // Heading anchor is preserved across the suffix lookup too.
    const heading = await h.openViaLink(key, "docs/guide.md#install");
    expect(heading.panel?.file?.path).toBe(`${HARBOR}/packages/docs/guide.md`);
    expect(heading.panel?.file?.anchor).toBe("install");
    expect(searches()).toHaveLength(2);
    expect(searches()[1]?.params).toMatchObject({ query: "docs/guide.md", limit: 200 });

    // Non-reply links (document link with base, tool-row path, ./ start) never call fs/search.
    const docLink = await h.openViaLink(key, "event/domain/x.ts", `${HARBOR}/docs`);
    expect(docLink.panel?.file?.saveError).toBe("detail.fileNotFound");
    const toolLink = await h.openViaLink(key, "event/domain/x.ts", undefined, false);
    expect(toolLink.panel?.file?.saveError).toBe("detail.fileNotFound");
    const dotSlash = await h.openViaLink(key, "./event/domain/x.ts");
    expect(dotSlash.panel?.file?.saveError).toBe("detail.fileNotFound");
    expect(searches()).toHaveLength(2);

    // Two matching files under the session root -> detail.fileAmbiguous (both with a file open and without one).
    seed(`${HARBOR}/packages/a/event/domain/dup.ts`, "a");
    seed(`${HARBOR}/packages/b/event/domain/dup.ts`, "b");
    const dupWithOpen = await h.openViaLink(key, "event/domain/dup.ts");
    expect(dupWithOpen.panel?.file?.saveError).toBe("detail.fileAmbiguous");
    expect(searches()).toHaveLength(3);

    useFiles.setState((s) => ({ panels: { ...s.panels, [key]: { ...s.panels[key]!, file: null, error: null } } }));
    const dupEmpty = await h.openViaLink(key, "event/domain/dup.ts");
    expect(dupEmpty.panel?.file).toBeNull();
    expect(dupEmpty.panel?.error).toBe("detail.fileAmbiguous");
    expect(searches()).toHaveLength(4);

    // No exact-case whole-segment match -> detail.fileNotFound.
    seed(`${HARBOR}/src/xonly/a.ts`, "wrong segment");
    const noMatch = await h.openViaLink(key, "only/a.ts");
    expect(noMatch.panel?.file).toBeNull();
    expect(noMatch.panel?.error).toBe("detail.fileNotFound");
    expect(searches()).toHaveLength(5);

    // Search failure falls back cleanly to detail.fileNotFound.
    const active = h.panels.panel(key)!;
    active.ops.searchPaths = async () => {
      throw new CoveError("host_unreachable");
    };
    const searchFailed = await h.openViaLink(key, "event/domain/x.ts");
    expect(searchFailed.panel?.file).toBeNull();
    expect(searchFailed.panel?.error).toBe("detail.fileNotFound");
  });

  test("a folder link opens the session's tree down to it, or a tree of its own outside the session folder", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);
    const seed = (path: string, kind: "file" | "dir" = "file") => {
      const base = h.first.wire.hub.state.fs.get(`${HARBOR}/README.md`)!;
      h.first.wire.hub.state.fs.set(path, { ...base, path, kind, content: "x" });
    };
    const listed = () => h.first.wire.requests.filter((r) => r.method === "_cove/fs/list").map((r) => (r.params as { path: string }).path);
    const watched = () => [...h.first.wire.hub.state.fsWatches.values()].map((w) => w.path).sort();
    for (const dir of [`${HARBOR}/src/db`, "/home/dev/shots", "/home/dev/shots/dark"]) seed(dir, "dir");
    for (const file of [`${HARBOR}/src/db/orders.ts`, "/home/dev/shots/a.md", "/home/dev/shots/dark/b.md"]) seed(file);

    // Inside: the session's tree, opened down to it, the cursor on it, “Show Only Changed Files” off.
    const root = await h.openViaLink(key, `${HARBOR}/`);
    expect(listed()).toEqual([HARBOR]);
    expect(root.panel).toMatchObject({ folder: null, cursor: null, expanded: [], error: null });
    setPanel(key, { only: true });
    const inside = await h.openViaLink(key, "src/db/");
    // Once each: the folder itself first, then the one above it that the tree did not have yet.
    expect(listed().slice(1)).toEqual([`${HARBOR}/src/db`, `${HARBOR}/src`]);
    expect(inside.panel).toMatchObject({ folder: null, only: false, cursor: `${HARBOR}/src/db`, reveal: `${HARBOR}/src/db`, expanded: [`${HARBOR}/src`, `${HARBOR}/src/db`], error: null });
    expect(watched()).toEqual([HARBOR, `${HARBOR}/src`, `${HARBOR}/src/db`]);

    // Outside: its own tree; the session's folders are left alone and no parent is listed.
    const before = listed().length;
    const outside = await h.openViaLink(key, "~/shots/");
    expect(listed().slice(before)).toEqual(["/home/dev/shots"]);
    expect(outside.panel?.remote?.folders["/home/dev/shots"]?.map((e) => e.name)).toEqual(["dark", "a.md"]);
    expect(outside.panel).toMatchObject({ folder: "/home/dev/shots", root: HARBOR, cursor: null, file: null, error: null });
    expect(watched()).toEqual(["/home/dev/shots"]);
    expect(listed()).not.toContain("/home/dev");

    // A file from that tree, or a link to one in it, goes back to it; a link to one of the session's goes to the session's.
    await h.run(h.panels.panel(key)!.open("/home/dev/shots/dark/b.md"));
    expect(panelOf(key)?.folder).toBe("/home/dev/shots");
    expect((await h.openViaLink(key, "~/shots/a.md")).panel?.folder).toBe("/home/dev/shots");
    expect((await h.openViaLink(key, "src/retry.ts")).panel?.folder).toBeNull();
    expect(watched()).toEqual([HARBOR, `${HARBOR}/src`, `${HARBOR}/src/db`, `${HARBOR}/src/retry.ts`]);

    // Closed and opened again on it, it is read again.
    setPanel(key, { file: null, folder: "/home/dev/shots" });
    await h.settleAll();
    setPanel(key, { open: false });
    const closed = listed().length;
    setPanel(key, { open: true });
    await h.settleAll();
    expect(listed().slice(closed)).toEqual(["/home/dev/shots"]);
  });

  test("a folder link opens a closed panel on that folder alone, under the path its device lists it by", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);
    const base = h.first.wire.hub.state.fs.get(`${HARBOR}/README.md`)!;
    const seed = (path: string, kind: "file" | "dir") => h.first.wire.hub.state.fs.set(path, { ...base, path, kind, content: "x" });
    seed("/home/dev/shots", "dir");
    seed("/home/dev/shots/a.md", "file");
    const lists = () => h.first.wire.requests.filter((r) => r.method === "_cove/fs/list").length;
    const opened = await h.openViaLink(key, "~/shots/");
    expect(opened.panel).toMatchObject({ open: true, folder: "/home/dev/shots", root: HARBOR });
    expect(lists()).toBe(1);

    // The node lists a folder under its real path when the link goes through a symbolic link (macOS's /tmp).
    const entries = opened.panel!.remote!.folders["/home/dev/shots"]!;
    const ops = { ...h.panels.panel(key)!.ops, list: async () => entries };
    expect((await linkedFolder(ops, "/tmp/link")).path).toBe("/home/dev/shots");
  });

  test("a Markdown link without the separator is tried as a folder once, and folder failures say so", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);
    const ops = () => h.first.wire.methods.filter((m) => /fs\/(read|list|search)$/.test(m)).map((m) => m.slice("_cove/fs/".length));
    await h.openViaLink(key, "README.md");
    const since = async (link: string, base?: string) => {
      const before = ops().length;
      const { panel, problem } = await h.openViaLink(key, link, base);
      return { problem, panel, ops: ops().slice(before) };
    };

    // No file there: missing in every sense, looked up by its ending as before.
    const missing = await since("docs/nothing");
    expect(missing.problem).toBe("detail.fileNotFound");
    expect(missing.ops).toEqual(["read", "list", "search"]);
    // A name with an extension is never tried as a folder; one in a document neither looked up.
    expect((await since("docs/nothing.md")).ops).toEqual(["read", "search"]);
    expect((await since("nothing", `${HARBOR}/docs`)).ops).toEqual(["read", "list"]);
    // A folder link reads no file and is never looked up.
    const gone = await since("docs/nothing/");
    expect(gone.problem).toBe("detail.folderNotFound");
    expect(gone.ops).toEqual(["list"]);
    expect((await since("~/.ssh/")).problem).toBe("detail.folderDenied");
    expect((await since("../outside/")).problem).toBe("detail.folderUnavailable");
    expect((await since("/home/dev/.ssh")).problem).toBe("detail.fileDenied");
  });

  test("a folder that can't be opened leaves the panel as it is, closed or open", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);
    const base = h.first.wire.hub.state.fs.get(`${HARBOR}/README.md`)!;
    h.first.wire.hub.state.fs.set(`${HARBOR}/NOTES`, { ...base, path: `${HARBOR}/NOTES`, content: "a file" });
    const failing = ["docs/nothing/", "docs/nothing", "~/.ssh/", "/home/dev/.ssh"];
    for (const link of failing) {
      expect((await h.openViaLink(key, link)).problem).not.toBeNull();
      expect(panelOf(key)).toBeUndefined();
    }
    await h.openViaLink(key, "README.md");
    const before = panelOf(key);
    for (const link of failing) {
      expect((await h.openViaLink(key, link)).problem).not.toBeNull();
      expect(panelOf(key)).toEqual(before!);
    }
    // Nor does one that is a protected folder and no file.
    const refuse = (name: string) => async () => {
      throw new CoveError(name);
    };
    const ops = { ...h.panels.panel(key)!.ops, read: refuse("not_found"), list: refuse("path_denied") };
    const held = () => true;
    expect(await readLinked(ops, `${HARBOR}/private`, { orFolder: true }, held, held)).toEqual({ kind: "problem", problem: "detail.folderDenied" });
    // A path that may be either and is a file is read once.
    const reads = () => h.first.wire.requests.filter((r) => r.method === "_cove/fs/read").length;
    const count = reads();
    expect((await h.openViaLink(key, "NOTES")).panel?.file).toMatchObject({ path: `${HARBOR}/NOTES`, text: ["a file"] });
    expect(reads()).toBe(count + 1);
  });

  test("a folder that loads late does not replace what was opened after it", async () => {
    const h = await setup(false);
    const key = scoped(HUB_ID, MAIN_SESSION);
    await h.openViaLink(key, "README.md");
    const opening = h.panels.find(key, { path: `${HARBOR}/src`, line: 0, folder: true });
    await h.run(h.panels.panel(key)!.open(`${HARBOR}/src/retry.ts`));
    expect(await h.run(opening)).toBeNull();
    const hidden = h.panels.find(key, { path: `${HARBOR}/src`, line: 0, folder: true });
    h.panels.show(null);
    expect(await h.run(hidden)).toBeNull();
    expect(panelOf(key)).toMatchObject({ folder: null, file: { path: `${HARBOR}/src/retry.ts` } });
  });
});
