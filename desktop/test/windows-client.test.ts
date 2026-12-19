// Live-mode desktop client behavior for sessions running on a Windows node:
// file panel operations, reply file links (every Windows form + suffix fallback),
// @ search, folder browsing, and worktree/session naming + POSIX invariance.

import { afterEach, describe, expect, test } from "bun:test";
import { encodeFrame, FrameDecoder, FrameKind } from "@agent-bridge/wire";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import * as z from "zod";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { browseFoldersOp, browseParent, folderLevel, hubFolders, joinNodePath, parentNodePath, placeFor } from "../src/renderer/src/data/create-ops";
import { startHubData } from "../src/renderer/src/data/hub";
import { locationOf, sessionFiles } from "../src/renderer/src/data/session-file";
import { branchName, scoped, sessionOf, snapshotOf, targetOfWorkspace } from "../src/renderer/src/data/view";
import { changedTree, remoteEntries } from "../src/renderer/src/files/entries";
import { newPanel, panelOf, setFile, useFiles } from "../src/renderer/src/files/panels";
import { RemotePanels } from "../src/renderer/src/files/remote";
import { isPathWithinFor, parentPathFor, pathComparisonKey, samePathFor } from "../src/renderer/src/shared";
import type { HubBridge } from "../src/shared/bridge";
import { HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

const WIN_DEV = "0190a8f0-0000-7000-8000-000000000099";
const WIN_WS = "0190a8f0-0000-7000-8000-000000000199";
const WIN_WT = "0190a8f0-0000-7000-8000-000000000198";
const WIN_SESSION = "0190a8f0-0000-7000-8000-000000000299";
const UNC_SESSION = "0190a8f0-0000-7000-8000-000000000298";
const WIN_KEY = scoped(HUB_ID, WIN_SESSION);
const UNC_KEY = scoped(HUB_ID, UNC_SESSION);

const HOME = "C:\\Users\\mira";
const ROOT = "C:\\Users\\mira\\code\\harbor";
const SRC = `${ROOT}\\src`;
const RETRY = `${SRC}\\retry.ts`;
const README = `${ROOT}\\README.md`;
const DOCS_PDF = `${ROOT}\\docs\\report.pdf`;
const DEEP_JOB = `${ROOT}\\packages\\worker\\queue\\job.ts`;
const HOME_TODO = `${HOME}\\Documents\\todo.md`;
const UNC_ROOT = "\\\\fileserver\\team\\harbor";
const NOW = "2026-12-19T12:00:00.000Z";

const RpcRequest = z.object({
  id: z.union([z.string(), z.number()]),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

interface WinFile {
  path: string;
  kind: "file" | "dir";
  content?: string;
  git?: "M" | "A" | "D" | "U";
  denied?: boolean;
  isRepo?: boolean;
}

class WindowsWire extends MockWire {
  readonly files = new Map<string, WinFile>();
  readonly watches = new Map<string, string>();
  readonly searchQueries: string[] = [];
  readonly #decoder = new FrameDecoder();
  #deliverClient: ((link: number, bytes: Uint8Array) => void) | undefined;
  #watchSeq = 0;

  constructor() {
    super();
    this.#seedHub();
    this.#seedFiles();
  }

  #seedHub(): void {
    const dev = this.hub.state.devices.get(MOCK_DEFAULTS.deviceMiniId);
    const ws = this.hub.state.workspaces.get("0190a8f0-0000-7000-8000-000000000100");
    const sess = this.hub.state.sessions.get("0190a8f0-0000-7000-8000-000000000203");
    if (!dev || !ws || !sess) throw new Error("missing MockHub defaults");
    const winDev = {
      ...dev,
      id: WIN_DEV,
      name: "Windows PC",
      platform: "windows" as const,
      os_version: "Windows 11",
      arch: "x64",
      clients: [],
    };
    this.hub.state.devices.set(WIN_DEV, winDev);
    const worktree = { id: WIN_WT, name: "harbor", path: ROOT, branch: "main", main: true, live_sessions: 1 };
    this.hub.state.workspaces.set(WIN_WS, {
      ...ws,
      id: WIN_WS,
      device: WIN_DEV,
      name: "harbor",
      path: ROOT,
      worktrees_dir: `${HOME}\\.cove\\worktrees\\harbor`,
      worktrees: [worktree],
    });
    const baseWorkspace = sess.session.workspace;
    if (!baseWorkspace) throw new Error("missing MockHub session workspace");
    this.hub.state.sessions.set(WIN_SESSION, {
      ...sess,
      id: WIN_SESSION,
      device: WIN_DEV,
      worktree,
      session: {
        ...sess.session,
        id: WIN_SESSION,
        host: { ...sess.session.host, id: WIN_DEV, name: "Windows PC" },
        title: "Windows retry fix",
        workspace: { ...baseWorkspace, id: WIN_WS, name: "harbor", branch: "main" },
      },
    });
    this.hub.state.sessions.set(UNC_SESSION, {
      ...sess,
      id: UNC_SESSION,
      device: WIN_DEV,
      worktree: { id: "0190a8f0-0000-7000-8000-000000000197", path: UNC_ROOT, branch: "main" },
      session: {
        ...sess.session,
        id: UNC_SESSION,
        host: { ...sess.session.host, id: WIN_DEV, name: "Windows PC" },
        title: "UNC session",
        workspace: { ...baseWorkspace, id: WIN_WS, name: "harbor", branch: "main" },
      },
    });
  }

  #seedFiles(): void {
    const add = (f: WinFile) => this.files.set(pathComparisonKey("windows", f.path), f);
    add({ path: HOME, kind: "dir" });
    add({ path: "D:\\code", kind: "dir" });
    add({ path: `${HOME}\\code`, kind: "dir" });
    add({ path: `${HOME}\\code\\compass`, kind: "dir", isRepo: true });
    add({ path: `${HOME}\\Documents`, kind: "dir" });
    add({ path: HOME_TODO, kind: "file", content: "todo on windows" });
    add({ path: ROOT, kind: "dir", isRepo: true });
    add({ path: SRC, kind: "dir" });
    add({ path: `${ROOT}\\docs`, kind: "dir" });
    add({ path: `${ROOT}\\.ssh`, kind: "dir", denied: true });
    add({ path: `${ROOT}\\packages`, kind: "dir" });
    add({ path: `${ROOT}\\packages\\worker`, kind: "dir" });
    add({ path: `${ROOT}\\packages\\worker\\queue`, kind: "dir" });
    add({ path: README, kind: "file", content: "# Harbor Windows\r\n" });
    add({ path: RETRY, kind: "file", content: "export const tries = 3;\r\n", git: "M" });
    add({ path: `${SRC}\\export.ts`, kind: "file", content: "export const ok = true;\r\n", git: "A" });
    add({ path: DOCS_PDF, kind: "file", content: "%PDF-1.4" });
    add({ path: DEEP_JOB, kind: "file", content: "export const job = 1;\r\n" });
    add({ path: `${HOME}\\code\\other.md`, kind: "file", content: "sibling" });
    add({ path: "\\\\fileserver\\team\\notes.md", kind: "file", content: "unc notes" });
  }

  override attach(deliver: (link: number, bytes: Uint8Array) => void, state: (state: Parameters<MockWire["attach"]>[1] extends (s: infer S) => void ? S : never) => void): void {
    this.#deliverClient = deliver;
    super.attach(deliver, state);
  }

  override transport() {
    const base = super.transport();
    return {
      ...base,
      send: (link: number, bytes: Uint8Array) => {
        const { frames } = this.#decoder.push(bytes);
        for (const frame of frames) {
          if (frame.kind !== FrameKind.Rpc || frame.channel !== 0) {
            base.send(link, encodeFrame(frame.kind, frame.channel, frame.payload));
            continue;
          }
          const parsed = RpcRequest.safeParse(JSON.parse(new TextDecoder().decode(frame.payload)));
          const reply = parsed.success ? this.#handleWinRpc(parsed.data) : null;
          if (reply && parsed.success) {
            this.methods.push(parsed.data.method);
            this.requests.push({ method: parsed.data.method, params: parsed.data.params });
            const encoded = encodeFrame(FrameKind.Rpc, 0, new TextEncoder().encode(JSON.stringify(reply)));
            this.queue.push(() => this.#deliverClient?.(link, encoded));
          } else {
            base.send(link, encodeFrame(frame.kind, frame.channel, frame.payload));
          }
        }
      },
    };
  }

  #find(path: string): WinFile | undefined {
    return this.files.get(pathComparisonKey("windows", path));
  }

  #handleWinRpc(req: z.infer<typeof RpcRequest>): Record<string, unknown> | null {
    const params = req.params ?? {};
    const isWinSession = params.session === WIN_SESSION || params.session === UNC_SESSION;
    const isWinDevice = params.device === WIN_DEV;
    if (!req.method.startsWith("_cove/fs/")) return null;
    if (req.method === "_cove/fs/browse" ? !isWinDevice : req.method === "_cove/fs/unwatch" ? !this.watches.has(String(params.watch)) : !isWinSession) return null;
    const ok = (result: unknown) => ({ jsonrpc: "2.0", id: req.id, result });
    const err = (code: number, name: string, data?: Record<string, unknown>) => ({
      jsonrpc: "2.0",
      id: req.id,
      error: { code, message: name, data: { name, ...(data ?? {}) } },
    });
    const op = req.method.slice("_cove/fs/".length);
    switch (op) {
      case "browse": {
        const dir = typeof params.path === "string" && params.path.length > 0 ? params.path : HOME;
        const items = [...this.files.values()]
          .filter((f) => f.kind === "dir" && samePathFor("windows", parentPathFor("windows", f.path) ?? "", dir))
          .map((f) => ({ name: f.path.slice(f.path.lastIndexOf("\\") + 1), is_repo: !!f.isRepo, ...(samePathFor("windows", f.path, ROOT) ? { workspace: WIN_WS } : {}) }));
        const drives = [{ path: "C:\\", workspace: "ws-drive" }, { path: "D:\\" }];
        return ok({ path: dir, items, ...(params.path === undefined ? { drives } : {}) });
      }
      case "list": {
        const dir = String(params.path);
        const found = this.#find(dir);
        if (found?.denied) return err(-32000, "path_denied");
        const items = [...this.files.values()]
          .filter((f) => samePathFor("windows", parentPathFor("windows", f.path) ?? "", dir))
          .map((f) => ({
            name: f.path.slice(f.path.lastIndexOf("\\") + 1),
            path: f.path,
            kind: f.kind,
            mtime: NOW,
            ...(f.git ? { git: f.git } : {}),
            ...(f.kind === "dir" && [...this.files.values()].some((c) => c.git && isPathWithinFor("windows", c.path, f.path) && !samePathFor("windows", c.path, f.path)) ? { has_changes: true } : {}),
          }));
        return ok({ items });
      }
      case "read": {
        const path = String(params.path);
        const f = this.#find(path);
        if (f?.denied) return err(-32000, "path_denied");
        if (f?.kind !== "file") return err(-32000, "not_found");
        const raw = f.content ?? "";
        return ok({
          content_base64: Buffer.from(raw, "utf8").toString("base64"),
          total_bytes: Buffer.byteLength(raw, "utf8"),
          version: `v-${raw.length}`,
          binary: false,
          editable: isPathWithinFor("windows", path, HOME),
          eof: true,
        });
      }
      case "write": {
        const path = String(params.path);
        const text = String(params.text);
        const existing = this.#find(path);
        if (params.base_version === null && existing) return err(-32000, "file_exists");
        this.files.set(pathComparisonKey("windows", path), { path, kind: "file", content: text, git: existing ? "M" : "A" });
        return ok({ version: `v-${text.length}` });
      }
      case "trash": {
        const path = String(params.path);
        if (!this.files.delete(pathComparisonKey("windows", path))) return err(-32000, "not_found");
        return ok({});
      }
      case "search": {
        // Mirror backend/src/node/fs/search.ts (0a8ffdd72): accepts either separator in Windows queries, case-insensitively.
        const query = String(params.query ?? "");
        this.searchQueries.push(query);
        const needle = query.trim().replace(/\\/g, "/").toLowerCase();
        const items = [...this.files.values()]
          .filter((f) => isPathWithinFor("windows", f.path, ROOT) && !samePathFor("windows", f.path, ROOT))
          .filter((f) => {
            const rel = f.path.slice(ROOT.length + 1).replace(/\\/g, "/");
            return rel.toLowerCase().includes(needle);
          })
          .map((f) => ({ path: f.path, kind: f.kind }));
        return ok({ items });
      }
      case "git_status": {
        const items = [...this.files.values()].filter((f) => f.git).map((f) => ({ path: f.path, status: f.git }));
        return ok({ branch: "main", items });
      }
      case "git_diff":
        return ok({ hunks: [] });
      case "download": {
        const path = String(params.path);
        const f = this.#find(path);
        if (f?.kind !== "file") return err(-32000, "not_found");
        return ok({ download: "dl-win-1", size: Buffer.byteLength(f.content ?? "", "utf8"), mime: "application/pdf", expires_at: "2026-12-19T12:10:00.000Z" });
      }
      case "watch": {
        const watch = `win-watch-${++this.#watchSeq}`;
        this.watches.set(watch, String(params.path));
        return ok({ watch });
      }
      case "unwatch": {
        this.watches.delete(String(params.watch));
        return ok({});
      }
      default:
        return null;
    }
  }
}

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  stop = undefined;
  useFiles.setState({ panels: {} });
});

async function setup() {
  const wire = new WindowsWire();
  const bridge = new MockBridge(wire);
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
  let seq = 0;
  const ids = { next: () => `win-${++seq}` };
  const download: HubBridge["downloadFile"] = async () => ({ ok: true, value: { bytes: new Uint8Array([37, 80, 68, 70]), mime: "application/pdf" } });
  const panels = new RemotePanels(runtime, ids, download);
  const run = async <T>(promise: Promise<T>): Promise<T> => {
    const settled = promise.then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await wire.settle();
    const out = await settled;
    if (!out.ok) throw out.error;
    return out.value;
  };
  stop = () => {
    panels.show(null);
    runtime.stop();
  };
  return { wire, runtime, ids, download, panels, run };
}

describe("Windows node sessions on the desktop client", () => {
  test("locationOf accepts Windows drive and UNC roots on Windows devices and rejects them on POSIX", async () => {
    const h = await setup();
    expect(locationOf(h.runtime, WIN_KEY)).toMatchObject({ device: WIN_DEV, platform: "windows", root: ROOT });
    expect(locationOf(h.runtime, UNC_KEY)).toMatchObject({ device: WIN_DEV, platform: "windows", root: UNC_ROOT });

    // POSIX invariance: a Linux device reporting a Windows-style root is rejected.
    const domain = h.runtime.store.getState().domains[HUB_ID];
    const winDevice = domain?.data.devices[WIN_DEV];
    if (!domain || !winDevice) throw new Error("missing windows device");
    h.runtime.store.setState({
      domains: {
        ...h.runtime.store.getState().domains,
        [HUB_ID]: { ...domain, data: { ...domain.data, devices: { ...domain.data.devices, [WIN_DEV]: { ...winDevice, platform: "linux" } } } },
      },
    });
    expect(locationOf(h.runtime, WIN_KEY)).toBeUndefined();
  });

  test("sessionFiles lists, builds changedTree, sends backslash search queries as typed, and stages basenames", async () => {
    const h = await setup();
    const ops = sessionFiles(h.runtime, WIN_KEY, h.ids, h.download);
    h.panels.show(WIN_KEY);
    useFiles.setState({ panels: { [WIN_KEY]: newPanel(ops.root, true, ops.platform) } });
    await h.wire.settle();

    const tree = panelOf(WIN_KEY)?.remote;
    if (!tree) throw new Error("missing tree");
    expect(tree.home).toBe(HOME);
    expect(remoteEntries(tree, ROOT, undefined, "windows").map((e) => e.name)).toContain("src");

    const changes = changedTree(tree, ROOT, "windows");
    expect(remoteEntries(tree, ROOT, changes, "windows")).toEqual([{ path: SRC, kind: "dir", name: "src", changed: true }]);
    expect(remoteEntries(tree, SRC, changes, "windows").map((e) => [e.name, e.git])).toEqual([
      ["export.ts", "A"],
      ["retry.ts", "M"],
    ]);

    // Typing `@src\retry` sends the query as typed (node fs/search accepts either separator) and displays native `src\retry.ts`.
    expect(await h.run(ops.search("src\\retry"))).toEqual([{ rel: "src\\retry.ts", kind: "file" }]);
    expect(h.wire.searchQueries).toEqual(["src\\retry"]);

    const staged = await h.run(ops.stage(DOCS_PDF, undefined, 0));
    expect(staged.name).toBe("report.pdf");
  });

  test("RemotePanels resolves every Windows link form, suffix fallback, saveCopy, and trash", async () => {
    const h = await setup();
    expect(await h.run(h.panels.resolveLink(WIN_KEY, README))).toEqual({ path: README, line: 0 });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "C:/Users/mira/code/harbor/README.md"))).toEqual({ path: README, line: 0 });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "\\\\fileserver\\team\\notes.md"))).toEqual({ path: "\\\\fileserver\\team\\notes.md", line: 0 });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "src\\retry.ts:12"))).toEqual({ path: RETRY, line: 12, suffix: "src/retry.ts" });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "src/retry.ts:12"))).toEqual({ path: RETRY, line: 12, suffix: "src/retry.ts" });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, ".\\README.md"))).toEqual({ path: README, line: 0 });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "..\\README.md", SRC))).toEqual({ path: README, line: 0 });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "~\\Documents\\todo.md"))).toEqual({ path: HOME_TODO, line: 0 });
    expect(await h.run(h.panels.resolveLink(WIN_KEY, "~/Documents/todo.md"))).toEqual({ path: HOME_TODO, line: 0 });

    const ops = sessionFiles(h.runtime, WIN_KEY, h.ids, h.download);
    h.panels.show(WIN_KEY);
    useFiles.setState({ panels: { [WIN_KEY]: newPanel(ops.root, true, ops.platform) } });
    await h.wire.settle();
    const active = h.panels.panel(WIN_KEY);
    if (!active) throw new Error("missing active panel");

    // Fallback suffix lookup finds `queue\job.ts` nested under `packages\worker`.
    const resolved = await h.run(h.panels.resolveLink(WIN_KEY, "queue\\job.ts:4"));
    expect(resolved).toEqual({ path: `${ROOT}\\queue\\job.ts`, line: 4, suffix: "queue/job.ts" });
    if (typeof resolved === "string") throw new Error("expected link target");
    await h.run(active.open(resolved.path, resolved.line, resolved.anchor, resolved.suffix));
    expect(panelOf(WIN_KEY)?.file?.path).toBe(DEEP_JOB);
    expect(panelOf(WIN_KEY)?.file?.at).toBe(4);

    // Save as copy writes `retry copy.ts` beside `retry.ts` using Windows separators.
    await h.run(active.open(RETRY));
    setFile(WIN_KEY, { text: ["export const tries = 5;", ""] });
    const opened = panelOf(WIN_KEY)?.file;
    if (!opened) throw new Error("missing opened file");
    const copied = await h.run(active.save(opened, null, "copy"));
    expect(copied).toBe(true);
    expect(panelOf(WIN_KEY)?.file?.path).toBe(`${SRC}\\retry copy.ts`);

    // Trash checks home case-insensitively and refreshes the Windows parent folder.
    await h.run(active.trash(`${SRC}\\retry copy.ts`));
    expect(h.wire.files.has(pathComparisonKey("windows", `${SRC}\\retry copy.ts`))).toBe(false);
    // A failed move names the Recycle Bin on Windows.
    await h.run(active.trash(`${SRC}\\retry copy.ts`));
    expect(panelOf(WIN_KEY)?.error).toBe("files.recycleFailed");
  });

  test("Import Project goes from home or drive roots to This PC locally and browses a drive by absolute path", async () => {
    const h = await setup();
    const folders = hubFolders(h.runtime, HUB_ID, WIN_DEV);
    const home = await h.run(folders.browse(undefined));
    const pc = browseParent(home, home);
    if (!pc || typeof pc === "string") throw new Error("missing drive list");
    expect(pc.path).toBeNull();
    expect(pc.items).toEqual([
      { name: "C:\\", path: "C:\\", imported: true, isRepo: false },
      { name: "D:\\", path: "D:\\", imported: false, isRepo: false },
    ]);
    expect(browseParent(pc, home)).toBeNull();
    const drive = await h.run(folders.browse(pc.items[1]?.path));
    expect(drive.drives).toBeUndefined();
    expect(drive.items.map((i) => i.path)).toEqual(["D:\\code"]);
    expect(browseParent(drive, home)).toEqual(pc);
    expect(browseParent({ ...drive, path: "D:\\code" }, home)).toBe("D:\\");
    expect(browseParent({ ...home, path: "c:/users/MIRA/" }, home)).toEqual(pc);
    expect(h.wire.requests.filter((r) => r.method === "_cove/fs/browse").map((r) => r.params)).toEqual([{ device: WIN_DEV }, { device: WIN_DEV, path: "D:\\" }]);
  });

  test("a drive mapped to a subdirectory returns to This PC even after visiting a child", () => {
    const letter = "Z:\\";
    const home = { path: HOME, platform: "windows", items: [], drives: [{ path: letter, imported: false }] };
    const pc = browseParent(home, home);
    if (!pc || typeof pc === "string") throw new Error("missing drive list");
    const resolved = { path: UNC_ROOT, platform: "windows", items: [] };
    const drive = folderLevel(pc, letter, resolved, false);
    expect(browseParent(drive, home)).toEqual(pc);
    const path = `${UNC_ROOT}\\code`;
    const child = folderLevel(drive, path, { ...resolved, path }, false);
    expect(browseParent(child, home)).toBe(UNC_ROOT);
    const back = folderLevel(child, UNC_ROOT, resolved, false);
    expect(back.path).toBe(letter);
    expect(browseParent(back, home)).toEqual(pc);
  });

  test("home stays the top folder without available Windows drives", () => {
    const home = { path: HOME, platform: "windows", items: [] };
    expect(browseParent(home, home)).toBeNull();
    expect(browseParent(home, { ...home, drives: [] })).toBeNull();
    for (const platform of ["macos", "linux"]) {
      const posix = { path: "/home/dev", platform, items: [], drives: [{ path: "C:\\", imported: false }] };
      expect(browseParent(posix, posix)).toBeNull();
    }
  });

  test("browseFoldersOp, node path helpers, and view naming respect device platform", async () => {
    const h = await setup();
    const page = await h.run(browseFoldersOp(h.runtime, HUB_ID, WIN_DEV));
    expect(page.platform).toBe("windows");
    expect(page.path).toBe(HOME);
    expect(page.items.map((i) => [i.name, i.path])).toEqual([
      ["code", `${HOME}\\code`],
      ["Documents", `${HOME}\\Documents`],
    ]);
    expect(joinNodePath("C:\\", "Users", "windows")).toBe("C:\\Users");
    expect(parentNodePath(`${HOME}\\code`, "windows")).toBe(HOME);
    expect(parentNodePath("C:\\", "windows")).toBeNull();
    expect(parentNodePath("/home/dev", "linux")).toBe("/home");

    const detachedWin = { id: "wt-d", name: "wt-1", path: `${HOME}\\.cove\\worktrees\\harbor\\wt-1`, main: false, live_sessions: 0 };
    const detachedPosix = { id: "wt-p", name: "a\\b", path: "/home/dev/work/a\\b", main: false, live_sessions: 0 };
    expect(branchName(detachedWin, "windows")).toBe("wt-1");
    expect(branchName(detachedPosix, "linux")).toBe("a\\b");

    const snap = snapshotOf(h.runtime.store.getState(), NOW, "UTC");
    const winWs = h.runtime.store.getState().domains[HUB_ID]?.data.workspaces[WIN_WS];
    if (!winWs) throw new Error("missing win workspace");
    expect(targetOfWorkspace(HUB_ID, winWs, "windows")).toEqual({ machine: scoped(HUB_ID, WIN_DEV), repo: "harbor", branch: "main", project: WIN_WS });
    expect(placeFor([winWs], WIN_DEV, { machine: scoped(HUB_ID, WIN_DEV), repo: "harbor", branch: "main", project: WIN_WS }, "windows")).toEqual({ worktree: WIN_WT });
    const withDetached = { ...winWs, worktrees: [...winWs.worktrees, detachedWin] };
    expect(placeFor([withDetached], WIN_DEV, { machine: scoped(HUB_ID, WIN_DEV), repo: "harbor", branch: "wt-1", project: WIN_WS }, "windows")).toEqual({ worktree: "wt-d" });
    expect(placeFor([withDetached], WIN_DEV, { machine: scoped(HUB_ID, WIN_DEV), repo: "harbor", branch: "wt-1", project: WIN_WS }, "linux")).toBeNull();
    expect(snap.sessions.find((s) => s.id === WIN_KEY)?.repo).toBe("harbor");
    const winSess = h.runtime.store.getState().domains[HUB_ID]?.data.sessions[WIN_SESSION];
    if (!winSess) throw new Error("missing win session");
    expect(sessionOf(HUB_ID, winSess, [winWs], "windows").branch).toBe("main");
  });
});
