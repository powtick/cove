import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer } from "node:net";
import { authInfo, HubHttpError, logout, openAbp, pair } from "../src/main/http";
import { hostHeader, openPinned, PinError, parseAddr } from "../src/main/pin";
import { CREDENTIAL, HUB_ID, makeCert, PAIRING_CODE, TestHub, Until } from "./hub-server";

const cert = makeCert();
const hub = new TestHub(cert);
const wrong = Buffer.alloc(32, 0xab).toString("base64");

beforeAll(() => hub.start());
afterAll(() => hub.stop());

describe("addresses and fingerprints", () => {
  test("an address is host:port, IPv6 in brackets", () => {
    expect(parseAddr("hub.local:47600")).toEqual({ host: "hub.local", port: 47600 });
    expect(parseAddr("[fd7a::1]:47600")).toEqual({ host: "fd7a::1", port: 47600 });
    expect(hostHeader({ host: "fd7a::1", port: 1 })).toBe("[fd7a::1]:1");
    const bad = ["hub.local", "https://hub.local:1", "hub.local:1/abp", "u@hub.local:1", " hub.local:1", "a:0", "a:70000", "fd7a::1:1", ""];
    for (const addr of bad) expect(parseAddr(addr)).toBeNull();
  });

  test("the fingerprint is the contract's: SHA-256 of the key's SPKI in standard base64", () => {
    expect(cert.fingerprint).toMatch(/^[A-Za-z0-9+/]{43}=$/);
  });
});

describe("pinned TLS", () => {
  test("the hub's self-signed key is taken on its fingerprint alone", async () => {
    const to = parseAddr(hub.addr);
    if (!to) throw new Error("address");
    const socket = await openPinned(to, cert.fingerprint, 5000);
    expect(socket.authorized).toBe(false);
    socket.destroy();
  });

  test("another fingerprint is refused before anything is sent", async () => {
    const before = hub.requests.length;
    const to = parseAddr(hub.addr);
    if (!to) throw new Error("address");
    expect(openPinned(to, wrong, 5000)).rejects.toBeInstanceOf(PinError);
    expect(upgradeWith(wrong)).rejects.toBeInstanceOf(PinError);
    expect(logout({ addr: hub.addr, fingerprint: wrong }, CREDENTIAL)).rejects.toBeInstanceOf(PinError);
    // The refusals above all settle before this request, which goes through to show the hub was listening.
    await authInfo({ addr: hub.addr, fingerprint: cert.fingerprint });
    expect(hub.requests.slice(before).map((r) => r.line)).toEqual(["GET /auth/info"]);
  });

  test("a server that hangs up before the handshake fails at once, not at the timeout", async () => {
    const rude = createServer((socket) => socket.end());
    await new Promise<void>((resolve) => rude.listen(0, "127.0.0.1", resolve));
    const address = rude.address();
    if (address === null || typeof address === "string") throw new Error("address");
    // An hour of timeout: only the socket's own error on the early close can settle this within the test's limit.
    await expect(openPinned({ host: "127.0.0.1", port: address.port }, cert.fingerprint, 3_600_000)).rejects.toThrow("before secure TLS connection");
    rude.close();
  });
});

function upgradeWith(fingerprint: string) {
  const handlers = { message: () => undefined, activity: () => undefined, closed: () => undefined };
  return openAbp({ addr: hub.addr, fingerprint }, CREDENTIAL, handlers);
}

describe("requests", () => {
  const target = () => ({ addr: hub.addr, fingerprint: cert.fingerprint });

  test("GET /auth/info carries no credential and comes back parsed", async () => {
    const info = await authInfo(target());
    expect(info.hub_id).toBe(HUB_ID);
    expect(info.min_client.desktop).toBe("0.1.0");
    expect(hub.requests.at(-1)).toMatchObject({ line: "GET /auth/info", authorization: undefined });
  });

  test("POST /auth/pair sends the contract's body and returns the credential to the main process", async () => {
    const client = { kind: "desktop", app_version: "0.1.0", device_name: "mac", platform: "macos", os_version: "26.1" } as const;
    const paired = await pair(target(), { code: PAIRING_CODE, client });
    expect(paired.credential).toBe(CREDENTIAL);
    expect(paired.client_id).toBeString();
    expect(paired.device_id).toBeString();
    expect(JSON.parse(hub.requests.at(-1)?.body ?? "")).toEqual({ code: PAIRING_CODE, client });
  });

  test("a used-up code comes back as `code_invalid`", async () => {
    const client = { kind: "desktop", app_version: "0.1.0", device_name: "mac", platform: "macos", os_version: "26.1" } as const;
    const refused = pair(target(), { code: "cvt_nope", client });
    expect(refused).rejects.toMatchObject({ status: 400, error: "code_invalid" });
    await refused.catch(() => undefined);
  });

  test("the credential rides in the Authorization header", async () => {
    await logout(target(), CREDENTIAL);
    expect(hub.requests.at(-1)).toMatchObject({ line: "POST /auth/logout", authorization: `Bearer ${CREDENTIAL}` });
  });

  test("a refusal comes back with the contract's error name", async () => {
    const refused = logout(target(), "stale");
    expect(refused).rejects.toBeInstanceOf(HubHttpError);
    expect(refused).rejects.toMatchObject({ status: 401, error: "invalid_credentials" });
    await refused.catch(() => undefined);
  });
});

describe("GET /abp", () => {
  test("upgrades to a WebSocket that carries bytes both ways untouched", async () => {
    const got: number[][] = [];
    const seen = new Until();
    const link = await openAbp({ addr: hub.addr, fingerprint: cert.fingerprint }, CREDENTIAL, {
      message: (bytes) => {
        got.push([...bytes]);
        seen.poke();
      },
      activity: () => undefined,
      closed: () => undefined,
    });
    link.start();
    expect(link.send(Uint8Array.from([0, 1, 2, 255]))).toBe(true);
    await seen.until(() => got.length === 1);
    expect(got).toEqual([[0, 1, 2, 255]]);
    expect(hub.received.at(-1)).toEqual(Buffer.from([0, 1, 2, 255]));
    link.close();
  });

  test("a refused credential is a 401 with its name, not a WebSocket", async () => {
    const handlers = { message: () => undefined, activity: () => undefined, closed: () => undefined };
    const refused = openAbp({ addr: hub.addr, fingerprint: cert.fingerprint }, "stale", handlers);
    expect(refused).rejects.toMatchObject({ status: 401, error: "credential_revoked" });
    await refused.catch(() => undefined);
  });
});
