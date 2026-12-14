import { describe, expect, test } from "bun:test";
import { MOCK_DEFAULTS, startMockHub } from "@cove/mock-hub";
import { downloadFile, headUpload, uploadFile } from "../src/main/files";
import { PinError } from "../src/main/pin";
import { classifyAttachmentPart, uploadAttachments } from "../src/renderer/src/data/attachments-ops";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { addRepoOp, browseFoldersOp, createSessionOp, firstInputOf, joinNodePath, parentNodePath } from "../src/renderer/src/data/create-ops";
import { applyHostChanged, fetchDomainHosts, hostAgentsFor, useHostsState } from "../src/renderer/src/data/hosts";
import { startHubData } from "../src/renderer/src/data/hub";
import { CoveError } from "../src/renderer/src/data/link";
import { sendPrompt, unknownRequestId } from "../src/renderer/src/data/session-actions";
import type { SessionCaps } from "../src/renderer/src/data/timeline";
import { scoped } from "../src/renderer/src/data/view";
import { stageFiles } from "../src/renderer/src/detail/draft-uploads";
import { attached, dropDrafts, newDraftKey, type Picked, setAttachments } from "../src/renderer/src/detail/drafts";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";
import { OTHER_FP } from "./hub-fakes";

function seqIds() {
  let n = 0;
  return { next: () => `req-d2d-${++n}` };
}

async function setup() {
  useHostsState.getState().reset();
  const wire = new MockWire();
  const bridge = new MockBridge(wire, domainInfo());
  const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
  await runtime.refresh();
  await wire.settle();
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
  return { wire, bridge, runtime, run, ids: seqIds() };
}

const FULL_CAPS: SessionCaps = {
  steer: true,
  queueEdit: true,
  attach: true,
  attachImages: true,
  attachFiles: true,
  imageFormats: ["image/png", "image/jpeg"],
  imageMaxBytes: 1024,
  maxAttachments: 10,
  interrupt: true,
  commands: true,
  rewind: true,
  fork: true,
  forkEarlier: true,
};

describe("D2d hosts/list, session/create, and worktree selection", () => {
  test("hosts/list populates agents and bridge.lifecycle@1 config dynamically; hosts/changed updates them", async () => {
    const h = await setup();
    const hosts = await h.run(fetchDomainHosts(h.runtime, HUB_ID));
    const hostId = h.runtime.store.getState().domains[HUB_ID]?.data.devices[MOCK_DEFAULTS.deviceMbpId]?.node?.host_id;
    if (!hostId) throw new Error("missing MacBook host");
    const mbp = hosts[hostId];
    expect(mbp).toBeDefined();
    expect(mbp?.agents.length).toBeGreaterThan(0);
    const interactive = mbp?.agents.find((a) => a.config.length > 0);
    expect(interactive?.config.some((c) => c.id === "model")).toBe(true);
    expect(interactive?.config.some((c) => c.id === "mode")).toBe(true);
    const terminalAgent = mbp?.agents.find((a) => a.config.length === 0);
    expect(terminalAgent).toBeDefined();

    useHostsState.getState().setHubHosts(HUB_ID, hosts);
    applyHostChanged(HUB_ID, {
      host: { id: hostId, name: "Updated MBP" },
      status: "unreachable",
      protocol_version: "draft",
      capabilities: { "bridge.lifecycle@1": { agents: [] } },
      mirror: true,
      hosted: true,
    });
    expect(useHostsState.getState().byHub[HUB_ID]?.[hostId]?.agents).toEqual([]);
  });

  test("a device's agents are its node's host's in hosts/list, not the host named like the device or its id", () => {
    const device = { id: "dev-1", name: "Mac mini", node: { host_id: "host-7" } };
    const agents = [{ id: "codex", config: [] }];
    const hosts = { "host-7": { hostId: "host-7", agents }, "dev-1": { hostId: "dev-1", agents: [] } };
    expect(hostAgentsFor(hosts, device.node.host_id)).toBe(agents);
    expect(hostAgentsFor(hosts, "host-8")).toEqual([]);
    expect(hostAgentsFor(hosts, undefined)).toEqual([]);
    expect(hostAgentsFor(undefined, device.node.host_id)).toEqual([]);
  });

  test("creates sessions in existing worktree, new worktree, terminal-only form, and handles connection_lost", async () => {
    const h = await setup();
    const hosts = await h.run(fetchDomainHosts(h.runtime, HUB_ID));
    const deviceId = MOCK_DEFAULTS.deviceMbpId;
    const hostId = h.runtime.store.getState().domains[HUB_ID]?.data.devices[deviceId]?.node?.host_id;
    const interactiveAgent = hostAgentsFor(hosts, hostId).find((a) => a.config.length > 0);
    const workspaces = () => Object.values(h.runtime.store.getState().domains[HUB_ID]?.data.workspaces ?? {}).filter((w) => w.device === deviceId);
    const repo = workspaces().find((w) => w.kind === "git");
    const main = repo?.worktrees.find((w) => w.main);
    if (!interactiveAgent || !repo || !main) throw new Error("missing agent or workspace");
    const mainPlace = { workspaceId: repo.id, worktreeId: main.id };

    const model = interactiveAgent.config.find((c) => c.category === "model")?.value;
    if (!model) throw new Error("missing fixture model");
    // 1. Existing worktree with config and first_input
    const existing = await h.run(
      createSessionOp(h.runtime, {
        hubId: HUB_ID,
        device: deviceId,
        agent: interactiveAgent.id,
        place: { worktree: mainPlace.worktreeId },
        config: { model, mode: "edits" },
        ...firstInputOf("build feature x", [], "0190a8f0-0000-7000-8000-00000000a010"),
        ids: h.ids,
      }),
    );
    expect(existing.ok).toBe(true);
    if (!existing.ok) throw new Error("expected ok");
    expect(existing.face).toBe("chat");
    expect(existing.result.first_input?.input_id).toBe("0190a8f0-0000-7000-8000-00000000a010");
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.sessions[existing.result.session.id]).toBeDefined();

    // 2. New worktree on a new branch of another name
    const withWt = await h.run(
      createSessionOp(h.runtime, {
        hubId: HUB_ID,
        device: deviceId,
        agent: interactiveAgent.id,
        place: { new_worktree: { workspace: mainPlace.workspaceId, name: "d2d-test", branch: { new: "feat/d2d-test" } } },
        firstParts: [{ type: "text", text: "hello new worktree" }],
        ids: h.ids,
      }),
    );
    expect(withWt.ok).toBe(true);
    if (!withWt.ok) throw new Error("expected ok");
    expect(withWt.result.worktree?.branch).toBe("feat/d2d-test");
    expect(workspaces().some((w) => w.worktrees.some((wt) => wt.branch === "feat/d2d-test"))).toBe(true);

    // 3. A terminal can start empty or with one command, without an optimistic chat message.
    expect(firstInputOf("", [])).toBeUndefined();
    const command = firstInputOf("pwd", []);
    expect(command).toEqual({ firstParts: [{ type: "text", text: "pwd" }] });
    const before = h.wire.requests.length;
    const term = await h.run(
      createSessionOp(h.runtime, {
        hubId: HUB_ID,
        device: deviceId,
        agent: "shell",
        form: "terminal",
        place: { worktree: mainPlace.worktreeId },
        ...command,
        ids: h.ids,
      }),
    );
    expect(term.ok).toBe(true);
    if (!term.ok) throw new Error("expected ok");
    expect(term.face).toBe("terminal");
    expect(term.result.first_input?.state).toBe("delivered");
    const sent = h.wire.requests.slice(before).filter((r) => r.method === "_cove/session/create");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.params).toMatchObject({
      agent: "shell",
      form: "terminal",
      first_input: { input_id: term.result.first_input?.input_id, parts: [{ type: "text", text: "pwd" }] },
    });

    // 4. Connection lost during create produces unknown requestId (never auto-replayed)
    const inFlight = createSessionOp(h.runtime, {
      hubId: HUB_ID,
      device: deviceId,
      agent: interactiveAgent.id,
      place: { worktree: mainPlace.worktreeId },
      requestId: "req-create-lost",
    });
    h.wire.drop();
    const lost = await inFlight;
    expect(lost.ok).toBe(false);
    if (lost.ok || lost.kind !== "failed") throw new Error("expected failed");
    expect(unknownRequestId(lost.error, lost.requestId)).toBe("req-create-lost");
  });

  test("preserves created worktree when hub returns worktree_created_session_failed", async () => {
    const h = await setup();
    const link = h.runtime.link(HUB_ID);
    if (!link) throw new Error("missing link");
    const wt = { id: "wt-kept-1", name: "feat-x", path: "/repo.worktrees/feat-x", branch: "feat-x", main: false, live_sessions: 0 };
    Object.assign(link, {
      request: () => Promise.reject(new CoveError("worktree_created_session_failed", { worktree: wt })),
    });
    const outcome = await createSessionOp(h.runtime, {
      hubId: HUB_ID,
      device: MOCK_DEFAULTS.deviceMbpId,
      agent: "any-agent",
      place: { new_worktree: { workspace: "ws-1", name: "feat-x" } },
    });
    expect(outcome).toEqual({ ok: false, kind: "worktree_created", worktree: wt });
  });
});

describe("D2d attachments classification, pinned-TLS chunked upload/resume, and download", () => {
  const key = newDraftKey(HUB_ID);
  const image = { ref: "r1", name: "shot.png", mime: "image/png", size: 4, kind: "image" as const };
  const pick = (): Picked => ({ name: image.name, size: image.size, image: true, file: new File(["abcd"], image.name, { type: image.mime, lastModified: 0 }), upload: 0 });

  test("an upload follows the draft, keeps the latest send format and reuses the ref only in its own domain", async () => {
    const picked = pick();
    setAttachments(key, [picked]);
    const steps: unknown[] = [];
    await stageFiles(key, [picked], HUB_ID, async (request, progress) => {
      progress?.(2);
      steps.push(request.hub_id, request.bytes.length, attached.get(key)?.[0]?.upload);
      setAttachments(key, [{ ...picked, asFile: true }]);
      return { ok: true, value: image };
    });
    expect(steps).toEqual([HUB_ID, 4, 2]);
    const staged = attached.get(key)?.[0];
    if (!staged) throw new Error("missing attachment");
    expect(staged.upload).toBeUndefined();
    expect(staged.file).toBeUndefined();
    expect(staged.staged).toEqual(image);
    const unexpected = async (): Promise<never> => {
      throw new Error("duplicate upload");
    };
    const parts = await uploadAttachments(HUB_ID, [staged, { ...staged, asFile: false }], unexpected);
    expect(parts.map((p) => p.type)).toEqual(["attachment", "image"]);
    expect(await uploadAttachments("other", [staged], unexpected)).toEqual([]);
    dropDrafts(HUB_ID);
  });

  test("failed tiles can retry, but removal or forgetting a domain wins over late progress and completion", async () => {
    for (const remove of [() => setAttachments(key, []), () => dropDrafts(HUB_ID)]) {
      const picked = pick();
      setAttachments(key, [picked]);
      await stageFiles(key, [picked], HUB_ID, async () => {
        throw new Error("disconnected");
      });
      const retry = attached.get(key)?.[0];
      if (!retry) throw new Error("missing retry");
      expect(retry.upload).toBe("failed");
      expect(retry.file).toBe(picked.file);
      await stageFiles(key, [retry], HUB_ID, async (_request, progress) => {
        remove();
        progress?.(2);
        return { ok: true, value: image };
      });
      expect(attached.has(key)).toBe(false);
    }
  });

  test("a withdrawn image sent as a file can switch back without uploading twice", async () => {
    const part = { type: "attachment", name: "shot.png", ref: "r1", mime: "image/png" } as const;
    const item = { name: part.name, hubId: HUB_ID, part };
    const parts = await uploadAttachments(
      HUB_ID,
      [
        { ...item, asFile: true },
        { ...item, asFile: false },
      ],
      () => {
        throw new Error("unexpected upload");
      },
    );
    expect(parts).toEqual([part, { ...part, type: "image" }]);
  });

  test("classifies uploaded files into image vs attachment parts per capabilities and asFile override", () => {
    const png = { ref: "r1", kind: "image" as const, mime: "image/png", size: 512, name: "shot.png" };
    expect(classifyAttachmentPart(png, { caps: FULL_CAPS })).toEqual({ type: "image", ref: "r1", mime: "image/png", name: "shot.png" });
    expect(classifyAttachmentPart(png, { asFile: true, caps: FULL_CAPS })).toEqual({ type: "attachment", ref: "r1", mime: "image/png", name: "shot.png" });

    const bigPng = { ...png, size: 2048 };
    expect(classifyAttachmentPart(bigPng, { caps: FULL_CAPS })).toEqual({ type: "attachment", ref: "r1", mime: "image/png", name: "shot.png" });

    const webp = { ...png, mime: "image/webp" };
    expect(classifyAttachmentPart(webp, { caps: FULL_CAPS })).toEqual({ type: "attachment", ref: "r1", mime: "image/webp", name: "shot.png" });

    const pdf = { ref: "r2", kind: "file" as const, mime: "application/pdf", size: 100, name: "spec.pdf" };
    expect(classifyAttachmentPart(pdf, { caps: FULL_CAPS })).toEqual({ type: "attachment", ref: "r2", mime: "application/pdf", name: "spec.pdf" });
  });

  test("chunked upload + HEAD offset query + download over pinned TLS against MockHub, rejecting wrong pin", async () => {
    const server = startMockHub({ port: 0, tls: true });
    try {
      const addr = new URL(server.url).host;
      const target = { addr, fingerprint: server.fingerprint };
      const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6]);

      const offsets: number[] = [];
      const uploaded = await uploadFile(target, MOCK_DEFAULTS.defaultToken, { name: "diagram.png", mime: "image/png", bytes: pngBytes, progress: (offset) => offsets.push(offset) }, { chunkSize: 5 });
      expect(offsets).toEqual(Array.from({ length: Math.floor((pngBytes.byteLength - 1) / 5) }, (_, n) => (n + 1) * 5));
      expect(uploaded.kind).toBe("image");
      expect(uploaded.size).toBe(pngBytes.byteLength);
      expect(uploaded.name).toBe("diagram.png");

      const downloaded = await downloadFile(target, MOCK_DEFAULTS.defaultToken, uploaded.ref);
      expect(downloaded.mime).toBe("image/png");
      expect([...downloaded.bytes]).toEqual([...pngBytes]);

      // Verify HEAD /files/uploads/{upload} returns authoritative offset on an in-progress upload.
      const partialId = "upload-head-check";
      server.hub.state.uploads.set(partialId, {
        id: partialId,
        name: "note.txt",
        mime: "text/plain",
        expectedSize: 10,
        chunks: [Uint8Array.from([65, 66, 67])],
        offset: 3,
        done: false,
      });
      expect(await headUpload(target, MOCK_DEFAULTS.defaultToken, partialId)).toBe(3);

      // Wrong TLS fingerprint must be refused before sending credentials.
      await expect(uploadFile({ addr, fingerprint: OTHER_FP }, MOCK_DEFAULTS.defaultToken, { name: "x.txt", mime: "text/plain", bytes: Uint8Array.from([1]) })).rejects.toBeInstanceOf(PinError);
      await expect(downloadFile({ addr, fingerprint: OTHER_FP }, MOCK_DEFAULTS.defaultToken, uploaded.ref)).rejects.toBeInstanceOf(PinError);
    } finally {
      await server.stop();
    }
  });

  test("uploadAttachments converts files and sends them inside session/prompt", async () => {
    const h = await setup();
    const parts = await uploadAttachments(
      HUB_ID,
      [
        { name: "pic.png", mime: "image/png", bytes: Uint8Array.from([137, 80, 78, 71]) },
        { name: "raw.png", mime: "image/png", bytes: Uint8Array.from([137, 80, 78, 71]), asFile: true },
      ],
      h.bridge.uploadFile,
      { caps: FULL_CAPS },
    );
    expect(parts).toEqual([
      { type: "image", ref: "mock-ref-1", mime: "image/png", name: "pic.png" },
      { type: "attachment", ref: "mock-ref-1", mime: "image/png", name: "raw.png" },
    ]);
    const receipt = await h.run(sendPrompt(h.runtime, scoped(HUB_ID, "0190a8f0-0000-7000-8000-000000000204"), [{ type: "text", text: "see attached" }, ...parts], { ids: h.ids }));
    expect(receipt.state).toBe("delivered");
  });
});

describe("D3 fs/browse and repo/add in new session", () => {
  test("path join/parent helpers handle roots and trailing slashes", () => {
    expect(joinNodePath("/", "etc")).toBe("/etc");
    expect(joinNodePath("/home/dev/", "code")).toBe("/home/dev/code");
    expect(parentNodePath("/home/dev/code")).toBe("/home/dev");
    expect(parentNodePath("/home/")).toBe("/");
    expect(parentNodePath("/")).toBeNull();
  });

  test("browses directories on an online node, adds a repository via repo/add, and handles path_denied", async () => {
    const h = await setup();
    const deviceId = MOCK_DEFAULTS.deviceMiniId;
    const path = "/home/dev/code/compass";

    const home = await h.run(browseFoldersOp(h.runtime, HUB_ID, deviceId));
    expect(home.path).toBe("/home/dev");
    expect(home.items).toEqual([
      { name: "code", path: "/home/dev/code", isRepo: false, imported: false },
      { name: "notes", path: "/home/dev/notes", isRepo: false, imported: false },
    ]);

    const code = await h.run(browseFoldersOp(h.runtime, HUB_ID, deviceId, { path: "/home/dev/code" }));
    expect(code.path).toBe("/home/dev/code");
    expect(code.items).toEqual([
      { name: "compass", path, isRepo: true, imported: false },
      { name: "harbor", path: "/home/dev/code/harbor", isRepo: true, imported: true },
    ]);

    let deniedErr: unknown;
    try {
      await h.run(browseFoldersOp(h.runtime, HUB_ID, deviceId, { path: "/home/dev/.ssh" }));
    } catch (error) {
      deniedErr = error;
    }
    expect(deniedErr).toBeInstanceOf(CoveError);
    expect((deniedErr as CoveError).name).toBe("path_denied");

    const added = await h.run(addRepoOp(h.runtime, HUB_ID, deviceId, path));
    expect(added.name).toBe("compass");
    expect(added.device).toBe(deviceId);
    expect(await h.run(addRepoOp(h.runtime, HUB_ID, deviceId, "/home/dev/notes"))).toMatchObject({ kind: "dir", worktrees: [] });
    // The worktrees topic brings the new project into the domain's data.
    expect(h.runtime.store.getState().domains[HUB_ID]?.data.workspaces[added.id]?.name).toBe("compass");
  });

  test("an imported directory still exposes its unregistered child repositories", async () => {
    const h = await setup();
    const device = MOCK_DEFAULTS.deviceMiniId;
    const path = "/home/dev/code";
    h.wire.hub.state.fs.set(path, { path, kind: "dir", mtime: "2026-12-01T00:00:00Z" });
    expect(await h.run(addRepoOp(h.runtime, HUB_ID, device, path))).toMatchObject({ kind: "dir" });
    const home = await h.run(browseFoldersOp(h.runtime, HUB_ID, device));
    expect(home.items.find((item) => item.path === path)).toMatchObject({ imported: true, isRepo: false });
    const level = await h.run(browseFoldersOp(h.runtime, HUB_ID, device, { path }));
    expect(level.imported).toBe(true);
    const child = `${path}/compass`;
    expect(level.items.find((item) => item.path === child)).toMatchObject({ imported: false, isRepo: true });
    expect(await h.run(addRepoOp(h.runtime, HUB_ID, device, child))).toMatchObject({ kind: "git", path: child });
  });

  test("rejects fs/browse and repo/add with host_unreachable when target node is offline", async () => {
    const wire = new MockWire(["offline-node"]);
    const bridge = new MockBridge(wire, domainInfo());
    const runtime = startHubData({ bridge, clock: new StepClock(), version: "0.1.0", cache: () => memoryBackend() });
    await runtime.refresh();
    await wire.settle();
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

    const offlineDev = Object.values(runtime.store.getState().domains[HUB_ID]?.data.devices ?? {}).find((d) => d.node && !d.node.online);
    if (!offlineDev) throw new Error("expected an offline node in offline-node scenario");

    let browseErr: unknown;
    try {
      await run(browseFoldersOp(runtime, HUB_ID, offlineDev.id));
    } catch (error) {
      browseErr = error;
    }
    expect(browseErr).toBeInstanceOf(CoveError);
    expect((browseErr as CoveError).name).toBe("host_unreachable");

    let addErr: unknown;
    try {
      await run(addRepoOp(runtime, HUB_ID, offlineDev.id, "/home/dev/code/x"));
    } catch (error) {
      addErr = error;
    }
    expect(addErr).toBeInstanceOf(CoveError);
    expect((addErr as CoveError).name).toBe("host_unreachable");
  });
});
