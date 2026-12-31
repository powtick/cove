import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { gunzipSync } from "node:zlib";
import { encodeRpc, request, success } from "@agent-bridge/wire";
import { CONNECT_LINK_PREFIX, COVE_API_VERSION, connectLink } from "@cove/backend/ops";
import { DomainStore } from "../src/main/domains";
import { saveDownload } from "../src/main/files";
import { HubHttpError } from "../src/main/http";
import { Hub } from "../src/main/hub";
import { HUB_CHANNELS, handleHubIpc, handleUpdateIpc, type IpcEvent, type IpcHost, type Opening, UPDATE_CHANNELS } from "../src/main/ipc";
import { PinError } from "../src/main/pin";
import { AppUpdater } from "../src/main/update";
import { CHANNEL } from "../src/shared/bridge";
import { FakeAutoUpdater, FakeClock, FakeNet, FP, fakeNotices, fakeVault, HUB, info, memoryFile, recorder, SECRET } from "./hub-fakes";

const APP = "file:///app/renderer/index.html";
const LINK = connectLink({ hub_id: HUB, addrs: ["a:1"], fingerprint: FP, code: "cvt_code_1" });
const app: IpcEvent = { senderFrame: { url: APP } };
const stranger: IpcEvent = { senderFrame: { url: "https://example.invalid/" } };

/** ipcMain as the window would drive it, and everything that comes back out of the main process. */
function setup(
  chooseFile: (name: string) => Promise<string | undefined> = async () => undefined,
  updates?: AppUpdater,
  opening?: Opening,
  chooseFolder: (start: string | undefined) => Promise<string | undefined> = async () => undefined,
) {
  const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>();
  const ipc: IpcHost = {
    handle: (channel, listener) => handlers.set(channel, listener),
    on: (channel, listener) => handlers.set(channel, listener),
  };
  const net = new FakeNet();
  const rec = recorder();
  const outward: unknown[] = [];
  const store = new DomainStore(memoryFile(), fakeVault());
  const clock = new FakeClock();
  const hub = new Hub({
    ...(updates && { updates }),
    store,
    net,
    clock,
    random: () => 0,
    appVersion: "0.1.0",
    client: () => ({ kind: "desktop", app_version: "0.1.0", device_name: "mac", platform: "macos", os_version: "26.1" }),
    notices: fakeNotices().board,
    emit: {
      state: (hubId, state) => {
        outward.push([hubId, state]);
        rec.state(state);
      },
      frame: (hubId, link, bytes) => {
        outward.push([hubId, link, [...bytes]]);
        rec.frame(link, bytes);
      },
    },
  });
  if (updates) handleUpdateIpc(ipc, updates, (url) => url === APP);
  const previews: string[] = [];
  handleHubIpc(ipc, hub, (url) => url === APP, {
    preview: async (name, write, wanted) => {
      await write("/private/preview");
      if (!wanted()) return false;
      previews.push(name);
      return true;
    },
    chooseFile,
    chooseFolder,
    opening,
  });
  /** Calls a channel the way the window would, keeping whatever it returns. */
  const call = async (channel: string, event: IpcEvent, ...args: unknown[]) => {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`no handler for ${channel}`);
    const result = await handler(event, ...args);
    outward.push(result);
    return result;
  };
  return { handlers, net, rec, outward, store, call, previews, clock, hub };
}

describe("hub IPC", () => {
  test("only the allowlisted channels are handled, and preload uses exactly those plus the ones it listens on", () => {
    const { handlers } = setup();
    expect([...handlers.keys()].sort()).toEqual([...HUB_CHANNELS].sort());
    const preload = readFileSync(join(import.meta.dirname, "../src/preload/index.ts"), "utf8");
    const used = new Set([...preload.matchAll(/CHANNEL\.(hub\w+)/g)].map((m) => CHANNEL[m[1] as keyof typeof CHANNEL]));
    expect([...used].sort()).toEqual([...HUB_CHANNELS, CHANNEL.hubFrame, CHANNEL.hubState, CHANNEL.hubUploadProgress, CHANNEL.hubFileProgress].sort());
  });

  test("a page that is not the app's gets nothing", async () => {
    const { call, net } = setup();
    await expect(call(CHANNEL.hubList, stranger)).rejects.toThrow("refused");
    await expect(call(CHANNEL.hubList, { senderFrame: { url: APP, parent: { url: APP } } })).rejects.toThrow("refused");
    await expect(call(CHANNEL.hubPair, { senderFrame: null }, LINK)).rejects.toThrow("refused");
    await expect(call(CHANNEL.hubList, { senderFrame: { url: APP, detached: true } })).rejects.toThrow("refused");
    await call(CHANNEL.hubOpen, stranger, HUB);
    expect(net.calls).toEqual([]);
  });

  test("input that does not parse is refused before it reaches the hub", async () => {
    const { call, net } = setup();
    expect(await call(CHANNEL.hubPair, app, { link: LINK })).toEqual({ ok: false, error: { name: "bad_input" } });
    expect(await call(CHANNEL.hubPair, app, "")).toEqual({ ok: false, error: { name: "bad_input" } });
    expect(await call(CHANNEL.hubPair, app, connectLink({ hub_id: HUB, addrs: ["a:1"], fingerprint: "short", code: "c" }))).toEqual({
      ok: false,
      error: { name: "link_invalid" },
    });
    expect(await call(CHANNEL.hubPair, app, connectLink({ hub_id: HUB, addrs: ["no-port"], fingerprint: FP, code: "c" }))).toEqual({
      ok: false,
      error: { name: "link_invalid" },
    });
    expect(await call(CHANNEL.hubPair, app, connectLink({ hub_id: HUB, addrs: ["a:1"], fingerprint: FP }))).toEqual({ ok: false, error: { name: "link_invalid" } });
    expect(await call(CHANNEL.hubPair, app, `${CONNECT_LINK_PREFIX}v=2&hub=${HUB}`)).toEqual({ ok: false, error: { name: "link_newer" } });
    expect(await call(CHANNEL.hubUploadFile, app, { hub_id: HUB, name: "", mime: "text/plain", bytes: new Uint8Array([1]) })).toEqual({ ok: false, error: { name: "bad_input" } });
    expect(await call(CHANNEL.hubUploadFile, app, { hub_id: HUB, name: "a.txt", mime: "text/plain", bytes: "not bytes" })).toEqual({ ok: false, error: { name: "bad_input" } });
    expect(await call(CHANNEL.hubDownloadFile, app, { hub_id: HUB, ref: "" })).toEqual({ ok: false, error: { name: "bad_input" } });
    await call(CHANNEL.hubSend, app, HUB, 1, "not bytes");
    expect(net.calls).toEqual([]);
  });

  test("only the app can request a workspace save, and only the native dialog picks the destination", async () => {
    const names: string[] = [];
    const { call, net } = setup(async (name) => {
      names.push(name);
      return names.length === 1 ? undefined : "/chosen/by/user";
    });
    const input = { hub_id: HUB, ref: "slot", source: "workspace", name: "archive.zip", size: 3, path: "/ignored" };
    await expect(call(CHANNEL.hubSaveFile, stranger, input)).rejects.toThrow("refused");
    await call(CHANNEL.hubPair, app, LINK);
    for (const name of ["../unsafe", "/a", "..", "."]) expect(await call(CHANNEL.hubSaveFile, app, { ...input, name })).toMatchObject({ ok: false });
    expect(names).toEqual([]);
    expect(await call(CHANNEL.hubSaveFile, app, input)).toEqual({ ok: true, value: false });
    expect(net.calls.some((s) => s.startsWith("workspace"))).toBe(false);
    expect(await call(CHANNEL.hubSaveFile, app, input)).toEqual({ ok: true, value: true });
    expect(names).toEqual(["archive.zip", "archive.zip"]);
    expect(net.calls.at(-1)).toBe(`workspace a:1 ${SECRET} slot`);
  });

  test("a plugin's folder is one the person picked, read again in the same run without asking", async () => {
    const root = await mkdtemp(join(tmpdir(), "cove-plugin-folder-"));
    try {
      await writeFile(join(root, "cove-plugin.json"), "{}");
      const asked: (string | undefined)[] = [];
      const picks = [undefined, root, "/nowhere/at-all"];
      const { net, call } = setup(undefined, undefined, undefined, async (start) => {
        asked.push(start);
        return picks.shift();
      });
      await call(CHANNEL.hubPair, app, LINK);
      const uploads: { name: string; bytes: Uint8Array }[] = [];
      net.uploadFile = async (_target, _credential, input) => {
        uploads.push(input);
        return { ref: "package-1", kind: "file", mime: input.mime, size: input.bytes.byteLength, name: input.name };
      };
      const upload = (folder?: string) => call(CHANNEL.hubUploadPluginFolder, app, { hub_id: HUB, ...(folder !== undefined && { folder }) });
      expect(await upload()).toEqual({ ok: true, value: null });
      expect(await upload()).toEqual({ ok: true, value: { ref: "package-1", folder: root } });
      expect(gunzipSync(uploads[0]?.bytes ?? new Uint8Array()).toString("utf8", 0, 16)).toBe("cove-plugin.json");
      expect(await upload(root)).toMatchObject({ ok: true, value: { folder: root } });
      expect(asked).toEqual([undefined, undefined]);
      // A folder the window names by itself only says where the panel starts.
      expect(await upload("/Users/me/.ssh")).toEqual({ ok: false, error: { name: "folder_unreadable" } });
      expect(asked.at(-1)).toBe("/Users/me/.ssh");
      expect(uploads).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("opening in another app goes through the opener only, an HTML file after its warning", async () => {
    const asked: string[] = [];
    const opened: [string, string | null][] = [];
    let confirm = false;
    const opening: Opening = {
      apps: async (name) => ({ kind: name, icon: null, default: null, others: [] }),
      open: async (name, app, write) => {
        await write("/private/copy");
        opened.push([name, app]);
        return true;
      },
      confirmPage: async (name) => {
        asked.push(name);
        return confirm;
      },
    };
    const { call, net } = setup(undefined, undefined, opening);
    const input = { hub_id: HUB, ref: "ref-1", name: "report.pdf", size: 3, app: null };
    await expect(call(CHANNEL.hubOpenFile, stranger, input)).rejects.toThrow("refused");
    await expect(call(CHANNEL.hubFileApps, stranger, "report.pdf")).rejects.toThrow("refused");
    expect(await call(CHANNEL.hubFileApps, app, "report.pdf")).toEqual({ kind: "report.pdf", icon: null, default: null, others: [] });
    expect(await call(CHANNEL.hubFileApps, app, "")).toBeNull();
    await call(CHANNEL.hubPair, app, LINK);
    for (const bad of [
      { ...input, name: "../x.pdf" },
      { ...input, size: -1 },
      { ...input, app: "" },
      { ...input, task: "not-a-uuid" },
    ])
      expect(await call(CHANNEL.hubOpenFile, app, bad)).toEqual({ ok: false, error: { name: "bad_input" } });
    expect(await call(CHANNEL.hubOpenFile, app, input)).toEqual({ ok: true, value: true });
    expect(net.calls.at(-1)).toBe(`download a:1 ${SECRET} ref-1`);
    const page = { ...input, name: "site.html", app: "/Applications/Browser.app" };
    expect(await call(CHANNEL.hubOpenFile, app, page)).toEqual({ ok: true, value: false });
    expect(await call(CHANNEL.hubOpenFile, app, { ...input, name: "chart.SVG" })).toEqual({ ok: true, value: false });
    confirm = true;
    expect(await call(CHANNEL.hubOpenFile, app, page)).toEqual({ ok: true, value: true });
    expect(asked).toEqual(["site.html", "chart.SVG", "site.html"]);
    expect(opened).toEqual([
      ["report.pdf", null],
      ["site.html", "/Applications/Browser.app"],
    ]);
  });

  test("a stop that arrives early, mid-way or after the copy arrived means nothing opens", async () => {
    const opened: string[] = [];
    let stopNow: (() => Promise<unknown>) | undefined;
    const opening: Opening = {
      apps: async () => null,
      open: async (name, _app, write, wanted) => {
        await write("/private/copy");
        await stopNow?.();
        if (!wanted()) return false;
        opened.push(name);
        return true;
      },
      confirmPage: async () => true,
    };
    const { call, net } = setup(undefined, undefined, opening);
    await call(CHANNEL.hubPair, app, LINK);
    const early = crypto.randomUUID();
    await call(CHANNEL.hubFileCancel, app, early);
    const input = { hub_id: HUB, ref: "ref-1", name: "report.pdf", size: 3, app: null };
    const downloads = () => net.calls.filter((c) => c.startsWith("download")).length;
    const before = downloads();
    expect(await call(CHANNEL.hubOpenFile, app, { ...input, task: early })).toEqual({ ok: true, value: false });
    expect(downloads()).toBe(before);
    const late = crypto.randomUUID();
    stopNow = () => call(CHANNEL.hubFileCancel, app, late);
    expect(await call(CHANNEL.hubOpenFile, app, { ...input, task: late })).toEqual({ ok: true, value: false });
    expect(downloads()).toBe(before + 1);
    stopNow = undefined;
    expect(await call(CHANNEL.hubOpenFile, app, { ...input, task: crypto.randomUUID() })).toEqual({ ok: true, value: true });
    expect(opened).toEqual(["report.pdf"]);
    const look = crypto.randomUUID();
    await call(CHANNEL.hubFileCancel, app, look);
    expect(await call(CHANNEL.hubPreviewFile, app, { ...input, task: look })).toEqual({ ok: true, value: false });
  });

  test("without an opener nothing is opened and no apps are listed", async () => {
    const { call, net } = setup();
    await call(CHANNEL.hubPair, app, LINK);
    expect(await call(CHANNEL.hubFileApps, app, "report.pdf")).toBeNull();
    expect(await call(CHANNEL.hubOpenFile, app, { hub_id: HUB, ref: "ref-1", name: "report.pdf", size: 3, app: null })).toEqual({ ok: true, value: false });
    expect(net.calls.some((c) => c.startsWith("download"))).toBe(false);
  });

  test("a copy whose size its message didn't say is checked against the answer's length instead", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cove-save-"));
    const answer = (chunks: string[], length?: string) => Object.assign(Readable.from(chunks.map((c) => Buffer.from(c))), { headers: length === undefined ? {} : { "content-length": length } });
    try {
      await saveDownload(answer(["abc"]), { path: join(dir, "unknown.bin"), size: 0 });
      expect(await readFile(join(dir, "unknown.bin"), "utf8")).toBe("abc");
      await saveDownload(answer(["abcd"], "4"), { path: join(dir, "header.bin"), size: 0 });
      await expect(saveDownload(answer(["ab"], "4"), { path: join(dir, "short.bin"), size: 0 })).rejects.toThrow();
      await expect(saveDownload(answer(["abcd"], "4"), { path: join(dir, "disagree.bin"), size: 5 })).rejects.toThrow();
      expect((await readdir(dir)).sort()).toEqual(["header.bin", "unknown.bin"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a workspace download only replaces the chosen file after every byte arrives", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cove-save-"));
    try {
      const path = join(dir, "archive.zip");
      await writeFile(path, "previous");
      await expect(saveDownload(Readable.from([Buffer.from("short")]), { path, size: 6 })).rejects.toThrow();
      expect(await readFile(path, "utf8")).toBe("previous");
      await saveDownload(Readable.from([Buffer.from("abc"), Buffer.from("def")]), { path, size: 6 });
      expect(await readFile(path, "utf8")).toBe("abcdef");
      expect(await readdir(dir)).toEqual(["archive.zip"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("Quick Look previews only a streamed copy from a joined domain", async () => {
    const { call, previews, net } = setup();
    const input = { hub_id: HUB, ref: "ref-1", name: "report.csv", size: 3 };
    await expect(call(CHANNEL.hubPreviewFile, stranger, input)).rejects.toThrow("refused");
    expect(await call(CHANNEL.hubPreviewFile, app, input)).toMatchObject({ ok: false });
    await call(CHANNEL.hubPair, app, LINK);
    expect(await call(CHANNEL.hubPreviewFile, app, { ...input, ref: "" })).toMatchObject({ ok: false });
    expect(await call(CHANNEL.hubPreviewFile, app, input)).toEqual({ ok: true, value: true });
    expect(previews).toEqual(["report.csv"]);
    expect(await call(CHANNEL.hubPreviewFile, app, { ...input, size: undefined })).toMatchObject({ ok: false });
    expect(await call(CHANNEL.hubPreviewFile, app, { ...input, source: "workspace", ref: ".." })).toMatchObject({ ok: false });
    expect(await call(CHANNEL.hubPreviewFile, app, { ...input, source: "workspace", ref: "slot" })).toEqual({ ok: true, value: true });
    expect(net.calls.at(-1)).toBe(`workspace a:1 ${SECRET} slot`);
  });

  test("pair, connect, exchange bytes, upload/download files, leave: no credential ever comes back out", async () => {
    const { call, net, rec, outward, store } = setup();
    const paired = await call(CHANNEL.hubPair, app, LINK);
    expect(paired).toEqual({
      ok: true,
      value: { domain: { hub_id: HUB, name: "Studio", addrs: ["a:1"], fingerprint: FP, signed_in: true, credential_unreadable: false } },
    });
    expect(store.credential(HUB)).toBe(SECRET);
    await rec.changed.until(() => rec.last() === "connected");
    expect(net.calls.slice(0, 2)).toEqual(["info a:1", "pair a:1 cvt_code_1"]);
    expect(net.calls.at(-1)).toBe(`open a:1 ${SECRET}`);

    const offsets: unknown[][] = [];
    const frame = { url: APP, send: (...args: unknown[]) => offsets.push(args) };
    const uploadId = "0190a8f0-0000-7000-8000-000000000205";
    const uploaded = await call(CHANNEL.hubUploadFile, { senderFrame: frame }, { upload_id: uploadId, hub_id: HUB, name: "pic.png", mime: "image/png", bytes: Uint8Array.from([137, 80, 78, 71]) });
    expect(offsets).toEqual([[CHANNEL.hubUploadProgress, uploadId, 2]]);
    expect(uploaded).toEqual({ ok: true, value: { ref: "ref-1", kind: "image", mime: "image/png", size: 4, name: "pic.png" } });
    expect(net.calls.at(-1)).toBe(`upload a:1 ${SECRET} pic.png`);
    const downloaded = await call(CHANNEL.hubDownloadFile, app, { hub_id: HUB, ref: "ref-1" });
    expect(downloaded).toEqual({ ok: true, value: { bytes: Uint8Array.from([1, 2, 3]), mime: "application/octet-stream" } });
    expect(net.calls.at(-1)).toBe(`download a:1 ${SECRET} ref-1`);

    net.links[0]?.deliver([5, 6]);
    await call(CHANNEL.hubSend, app, HUB, 1, Uint8Array.from([7]));
    expect(net.links[0]?.sent).toEqual([[7]]);
    expect(await call(CHANNEL.hubList, app)).toEqual([
      { hub_id: HUB, name: "Studio", addrs: ["a:1"], fingerprint: FP, signed_in: true, credential_unreadable: false, state: { kind: "connected", link: 1, addr: "a:1" } },
    ]);

    // A drop with arguments out of shape is ignored; one for the link closes it, and main backs off to reconnect.
    await call(CHANNEL.hubDrop, app, HUB, "1");
    expect(rec.last()).toBe("connected");
    await call(CHANNEL.hubDrop, app, HUB, 1);
    expect(rec.last()).toBe("waiting");

    await call(CHANNEL.hubAddrs, app, HUB, ["b:2"]);
    expect(store.get(HUB)?.addrs).toEqual(["b:2"]);
    expect(await call(CHANNEL.hubLeave, app, HUB)).toEqual({ ok: true, value: { revoked: true } });
    expect(net.calls.at(-1)).toBe(`logout b:2 ${SECRET}`);
    expect(store.list()).toEqual([]);

    expect(outward.length).toBeGreaterThan(8);
    expect(JSON.stringify(outward)).not.toContain(SECRET);
  });

  test("race just the probes, then pair, transfer and leave on the connection's address without trying another", async () => {
    const { call, net, rec, store } = setup();
    const stalled = Promise.withResolvers<ReturnType<typeof info>>();
    const addrs = ["lan:1", "bad:1", "other:1", "vpn:1", "vpn:1"];
    net.infoAnswer = (addr) => {
      if (addr === "lan:1") return stalled.promise;
      if (addr === "bad:1") return new PinError("wrong key");
      if (addr === "other:1") return info({ hub_id: "wrong" });
      return info();
    };
    const link = connectLink({ hub_id: HUB, addrs, fingerprint: FP, code: "cvt_code_1" });
    expect(await call(CHANNEL.hubPair, app, link)).toMatchObject({ ok: true });
    await rec.changed.until(() => rec.last() === "connected");
    expect(net.calls.slice(0, 6)).toEqual(["info lan:1", "info bad:1", "info other:1", "info vpn:1", "pair vpn:1 cvt_code_1", "info vpn:1"]);
    expect(store.get(HUB)?.addrs).toEqual([...new Set(addrs)]);
    expect(net.probes[0]?.signal?.aborted).toBe(true);
    const tried = net.probes.length;
    const file = { upload_id: "0190a8f0-0000-7000-8000-000000000205", hub_id: HUB, name: "f", mime: "text/plain", bytes: Uint8Array.of(1, 2) };
    expect(await call(CHANNEL.hubUploadFile, app, file)).toMatchObject({ ok: true });
    expect(await call(CHANNEL.hubDownloadFile, app, { hub_id: HUB, ref: "ref-1" })).toMatchObject({ ok: true });
    expect(await call(CHANNEL.hubLeave, app, HUB)).toEqual({ ok: true, value: { revoked: true } });
    expect(net.probes).toHaveLength(tried);
    stalled.resolve(info());
    expect(net.probes.filter((p) => p.addr === "lan:1").every((p) => p.signal?.aborted)).toBe(true);
    expect(net.calls.filter((c) => !c.startsWith("info "))).toEqual([
      "pair vpn:1 cvt_code_1",
      `open vpn:1 ${SECRET}`,
      `upload vpn:1 ${SECRET} f`,
      `download vpn:1 ${SECRET} ref-1`,
      `logout vpn:1 ${SECRET}`,
    ]);
  });

  test("a lost write response never causes a second exchange, upload or logout on another address", async () => {
    const { call, net, store } = setup();
    const entry = { hub_id: HUB, addrs: ["a:1", "b:1"], fingerprint: FP };
    net.pairAnswer = () => new Error("lost response");
    expect(await call(CHANNEL.hubPair, app, connectLink({ ...entry, code: "cvt_code_1" }))).toEqual({ ok: false, error: { name: "unreachable" } });
    expect(net.calls.filter((c) => c.startsWith("pair "))).toHaveLength(1);
    store.add({ ...entry, name: "Studio" });
    await store.saveCredential(HUB, SECRET, { client_id: "client-1" });
    const written: string[] = [];
    net.uploadFile = async ({ addr }) => {
      written.push(`upload ${addr}`);
      throw new Error("lost response");
    };
    net.logout = async ({ addr }) => {
      written.push(`logout ${addr}`);
      throw new Error("lost response");
    };
    const file = { upload_id: "0190a8f0-0000-7000-8000-000000000205", hub_id: HUB, name: "f", mime: "text/plain", bytes: Uint8Array.of(1, 2) };
    expect(await call(CHANNEL.hubUploadFile, app, file)).toEqual({ ok: false, error: { name: "unreachable" } });
    expect(await call(CHANNEL.hubLeave, app, HUB)).toEqual({ ok: true, value: { revoked: false } });
    expect(written).toEqual(["upload a:1", "logout a:1"]);
  });

  test("a link that fails says why; nothing is kept until pairing succeeds", async () => {
    const { call, net, store } = setup();
    const cases: [Partial<ReturnType<typeof info>>, unknown][] = [
      [{ hub_id: "someone-else" }, { name: "wrong_hub" }],
      [{ min_client: { desktop: "0.4.0", ios: "0.1.0" } }, { name: "client_outdated", data: { min_version: "0.4.0" } }],
      [{ api: { min: COVE_API_VERSION + 1, max: COVE_API_VERSION + 2 } }, { name: "client_outdated", data: { min_version: "0.1.0" } }],
      [
        { api: { min: 0, max: 0 }, hub_version: "0.0.9" },
        { name: "hub_outdated", data: { hub_version: "0.0.9" } },
      ],
      [{ setup_done: false }, { name: "setup_not_done" }],
    ];
    for (const [overrides, error] of cases) {
      net.infoAnswer = () => info(overrides);
      expect(await call(CHANNEL.hubPair, app, LINK)).toEqual({ ok: false, error });
    }
    net.infoAnswer = () => new Error("ECONNREFUSED");
    expect(await call(CHANNEL.hubPair, app, LINK)).toEqual({ ok: false, error: { name: "unreachable" } });
    expect(store.list()).toEqual([]);
  });

  test("a code the hub refuses, or a rate limit, comes back with its name and fields", async () => {
    const { call, net, store } = setup();
    net.pairAnswer = () => new HubHttpError(400, "code_invalid");
    expect(await call(CHANNEL.hubPair, app, LINK)).toEqual({ ok: false, error: { name: "code_invalid", status: 400, data: {} } });
    net.pairAnswer = () => new HubHttpError(429, "rate_limited", { retry_after_s: 30 });
    expect(await call(CHANNEL.hubPair, app, LINK)).toEqual({ ok: false, error: { name: "rate_limited", status: 429, data: { retry_after_s: 30 } } });
    expect(store.list()).toEqual([]);
  });
});

test("update IPC only accepts its own page and typed commands, never a renderer-supplied URL or path", () => {
  const handlers = new Map<string, (event: IpcEvent, ...args: unknown[]) => unknown>();
  const actions: string[] = [];
  const state = { kind: "none", required: false } as const;
  handleUpdateIpc(
    {
      handle: (name, handler) => handlers.set(name, handler),
      on: () => {
        throw new Error("unexpected channel");
      },
    },
    {
      state,
      check: async () => state,
      start: async (id) => {
        actions.push(id ?? "start");
      },
      install: () => actions.push("install"),
      dismissPairing: () => actions.push("dismiss"),
    },
    (url) => url === APP,
  );
  expect([...handlers.keys()].sort()).toEqual([...UPDATE_CHANNELS].sort());
  const preload = readFileSync(join(import.meta.dirname, "../src/preload/index.ts"), "utf8");
  const used = new Set([...preload.matchAll(/CHANNEL\.(update\w+)/g)].map((m) => CHANNEL[m[1] as keyof typeof CHANNEL]));
  expect([...used].sort()).toEqual([...UPDATE_CHANNELS].sort());
  const bad = { ok: false, error: { name: "bad_input" } };
  for (const [channel, invoke] of handlers) {
    expect(() => invoke(stranger)).toThrow("refused");
    expect(() => invoke({ senderFrame: { url: APP, detached: true } })).toThrow("refused");
    expect(invoke(app, { url: "https://other", path: "/tmp/untrusted" })).toEqual(bad);
    expect(invoke(app, HUB, "extra")).toEqual(bad);
    if (channel !== CHANNEL.updateStart) expect(invoke(app, HUB)).toEqual(bad);
  }
  expect(actions).toEqual([]);
  expect(handlers.get(CHANNEL.updateState)?.(app)).toEqual(state);
  handlers.get(CHANNEL.updateStart)?.(app, HUB);
  handlers.get(CHANNEL.updateInstall)?.(app);
  handlers.get(CHANNEL.updateDismissPairing)?.(app);
  expect(actions).toEqual([HUB, "install", "dismiss"]);
});

function pairingFixture() {
  const updates = new AppUpdater({
    clock: new FakeClock(),
    enabled: true,
    installed: "0.1.0",
    userData: "unused",
    executable: "unused",
    native: new FakeAutoUpdater(),
    emit: () => undefined,
  });
  const desktop = { version: "0.2.0", size: 8, target: "macos-arm64", sha256: "0".repeat(64) } as const;
  const outdated = info({ min_client: { desktop: "0.2.0", ios: "0.1.0" }, latest_client: { desktop } });
  return { ...setup(undefined, updates), updates, outdated };
}

test("an outdated pairing probe offers a verified update until dismissal, without exchanging the code", async () => {
  const { call, net, store, outdated } = pairingFixture();
  const none = { kind: "none", required: false };
  net.infoAnswer = () => outdated;
  expect(await call(CHANNEL.hubPair, app, LINK)).toMatchObject({ ok: false, error: { name: "client_outdated" } });
  expect(await call(CHANNEL.updateState, app)).toEqual({ kind: "available", version: "0.2.0", required: true });
  expect(net.calls).toEqual(["info a:1"]);
  expect(store.get(HUB)).toBeUndefined();
  await call(CHANNEL.updateDismissPairing, app);
  expect(await call(CHANNEL.updateState, app)).toEqual(none);
  net.infoAnswer = () => info({ ...outdated, hub_id: "somewhere-else" });
  expect(await call(CHANNEL.hubPair, app, LINK)).toMatchObject({ ok: false, error: { name: "wrong_hub" } });
  expect(await call(CHANNEL.updateState, app)).toEqual(none);
});

test("a late pairing probe cannot restore a dismissed version page", async () => {
  const { call, net, outdated, updates } = pairingFixture();
  const pending = Promise.withResolvers<typeof outdated>();
  net.infoAnswer = () => pending.promise;
  const pair = call(CHANNEL.hubPair, app, LINK);
  await net.changed.until(() => net.calls.length === 1);
  await call(CHANNEL.updateDismissPairing, app);
  pending.resolve(outdated);
  expect(await pair).toMatchObject({ ok: false, error: { name: "client_outdated" } });
  expect(updates.state).toEqual({ kind: "none", required: false });
});

test("a successful pair clears any remaining probe and preserves the joined domain's offer", async () => {
  const { call, net, outdated, updates } = pairingFixture();
  net.infoAnswer = () => info({ ...outdated, min_client: info().min_client });
  const paired = net.pairAnswer;
  net.pairAnswer = (addr, body) => {
    updates.beginPairing()({ addr, fingerprint: FP }, info({ ...outdated, hub_id: "other" }));
    return paired(addr, body);
  };
  expect(await call(CHANNEL.hubPair, app, LINK)).toMatchObject({ ok: true });
  expect(updates.state).toEqual({ kind: "available", version: "0.2.0", required: false });
});

test("a rejected pairing code does not retain the unjoined hub as an update source", async () => {
  const { call, net, outdated, updates } = pairingFixture();
  net.infoAnswer = () => info({ ...outdated, min_client: info().min_client });
  net.pairAnswer = () => new HubHttpError(401, "code_invalid");
  expect(await call(CHANNEL.hubPair, app, LINK)).toMatchObject({ ok: false, error: { name: "code_invalid" } });
  expect(updates.state).toEqual({ kind: "none", required: false });
});

test("a relay learned after pairing drains both transfers and a prompt, ignoring a pending read", async () => {
  const { net, rec, clock, call, store } = setup();
  const checked = Promise.withResolvers<void>();
  Object.assign(net, {
    health: async ({ addr, fingerprint, signal }: { addr: string; fingerprint: string; signal: AbortSignal }) => {
      expect([addr, fingerprint]).toEqual(["lan:1", FP]);
      signal.addEventListener("abort", () => checked.resolve());
    },
  });
  await call(CHANNEL.hubPair, app, LINK);
  await call(CHANNEL.hubOpen, app, HUB);
  await rec.changed.until(() => rec.last() === "connected");
  await call(CHANNEL.hubAddrs, app, HUB, ["lan:1", "a:1"], "a:1");
  await call(CHANNEL.hubAddrs, app, HUB, ["127.0.0.1:47600"]);
  expect(store.get(HUB)?.relay_addr).toBe("a:1");
  const up = Promise.withResolvers<void>(),
    down = Promise.withResolvers<void>();
  const upload = net.uploadFile.bind(net),
    download = net.downloadFile.bind(net);
  net.uploadFile = async (...args) => {
    await up.promise;
    return upload(...args);
  };
  net.downloadFile = async (...args) => {
    await down.promise;
    return download(...args);
  };
  const sending = call(CHANNEL.hubUploadFile, app, { hub_id: HUB, name: "a.txt", mime: "text/plain", bytes: Uint8Array.of(1) });
  const receiving = call(CHANNEL.hubDownloadFile, app, { hub_id: HUB, ref: "ref-1" });
  const old = net.links[0];
  await call(CHANNEL.hubSend, app, HUB, 1, encodeRpc(request(1, "session/prompt")));
  await call(CHANNEL.hubSend, app, HUB, 1, encodeRpc(request(2, "session/history")));
  clock.next();
  clock.next();
  await checked.promise;
  expect(old?.closed).toBeUndefined();
  up.resolve();
  expect(await sending).toMatchObject({ ok: true });
  down.resolve();
  expect(await receiving).toMatchObject({ ok: true });
  expect(old?.closed).toBeUndefined();
  old?.deliver([...encodeRpc(success(1, {}))]);
  await rec.changed.until(() => rec.states.at(-1)?.kind === "connected" && net.links.length === 2);
  expect(old?.closed).toBe(1000);
  expect(rec.states.at(-1)).toEqual({ kind: "connected", addr: "lan:1", link: 2 });
  expect(net.links[1]?.sent).toEqual([]);
  expect(net.calls.filter((c) => /^(upload|download) /.test(c)).sort()).toEqual([`download a:1 ${SECRET} ref-1`, `upload a:1 ${SECRET} a.txt`]);
});

test("with the window closed only a successful pinned probe restarts the notification stream", async () => {
  const { net, rec, call, hub } = setup();
  const checked = Promise.withResolvers<void>();
  let bad = true;
  Object.assign(net, {
    network: () => String(bad),
    health: async ({ signal }: { signal: AbortSignal }) => {
      if (bad) {
        signal.addEventListener("abort", () => checked.resolve());
        throw new PinError();
      }
    },
  });
  await call(CHANNEL.hubPair, app, LINK);
  await call(CHANNEL.hubOpen, app, HUB);
  await rec.changed.until(() => rec.last() === "connected");
  hub.setAddrs(HUB, ["lan:1", "a:1"], "a:1");
  hub.setPush(HUB, true);
  await net.changed.until(() => net.notifyLinks[0]?.started === true);
  hub.closeAll();
  hub.idle({ idle_ms: 0, input: false });
  hub.retryAll();
  await checked.promise;
  expect(net.notifyLinks[0]?.closed).toBe(false);
  bad = false;
  hub.idle({ idle_ms: 0, input: false });
  await net.changed.until(() => net.notifyLinks[1]?.started === true);
  expect(net.calls.filter((c) => c.startsWith("notify "))).toEqual([`notify a:1 ${SECRET}`, `notify lan:1 ${SECRET}`]);
  hub.stop();
});
