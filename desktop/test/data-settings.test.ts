import { describe, expect, test } from "bun:test";
import { MOCK_DEFAULTS } from "@cove/mock-hub";
import { memoryBackend } from "../src/renderer/src/data/cache";
import { startHubData } from "../src/renderer/src/data/hub";
import { createPairingOp, domainNoticeOf, domainsWith, fetchNotifyPrefsOp, leaveDomainOp, type PairingRequest, samePairingRequest, setNotifyPrefsOp } from "../src/renderer/src/data/settings-ops";
import { domainInfo, HUB_ID, MockBridge, MockWire, StepClock } from "./data-wire";

async function setup() {
  const wire = new MockWire();
  const clock = new StepClock();
  const bridge = new MockBridge(wire, domainInfo());
  const caches = new Map<string, ReturnType<typeof memoryBackend>>();
  const dropped: string[] = [];
  const runtime = startHubData({
    bridge,
    clock,
    version: "0.1.0",
    cache: (hubId) => {
      let backend = caches.get(hubId);
      if (!backend) {
        backend = memoryBackend();
        caches.set(hubId, backend);
      }
      return backend;
    },
    dropped: (hubId) => dropped.push(hubId),
  });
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
  return { wire, clock, bridge, runtime, caches, dropped, run };
}

describe("D3 settings M1 ops: notify prefs, leave domain, and version/auth notices", () => {
  test("createPairingOp gives the code, the link, and seconds counted from the hub's expires_at", async () => {
    const h = await setup();
    const request: PairingRequest = { domain: HUB_ID, kind: "client", requestId: "req-pairing-1" };
    const created = await h.run(createPairingOp(h.runtime, request, () => MOCK_DEFAULTS.baseTimeMs + 1_000));
    expect(h.wire.requests.filter((r) => r.method === "_cove/client/create_pairing")).toEqual([{ method: "_cove/client/create_pairing", params: { request_id: request.requestId } }]);
    expect(created.code).toStartWith("cvt_mock_");
    if (!("link" in created)) throw new Error("expected a pairing link");
    expect(created.link).toContain(`code=${created.code}`);
    expect(created.expiresAt).toBe(MOCK_DEFAULTS.baseTimeMs + 600_000);
    expect(created.remaining).toBe(599);
  });

  test("a node gets the hub's install command and separate one-use token, expiring by hub time", async () => {
    const h = await setup();
    const create = (requestId: string, elapsed: number) => h.run(createPairingOp(h.runtime, { domain: HUB_ID, kind: "node", requestId }, () => MOCK_DEFAULTS.baseTimeMs + elapsed));
    const node = await create("join-a", 1000);
    if (!("command" in node)) throw new Error("expected an install command");
    expect(node.command).toContain("/install.sh");
    expect(node.command).not.toContain(node.code);
    expect(node.windowsCommand).toStartWith("curl.exe -q -fsS -k --pinnedpubkey ");
    expect(node.windowsCommand).toEndWith("/install.ps1' | Out-String | iex");
    expect(node.windowsCommand).not.toContain(node.code);
    expect(node.remaining).toBe(599);
    const next = await create("join-b", 610000);
    expect(h.wire.requests.filter((r) => r.method === "_cove/node/create_join").map((r) => r.params)).toEqual([{ request_id: "join-a" }, { request_id: "join-b" }]);
    expect(next.code).not.toBe(node.code);
    expect(next.remaining).toBe(0);
  });

  test("only the issuing domain, kind and request id match an open pairing drawer", () => {
    const request: PairingRequest = { domain: HUB_ID, kind: "client", requestId: "original" };
    expect(samePairingRequest({ ...request }, request)).toBe(true);
    expect(samePairingRequest({ ...request, requestId: "regenerated" }, request)).toBe(false);
    expect(samePairingRequest({ ...request, kind: "node" }, request)).toBe(false);
    expect(samePairingRequest({ ...request, domain: "other" }, request)).toBe(false);
    expect(samePairingRequest(null, request)).toBe(false);
  });

  test("notification settings list only the domains whose hub has push on (push.md), as its last hello says", async () => {
    const h = await setup();
    expect(domainsWith(h.runtime.store.getState(), "push")).toEqual([HUB_ID]);
    h.wire.hub.setScenario(undefined, { modules: ["automations", "backup"] });
    h.wire.drop();
    h.wire.connect();
    await h.wire.settle();
    expect(domainsWith(h.runtime.store.getState(), "push")).toEqual([]);
  });

  test("reads and updates per-domain notification preferences via _cove/client/notify_prefs and set_notify_prefs", async () => {
    const h = await setup();
    const initial = await h.run(fetchNotifyPrefsOp(h.runtime, HUB_ID));
    expect(initial).toEqual({ pending: true, done: true, error: true, sound: true });

    const next = { pending: true, done: false, error: true, sound: false };
    const updated = await h.run(setNotifyPrefsOp(h.runtime, HUB_ID, next));
    expect(updated).toEqual(next);

    const reread = await h.run(fetchNotifyPrefsOp(h.runtime, HUB_ID));
    expect(reread).toEqual(next);
  });

  test("leaveDomainOp revokes this client via hub.leave, clears cache and store", async () => {
    const h = await setup();
    const cache = h.caches.get(HUB_ID);
    if (!cache) throw new Error("expected domain cache to be opened");
    h.clock.advance(5_000);
    await h.wire.settle();
    expect(cache.stored()).not.toBeNull();

    let leftOnMain: string | undefined;
    let listed = true;
    const origList = h.bridge.list;
    h.bridge.list = async () => (listed ? origList() : []);
    h.bridge.leave = async () => {
      leftOnMain = HUB_ID;
      listed = false;
      return { ok: true, value: { revoked: true } };
    };

    const res = await leaveDomainOp(h.bridge, h.runtime, HUB_ID);
    expect(res).toEqual({ ok: true, value: { revoked: true } });
    expect(leftOnMain).toBe(HUB_ID);
    expect(h.dropped).toEqual([HUB_ID]);
    expect(h.runtime.store.getState().order).toEqual([]);
    expect(h.runtime.store.getState().domains[HUB_ID]).toBeUndefined();
    expect(cache.stored()).toBeNull();
  });

  test("domainNoticeOf classifies outdated, hub_outdated, credential_revoked, and wrong_hub", () => {
    expect(domainNoticeOf({ state: { kind: "outdated", min_version: "0.5.0" }, refused: undefined })).toEqual({ kind: "client_outdated", minVersion: "0.5.0" });
    expect(domainNoticeOf({ state: { kind: "hub_outdated", hub_version: "0.0.9", retry_at: 100 }, refused: undefined })).toEqual({ kind: "hub_outdated", hubVersion: "0.0.9" });
    expect(domainNoticeOf({ state: { kind: "signed_out", reason: "credential_revoked" }, refused: undefined })).toEqual({ kind: "credential_revoked" });
    expect(domainNoticeOf({ state: { kind: "signed_out", reason: "invalid_credentials" }, refused: undefined })).toBeNull();
    expect(domainNoticeOf({ state: { kind: "signed_out", reason: "no_credential" }, refused: undefined })).toBeNull();
    expect(domainNoticeOf({ info: { credential_unreadable: true }, state: { kind: "signed_out", reason: "no_credential" }, refused: undefined })).toEqual({
      kind: "credential_unreadable",
    });
    expect(domainNoticeOf({ state: { kind: "closed" }, refused: { name: "client_outdated", data: { min_version: "0.9.0" } } })).toEqual({
      kind: "client_outdated",
      minVersion: "0.9.0",
    });
    expect(domainNoticeOf({ state: { kind: "waiting", retry_at: 100, error: "unreachable" }, refused: { name: "unsupported_version", data: { api: [0] } } })).toEqual({
      kind: "hub_outdated",
    });
    expect(domainNoticeOf({ state: { kind: "closed" }, refused: { name: "unsupported_version", data: { api: [99] } } })).toEqual({
      kind: "client_outdated",
    });
    expect(domainNoticeOf({ state: { kind: "waiting", retry_at: 100, error: "pin_mismatch" }, refused: undefined })).toEqual({ kind: "wrong_hub" });
    expect(domainNoticeOf({ state: { kind: "waiting", retry_at: 100, error: "unreachable" }, refused: undefined })).toBeNull();
    expect(domainNoticeOf({ state: { kind: "connected", link: 1, addr: "127.0.0.1:443" }, refused: undefined })).toBeNull();
  });
});
