// The hub service over the real pinned network against a local TLS hub: pairing, credentials and the ABP
// link, short of Electron.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { connectLink } from "@cove/backend/ops";
import { startMockHub } from "@cove/mock-hub";
import { DomainStore } from "../src/main/domains";
import { downloadFile, uploadFile } from "../src/main/files";
import { authInfo, logout, openAbp, openNotify, pair, presence } from "../src/main/http";
import { Hub } from "../src/main/hub";
import { FakeClock, fakeNotices, fakeVault, memoryFile, OTHER_FP, recorder } from "./hub-fakes";
import { CREDENTIAL, HUB_ID, makeCert, PAIRING_CODE, TestHub } from "./hub-server";

const cert = makeCert();
const server = new TestHub(cert);
/** The pairing link for `server`, made the contract's way. */
const link = (overrides: { addrs?: string[]; fingerprint?: string; hub_id?: string; code?: string } = {}) =>
  connectLink({ hub_id: HUB_ID, addrs: [server.addr], fingerprint: cert.fingerprint, code: PAIRING_CODE, ...overrides });

beforeAll(() => server.start());
afterAll(() => server.stop());

function setup() {
  const clock = new FakeClock();
  const rec = recorder();
  const store = new DomainStore(memoryFile(), fakeVault());
  const notices = fakeNotices();
  const hub = new Hub({
    store,
    net: { info: authInfo, open: openAbp, notify: openNotify, presence, pair, logout, uploadFile, downloadFile },
    clock,
    random: () => 0,
    appVersion: "0.1.0",
    client: () => ({ kind: "desktop", app_version: "0.1.0", device_name: "mac", platform: "macos", os_version: "26.1" }),
    notices: notices.board,
    emit: { state: (_hubId, state) => rec.state(state), frame: (_hubId, link, bytes) => rec.frame(link, bytes) },
  });
  const until = (kind: string) => rec.changed.until(() => rec.last() === kind);
  return { clock, rec, store, hub, until, os: notices.os };
}

describe("against a local hub", () => {
  test("a wrong fingerprint is refused and the hub hears nothing", async () => {
    const { hub } = setup();
    const before = server.requests.length;
    const added = await hub.pair(link({ fingerprint: OTHER_FP }));
    expect(added).toEqual({ ok: false, error: { name: "pin_mismatch" } });
    expect(server.requests.length).toBe(before);
    expect(hub.list()).toEqual([]);
  });

  test("a link whose hub id is not the hub's is not this domain, and the code is not presented", async () => {
    const { hub } = setup();
    const before = server.requests.length;
    expect(await hub.pair(link({ hub_id: "0190a8f0-0000-7000-8000-0000000000bb" }))).toEqual({ ok: false, error: { name: "wrong_hub" } });
    expect(server.requests.slice(before).some((r) => r.line === "POST /auth/pair")).toBe(false);
    expect(hub.list()).toEqual([]);
  });

  test("a link without a code cannot pair", async () => {
    const { hub } = setup();
    expect(await hub.pair(connectLink({ hub_id: HUB_ID, addrs: [server.addr], fingerprint: cert.fingerprint }))).toEqual({ ok: false, error: { name: "link_invalid" } });
    expect(hub.list()).toEqual([]);
  });

  test("reaches the hub on the fingerprint alone, pairs, and carries ABP bytes both ways", async () => {
    const { rec, hub, until } = setup();
    const paired = await hub.pair(link({ addrs: ["127.0.0.1:1", server.addr] }));
    expect(paired).toEqual({
      ok: true,
      value: { domain: { hub_id: HUB_ID, name: "Studio", addrs: ["127.0.0.1:1", server.addr], fingerprint: cert.fingerprint, signed_in: true, credential_unreadable: false } },
    });
    await until("connected");
    expect(rec.states.at(-1)).toEqual({ kind: "connected", link: 1, addr: server.addr });
    expect(hub.send(HUB_ID, 1, Uint8Array.from([1, 2, 3]))).toBe(true);
    await rec.changed.until(() => rec.frames.length === 1);
    expect(rec.frames).toEqual([{ link: 1, bytes: [1, 2, 3] }]);
    hub.close(HUB_ID);
    await server.changed.until(() => server.sockets.size === 0);
  });

  test("pairing with a code the hub does not know keeps nothing", async () => {
    const { hub } = setup();
    expect(await hub.pair(link({ code: "cvt_not_a_code" }))).toEqual({ ok: false, error: { name: "code_invalid", status: 400, data: {} } });
    expect(hub.list()).toEqual([]);
  });

  test("a domain already joined is switched to without pairing again", async () => {
    const { hub } = setup();
    expect((await hub.pair(link())).ok).toBe(true);
    const pairs = server.requests.filter((r) => r.line === "POST /auth/pair").length;
    expect((await hub.pair(link())).ok).toBe(true);
    expect(server.requests.filter((r) => r.line === "POST /auth/pair").length).toBe(pairs);
    expect(hub.list()).toHaveLength(1);
  });

  test("comes back by itself when the hub restarts, as a new link", async () => {
    const { clock, rec, hub, until } = setup();
    await hub.pair(link());
    await until("connected");

    await server.stop();
    await until("waiting");
    await server.start();
    clock.next();
    await until("connected");
    expect(rec.states.at(-1)).toMatchObject({ kind: "connected", link: 2 });
    expect(hub.send(HUB_ID, 1, Uint8Array.from([9]))).toBe(false);
    expect(hub.send(HUB_ID, 2, Uint8Array.from([8]))).toBe(true);
    await rec.changed.until(() => rec.frames.length === 1);
    expect(rec.frames).toEqual([{ link: 2, bytes: [8] }]);
    hub.close(HUB_ID);
  });

  test("a revoked credential removes the domain and its credential", async () => {
    const { clock, rec, store, hub, until } = setup();
    await hub.pair(link());
    await until("connected");

    server.settings.credential = "a-newer-one";
    await server.stop();
    await until("waiting");
    await server.start();
    clock.next();
    await until("signed_out");
    expect(rec.states.at(-1)).toEqual({ kind: "signed_out", reason: "credential_revoked" });
    expect(hub.list()).toEqual([]);
    expect(store.credential(HUB_ID)).toBeUndefined();
    expect(clock.pending()).toEqual([]);
    server.settings.credential = CREDENTIAL;
  });

  test("pairs with the real TLS MockHub's one-time code", async () => {
    const mock = startMockHub({ port: 0, tls: true });
    try {
      const h = setup();
      const paired = await h.hub.pair(mock.connectLink);
      expect(paired.ok).toBe(true);
      await h.until("connected");
      expect(h.hub.list()[0]?.signed_in).toBe(true);
      expect(h.store.clientId(mock.hub.state.domain.hub_id)).toBeString();
      h.hub.close(mock.hub.state.domain.hub_id);
    } finally {
      await mock.stop();
    }
  });

  test("keeps the real TLS MockHub's /notify: its sync, a new one, one seen elsewhere, and a credential revoked on it", async () => {
    const mock = startMockHub({ port: 0, tls: true });
    try {
      const h = setup();
      const hubId = mock.hub.state.domain.hub_id;
      expect((await h.hub.pair(mock.connectLink)).ok).toBe(true);
      h.hub.setPush(hubId, true);
      const seeded = mock.hub.state.notifications.map((p) => p.id);
      expect(seeded.length).toBeGreaterThan(0);
      await h.os.changed.until(() => h.os.ids().length === seeded.length);
      const session = [...mock.hub.state.sessions.keys()].find((id) => !mock.hub.state.notifications.some((p) => p.session === id)) ?? "";
      mock.hub.pushNotification({ id: "0190a8f0-0000-7000-8000-0000000009a1", kind: "done", session, title: "t", device: "d", preview: "好了。", sound: true });
      await h.os.changed.until(() => h.os.ids().includes("0190a8f0-0000-7000-8000-0000000009a1"));
      expect(h.os.up.get("0190a8f0-0000-7000-8000-0000000009a1")?.notice.body).toBe("好了。");
      // Seen on another client: withdrawn here.
      mock.hub.callOp("session/mark_seen", { session, seen_at: "2030-01-01T00:00:00Z" });
      await h.os.changed.until(() => !h.os.ids().includes("0190a8f0-0000-7000-8000-0000000009a1"));
      // Revoked: the stream hears it first and the domain leaves, its notifications with it.
      mock.hub.setScenario("credential-revoked");
      await h.os.changed.until(() => h.os.ids().length === 0);
      expect(h.hub.list()).toEqual([]);
    } finally {
      await mock.stop();
    }
  });
});
