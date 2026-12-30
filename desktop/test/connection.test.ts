import { describe, expect, test } from "bun:test";
import { COVE_API_VERSION, LAN_CONNECT_MS } from "@cove/backend/ops";
import { Connection, compatibility, olderThan, PING_MS, PROBE_MS, retryDelay } from "../src/main/connection";
import { HubHttpError } from "../src/main/http";
import { PinError } from "../src/main/pin";
import { HubRoute } from "../src/main/routes";
import { FakeClock, FakeNet, FP, HUB, info, recorder, SECRET } from "./hub-fakes";

function setup(options: { lanFirst?: boolean; addrs?: string[]; preferred?: string; credential?: string | undefined; appVersion?: string } = {}) {
  const clock = new FakeClock();
  const net = new FakeNet();
  const rec = recorder();
  const refused: string[] = [];
  const discovered: unknown[] = [];
  const target = {
    hub_id: HUB,
    lan_first: options.lanFirst,
    preferred: options.preferred,
    addrs: options.addrs ?? ["a:1", "b:1"],
    fingerprint: FP,
    credential: "credential" in options ? options.credential : SECRET,
  };
  const route = new HubRoute();
  const connection = new Connection({
    route,
    remember: ({ addr }) => {
      target.preferred = addr;
    },
    dial: net,
    clock,
    random: () => 0,
    appVersion: options.appVersion ?? "0.1.0",
    target: () => target,
    discovered: (target, info) => discovered.push({ target, info }),
    state: rec.state,
    frame: rec.frame,
    refused: (reason) => refused.push(reason),
  });
  const until = (kind: string) => rec.changed.until(() => rec.last() === kind);
  return { clock, net, rec, refused, discovered, target, route, connection, until };
}

describe("backoff and versions", () => {
  test("the wait doubles from 1 s up to 30 s, the upper half of it at random", () => {
    expect([0, 1, 2, 3, 4, 5, 6, 40].map((n) => retryDelay(n, () => 0))).toEqual([500, 1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    expect(retryDelay(0, () => 0.5)).toBe(750);
    expect(retryDelay(9, () => 0.5)).toBe(22_500);
  });

  test("versions compare as dotted numbers", () => {
    expect(olderThan("0.1.0", "0.1.0")).toBe(false);
    expect(olderThan("0.1.0", "0.2.0")).toBe(true);
    expect(olderThan("0.10.0", "0.9.9")).toBe(false);
    expect(olderThan("1.2", "1.2.1")).toBe(true);
    // The hub's rule (backend shared/version.ts and its test's vectors): a pre-release comes before its release.
    expect(olderThan("1.3.0-beta.1", "1.3.0")).toBe(true);
    expect(olderThan("1.3.0", "1.3.0-beta.1")).toBe(false);
    expect(olderThan("1.5.0-beta.1", "1.5.0-beta.2")).toBe(true);
    expect(olderThan("1.5.0-beta.2", "1.5.0-beta.2")).toBe(false);
    expect(olderThan("1.5.0+build.7", "1.5.0")).toBe(false);
    expect(olderThan("1.4", "1.4.0")).toBe(false);
    expect(olderThan("2.0.0", "10.0.0")).toBe(true);
  });

  test("the App fits a hub that takes its version and shares a _cove version with it", () => {
    expect(compatibility(info(), "0.1.0")).toBe("ok");
    expect(compatibility(info({ min_client: { desktop: "0.2.0", ios: "0.1.0" } }), "0.1.0")).toBe("client_outdated");
    expect(compatibility(info({ api: { min: COVE_API_VERSION + 1, max: COVE_API_VERSION + 1 } }), "0.1.0")).toBe("client_outdated");
    expect(compatibility(info({ api: { min: 0, max: 0 } }), "0.1.0")).toBe("hub_outdated");
  });
});

describe("connecting", () => {
  test("dials every address and stays on the first that connects", async () => {
    const { net, rec, connection, until, discovered } = setup();
    net.infoAnswer = (addr) => (addr === "a:1" ? new Error("ECONNREFUSED") : info());
    connection.open();
    await until("connected");
    expect(net.calls).toEqual(["info a:1", "info b:1", `open b:1 ${SECRET}`]);
    expect(rec.states).toEqual([{ kind: "connecting" }, { kind: "connected", link: 1, addr: "b:1" }]);
    expect(discovered).toEqual([{ target: { addr: "b:1", fingerprint: FP }, info: info() }]);
    expect(net.links[0]?.started).toBe(true);
  });

  test("a stalled upgrade or bad pin cannot block a good route; a late link has no effects", async () => {
    const { net, rec, connection, until, target, clock } = setup({ addrs: ["bad:1", "lan:1", "other:1", "lan:1", "vpn:1"], preferred: "lan:1" });
    const pending = Promise.withResolvers<true>();
    net.infoAnswer = (addr) => (addr === "bad:1" ? new PinError("mismatch") : addr === "other:1" ? info({ hub_id: "elsewhere" }) : info());
    net.openAnswer = (addr) => (addr === "lan:1" ? pending.promise : true);
    connection.open();
    await until("connected");
    expect(net.calls).toEqual(["info lan:1", "info bad:1", "info other:1", "info vpn:1", `open lan:1 ${SECRET}`, `open vpn:1 ${SECRET}`]);
    expect(target.preferred).toBe("vpn:1");
    expect(net.probes.map((p) => p.signal?.aborted)).toEqual([true, true, true, false]);
    pending.resolve(true);
    await net.changed.until(() => net.links[1]?.closed === 1000);
    net.links[1]?.deliver([0]);
    net.links[0]?.deliver([1]);
    expect(rec.frames).toEqual([{ link: 1, bytes: [1] }]);
    expect(rec.states.at(-1)).toEqual({ kind: "connected", addr: "vpn:1", link: 1 });
    expect(clock.pending()).toEqual([PING_MS]);
    // Switch networks. The preferred route hangs and the LAN wins.
    const stalled = Promise.withResolvers<ReturnType<typeof info>>();
    net.infoAnswer = (addr) => (addr === "vpn:1" ? stalled.promise : addr === "lan:1" ? info() : new Error());
    const before = net.calls.length;
    net.links[0]?.drop();
    clock.next();
    await until("connected");
    expect(net.calls.slice(before)).toEqual(["info vpn:1", "info bad:1", "info lan:1", "info other:1", `open lan:1 ${SECRET}`]);
    expect(target.preferred).toBe("lan:1");
    expect(net.probes[4]?.signal?.aborted).toBe(true);
    stalled.resolve(info());
    expect(net.links.filter((l) => l.closed === undefined)).toHaveLength(1);
  });

  test("when no address answers it waits and tries again, longer each time", async () => {
    const { clock, net, rec, connection, until } = setup();
    net.infoAnswer = () => new Error("ECONNREFUSED");
    connection.open();
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      await until("waiting");
      const state = rec.states.at(-1);
      if (state?.kind !== "waiting") throw new Error("not waiting");
      expect(state.error).toBe("unreachable");
      waits.push(state.retry_at - clock.now());
      if (i === 3) net.infoAnswer = () => info();
      expect(clock.next()).toBe(waits.at(-1) ?? 0);
    }
    expect(waits).toEqual([500, 1000, 2000, 4000]);
    await until("connected");
  });

  test("a key that is not the domain's is what gets reported, over an address that did not answer", async () => {
    const { net, rec, connection, until, discovered } = setup();
    net.infoAnswer = (addr) => (addr === "a:1" ? new PinError("mismatch") : new Error("ETIMEDOUT"));
    connection.open();
    await until("waiting");
    expect(discovered).toEqual([]);
    expect(rec.states.at(-1)).toMatchObject({ kind: "waiting", error: "pin_mismatch" });
  });

  test("another hub at the address is not this domain", async () => {
    const { net, rec, connection, until, discovered } = setup({ addrs: ["a:1"] });
    net.infoAnswer = () => info({ hub_id: "someone-else" });
    connection.open();
    await until("waiting");
    expect(discovered).toEqual([]);
    expect(rec.states.at(-1)).toMatchObject({ kind: "waiting", error: "wrong_hub" });
    expect(net.calls).toEqual(["info a:1"]);
  });

  test("an App older than the hub takes waits for an update and does not retry", async () => {
    const { clock, net, rec, connection, until, discovered } = setup({ appVersion: "0.1.0" });
    const outdated = info({ min_client: { desktop: "0.3.0", ios: "0.1.0" } });
    net.infoAnswer = () => outdated;
    connection.open();
    await until("outdated");
    expect(discovered).toEqual([{ target: { addr: "a:1", fingerprint: FP }, info: outdated }]);
    expect(rec.states.at(-1)).toEqual({ kind: "outdated", min_version: "0.3.0" });
    expect(clock.pending()).toEqual([]);
    expect(net.calls).toEqual(["info a:1", "info b:1"]);
  });

  test("a hub too old for this App is reported with its version, and tried again with backoff", async () => {
    const { clock, net, rec, connection, until } = setup({ addrs: ["a:1"] });
    net.infoAnswer = () => info({ api: { min: 0, max: 0 }, hub_version: "0.0.9" });
    connection.open();
    await until("hub_outdated");
    expect(rec.states.at(-1)).toEqual({ kind: "hub_outdated", hub_version: "0.0.9", retry_at: clock.now() + 500 });
    net.infoAnswer = () => info();
    clock.next();
    await until("connected");
  });

  test("a refused credential is forgotten and the domain signs out, without retrying", async () => {
    const { clock, net, rec, refused, connection, until } = setup();
    net.openAnswer = () => new HubHttpError(401, "credential_revoked");
    connection.open();
    await until("signed_out");
    expect(rec.states.at(-1)).toEqual({ kind: "signed_out", reason: "credential_revoked" });
    expect(refused).toEqual(["credential_revoked"]);
    expect(clock.pending()).toEqual([]);
  });

  test("with no credential it signs out without touching the network", async () => {
    const { net, rec, connection, until } = setup({ credential: undefined });
    connection.open();
    await until("signed_out");
    expect(rec.states.at(-1)).toEqual({ kind: "signed_out", reason: "no_credential" });
    expect(net.calls).toEqual([]);
  });

  test("close while a try is in flight: the try's link is closed and nothing is reported", async () => {
    const { net, rec, connection, until } = setup();
    const pending = Promise.withResolvers<true>();
    net.openAnswer = () => pending.promise;
    connection.open();
    await net.changed.until(() => net.calls.filter((c) => c.startsWith("open ")).length === 2);
    connection.close();
    expect(net.probes.every((p) => p.signal?.aborted)).toBe(true);
    pending.resolve(true);
    await until("closed");
    await net.changed.until(() => net.links.length === 2 && net.links.every((l) => l.closed === 1000));
    expect(net.links.every((l) => !l.started)).toBe(true);
    expect(rec.states.map((s) => s.kind)).toEqual(["connecting", "closed"]);
  });
});

describe("a live connection", () => {
  test("frames come out with their link; sends on a link that is gone are dropped", async () => {
    const { clock, net, rec, connection, until } = setup({ addrs: ["a:1"] });
    connection.open();
    await until("connected");
    const first = net.links[0];
    first?.deliver([1, 2]);
    expect(rec.frames).toEqual([{ link: 1, bytes: [1, 2] }]);
    expect(connection.send(1, Uint8Array.from([9]))).toBe(true);
    expect(first?.sent).toEqual([[9]]);

    first?.drop();
    expect(rec.last()).toBe("waiting");
    expect(connection.send(1, Uint8Array.from([9]))).toBe(false);
    clock.next();
    await until("connected");
    expect(rec.states.at(-1)).toEqual({ kind: "connected", link: 2, addr: "a:1" });
    first?.deliver([3]);
    expect(connection.send(1, Uint8Array.from([9]))).toBe(false);
    expect(connection.send(2, Uint8Array.from([7]))).toBe(true);
    expect(rec.frames).toEqual([{ link: 1, bytes: [1, 2] }]);
  });

  test("a link that stayed up reconnects at once when it drops; one that drops soon backs off", async () => {
    const { clock, net, rec, connection, until } = setup({ addrs: ["a:1"] });
    connection.open();
    await until("connected");
    net.links[0]?.drop();
    expect(rec.last()).toBe("waiting");
    clock.next();
    await until("connected");
    clock.t += 60_000;
    const before = rec.states.length;
    net.links[1]?.drop();
    expect(rec.states.slice(before).map((s) => s.kind)).toEqual(["connecting"]);
    await until("connected");
  });

  test("a link that answers nothing is found dead by ping and replaced", async () => {
    const { clock, net, connection, until } = setup({ addrs: ["a:1"] });
    connection.open();
    await until("connected");
    const link = net.links[0];
    expect(clock.next()).toBe(PING_MS);
    expect(link?.pings).toBe(1);
    link?.deliver([0]);
    clock.next();
    expect(link?.pings).toBe(2);
    expect(link?.closed).toBeUndefined();
    clock.next();
    expect(link?.closed).toBe(1001);
    await until("connected");
    expect(net.links).toHaveLength(2);
  });

  test("a closing that kills the credential signs out at once and never reconnects", async () => {
    const reason = "credential_revoked";
    const { clock, net, rec, refused, connection, until } = setup({ addrs: ["a:1"] });
    connection.open();
    await until("connected");
    clock.t += 60_000; // a stable link: without the reason its drop would reconnect at once
    connection.closing(1, reason);
    expect(net.links[0]?.closed).toBe(1000);
    expect(rec.states.at(-1)).toEqual({ kind: "signed_out", reason });
    expect(refused).toEqual([reason]);
    expect(clock.pending()).toEqual([]);
    expect(net.calls).toEqual(["info a:1", `open a:1 ${SECRET}`]);
  });

  test("the closing reason wins over the 401 of a reconnect that raced it; a stale link's closing is ignored", async () => {
    const { clock, net, rec, refused, connection, until } = setup({ addrs: ["a:1"] });
    connection.open();
    await until("connected");
    clock.t += 60_000;
    net.openAnswer = () => new HubHttpError(401, "invalid_credentials");
    net.links[0]?.drop();
    await until("signed_out");
    connection.closing(1, "credential_revoked");
    expect(rec.states.at(-1)).toEqual({ kind: "signed_out", reason: "credential_revoked" });
    expect(refused).toEqual(["invalid_credentials", "credential_revoked"]);

    const other = setup({ addrs: ["a:1"] });
    other.connection.open();
    await other.until("connected");
    other.net.links[0]?.drop();
    other.clock.next();
    await other.until("connected");
    other.connection.closing(1, "credential_revoked");
    other.connection.closing(2, "hub_restarting");
    other.connection.closing(2, "something_new");
    expect(other.rec.states.at(-1)).toMatchObject({ kind: "connected", link: 2 });
    expect(other.refused).toEqual([]);
  });

  test("a link the renderer cannot use is dropped and replaced after the backoff; a stale one is ignored", async () => {
    const { clock, net, rec, connection, until } = setup({ addrs: ["a:1"] });
    connection.open();
    await until("connected");
    connection.drop(2);
    expect(net.links[0]?.closed).toBeUndefined();
    connection.drop(1);
    expect(net.links[0]?.closed).toBe(1000);
    expect(rec.states.at(-1)).toMatchObject({ kind: "waiting" });
    expect(net.links).toHaveLength(1);
    clock.next();
    await until("connected");
    expect(net.links).toHaveLength(2);
    expect(rec.states.at(-1)).toMatchObject({ kind: "connected", link: 2 });
  });

  test("reconnects try the address that last worked first", async () => {
    const { clock, net, connection, until } = setup({ addrs: ["lan:1", "tailnet:1"] });
    net.infoAnswer = (addr) => (addr === "lan:1" ? new Error("ETIMEDOUT") : info());
    connection.open();
    await until("connected");
    net.links[0]?.drop();
    clock.next();
    await until("connected");
    expect(net.calls).toEqual(["info lan:1", "info tailnet:1", `open tailnet:1 ${SECRET}`, "info tailnet:1", "info lan:1", `open tailnet:1 ${SECRET}`]);
  });

  test("retryNow tries a waiting connection at once", async () => {
    const { clock, net, connection, until } = setup({ addrs: ["a:1"] });
    net.infoAnswer = () => new Error("ENETUNREACH");
    connection.open();
    await until("waiting");
    net.infoAnswer = () => info();
    connection.retryNow();
    await until("connected");
    expect(clock.pending()).toEqual([PING_MS]);
  });

  test("after waking, a live link has to answer soon; a dead one is replaced, and its address with it", async () => {
    const { clock, net, route, connection, until } = setup({ addrs: ["lan:1", "relay:1"] });
    connection.open();
    await until("connected");
    expect(route.target).toEqual({ addr: "lan:1", fingerprint: FP });
    connection.retryNow();
    expect([net.links[0]?.pings, clock.pending()]).toEqual([1, [PROBE_MS]]);
    net.links[0]?.deliver([1]);
    clock.next();
    expect(clock.pending()).toEqual([PING_MS]);

    clock.t += PING_MS;
    net.infoAnswer = (addr) => (addr === "lan:1" ? new Error("EHOSTUNREACH") : info());
    connection.retryNow();
    clock.next();
    expect(net.links[0]?.closed).toBe(1001);
    expect(route.target).toBeUndefined();
    await until("connected");
    expect(route.target).toEqual({ addr: "relay:1", fingerprint: FP });
    connection.close();
    expect(route.target).toBeUndefined();
  });
});

test("explicit LAN beats a saved relay and a stall releases that relay after two seconds", async () => {
  const local = setup({ lanFirst: true, preferred: "b:1" });
  local.connection.open();
  await local.until("connected");
  expect(local.net.calls).toEqual(["info a:1", `open a:1 ${SECRET}`]);
  expect(local.clock.pending()).toEqual([PING_MS]);

  const { net, clock, connection, until } = setup({ lanFirst: true });
  const stall = Promise.withResolvers<ReturnType<typeof info>>();
  net.infoAnswer = (a) => (a === "a:1" ? stall.promise : info());
  connection.open();
  expect(net.calls).toEqual(["info a:1"]);
  expect(clock.next()).toEqual(LAN_CONNECT_MS);
  await until("connected");
  stall.resolve(info());
  expect(net.calls).toEqual(["info a:1", "info b:1", `open b:1 ${SECRET}`]);
  const fast = setup({ lanFirst: true });
  fast.net.infoAnswer = (a) => (a === "a:1" ? new Error("refused") : info());
  fast.connection.open();
  await fast.until("connected");
  expect(fast.route.target?.addr).toBe("b:1");
});
