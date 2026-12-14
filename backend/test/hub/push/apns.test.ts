import { expect, test } from "bun:test";
import { generateKeyPairSync, verify } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { connect, createServer, type IncomingHttpHeaders, type ServerHttp2Stream } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runHubCommand } from "../../../src/hub/boot/command.js";
import { Apns } from "../../../src/platform/apns.js";
import { loadApnsKey } from "../../../src/platform/apns-key.js";
import { pushId, sealPush } from "../../../src/platform/push-encryption.js";
import type { PushBody, PushMessage } from "../../../src/shared/schemas/push.js";

const location = { domain: "domain", session: "session", request: "card", occurrence: "one" };
const message: PushMessage = { ...location, id: pushId(location), kind: "pending", action: "posted", key_id: "key-1" };
const body: PushBody = { title: "Title", device: "Node", preview: "Question?" };
const sequence = (start: number, size: number) => Uint8Array.from({ length: size }, (_, i) => start + i);
const recipient = Buffer.from("NYBy1jZYgNGu6jKa35EhODhR7SGijjt16WXQ0s0WYlQ=", "base64");

// Reference for the iOS extension. The sender uses OpenSSL primitives; this reader uses WebCrypto.
async function decryptPush(input: PushMessage, secret: Uint8Array) {
  const sealed = input.sealed!;
  const raw = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b656e04220420", "hex"), secret]);
  const own = await crypto.subtle.importKey("pkcs8", pkcs8, "X25519", false, ["deriveBits"]);
  const peer = await crypto.subtle.importKey("raw", raw(sealed.ephemeral_key), "X25519", false, []);
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: peer }, own, 256);
  const ikm = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const text = new TextEncoder();
  const key = await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: raw(sealed.salt), info: text.encode("cove.push.v1") }, ikm, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const aad = text.encode(JSON.stringify([input.id, input.kind, input.action, input.key_id, input.previous_id ?? null]));
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw(sealed.nonce), additionalData: aad }, key, raw(sealed.ciphertext));
  return JSON.parse(new TextDecoder().decode(clear));
}

test("X25519 / HKDF / GCM interop vector and authenticated routing", async () => {
  const parts = [sequence(0, 32), sequence(64, 32), sequence(0, 12)];
  const sealed = sealPush(message, body, recipient, () => parts.shift()!);
  expect(message.id).toBe("fba9482e7c553f72d17ea09504a6b932bf37178a8f659c0f8e214a2502d438ee");
  expect(sealed.ephemeral_key).toBe("j0DFrbaPJWJK5bIU6nZ6bslNgp09e14a0bpvPiE4KF8=");
  expect(sealed.ciphertext).toBe("vuheNOc9m9pXa7BbfiHV/jdt1NxNFY9FirYtLsc+UdFhr2mz13PhG28mtpHdvLyb7dNTC9CzNV3TQo1Sxz8zUWH+vX0o1MI=");
  expect(await decryptPush({ ...message, sealed }, sequence(32, 32))).toEqual(body);
  await expect(decryptPush({ ...message, sealed, key_id: "other" }, sequence(32, 32))).rejects.toThrow();
});

test("the CLI imports a protected p8; local HTTP/2 receives signed alerts and quiet withdrawals in both environments", async () => {
  await using cleanup = new AsyncDisposableStack();
  const dir = await mkdtemp(join(tmpdir(), "cove-apns-"));
  cleanup.defer(() => rm(dir, { force: true, recursive: true }));
  const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const pem = pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const file = join(dir, "input.p8");
  await writeFile(file, pem);
  const output: string[] = [];
  const control = { version: "1", isTTY: false, out: (s: string) => output.push(s), stopRequested: Promise.resolve() };
  const runImport = (...args: string[]) => runHubCommand(["apns", "import", "--data", dir, ...args], { home: dir, values: {}, inherited: {} }, control);
  expect(await runImport()).toBe(2);
  expect(await runImport("--file", file)).toBe(0);
  const stored = join(dir, "apns", "key.p8");
  expect((await stat(stored)).mode & 0o777).toBe(0o600);
  await writeFile(file, "invalid");
  expect(await runImport("--file", file)).toBe(1);
  expect(await readFile(stored, "utf8")).toBe(pem);
  expect(output.join("")).not.toContain("PRIVATE KEY");
  const requests: { headers: IncomingHttpHeaders; body: string }[] = [];
  const server = createServer();
  server.on("stream", (stream: ServerHttp2Stream, headers: IncomingHttpHeaders) => {
    let data = "";
    stream.setEncoding("utf8");
    stream.on("data", (s: string) => {
      data += s;
    });
    stream.on("end", () => {
      requests.push({ headers, body: data });
      const invalid = headers["apns-push-type"] === "background";
      stream.respond({ ":status": invalid ? 410 : 200 });
      stream.end(invalid ? JSON.stringify({ reason: "Unregistered", timestamp: 1234 }) : "");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.defer(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected loopback port");
  const origins: string[] = [];
  const clock = 1_800_000_000_000;
  const apns = new Apns(
    { team_id: "A123456789", key_id: "B123456789", bundle_id: "test.cove" },
    await loadApnsKey(join(dir, "apns")),
    () => clock,
    (n) => sequence(0, n),
    (origin) => {
      origins.push(origin);
      return connect(`http://127.0.0.1:${address.port}`);
    },
  );
  cleanup.defer(() => apns.close());
  const target = { token: "cafebeef", environment: "sandbox", public_key: recipient, key_id: "key-1" } as const;
  expect(await apns.send(target, { message, body, sound: true })).toEqual({ invalid: false });
  expect(await apns.send({ ...target, environment: "production" }, { message: { ...message, action: "withdrawn" }, body, sound: false })).toEqual({ invalid: true, timestamp: 1234 });
  expect(origins).toEqual(["https://api.sandbox.push.apple.com", "https://api.push.apple.com"]);
  const first = requests[0]!;
  expect(first.headers).toMatchObject({ ":path": "/3/device/cafebeef", "apns-topic": "test.cove", "apns-push-type": "alert", "apns-priority": "10", "apns-collapse-id": message.id });
  const [header, claims, signature] = String(first.headers.authorization).slice(7).split(".");
  expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "ES256", kid: "B123456789" });
  expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({ iss: "A123456789", iat: clock / 1000 });
  expect(verify("sha256", Buffer.from(`${header}.${claims}`), { key: pair.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true);
  expect(first.body).not.toContain("Question?");
  const alert = JSON.parse(first.body);
  expect(alert.aps).not.toHaveProperty("category");
  expect(await decryptPush(alert.cove, sequence(32, 32))).toEqual(body);
  expect(JSON.parse(requests[1]!.body)).toMatchObject({ aps: { "content-available": 1 }, cove: { ...location, action: "withdrawn" } });
});
