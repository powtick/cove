import { expect, test } from "bun:test";

import { createFetchNodeHttpClient } from "../../src/platform/http.js";
import { createNodeJsonPoster } from "../../src/platform/node-join.js";
import { createBunWsDialer } from "../../src/platform/socket.js";
import { fixtureBytes, fixtureContentType, fixtureDisposition, startTlsFixture, wrongPin } from "./loopback-tls.js";

// A fake header exercises the normal production path without using a real credential.
const bearerToken = "loopback-fixture";

test("HTTPS rejects a different key before sending an HTTP request", async () => {
  const tls = startTlsFixture();
  try {
    await expect(createFetchNodeHttpClient().download({ url: tls.https, bearerToken, fingerprint: wrongPin })).rejects.toThrow("fingerprint mismatch");
    expect(tls.requests).toEqual([]);
  } finally {
    await tls.close();
  }
});

test("HTTPS accepts the pinned self-signed key and reads the attachment", async () => {
  const tls = startTlsFixture();
  try {
    await expect(fetch(tls.https)).rejects.toThrow();
    expect(tls.requests).toEqual([]);
    const client = createFetchNodeHttpClient();
    const response = await client.download({ url: tls.https, bearerToken, fingerprint: `sha256//${tls.fingerprint}` });
    expect(response).toEqual({ ok: true, status: 200, bytes: fixtureBytes, contentDisposition: fixtureDisposition, contentType: fixtureContentType });
    await expect(client.download({ url: tls.https, bearerToken, fingerprint: wrongPin })).rejects.toThrow("fingerprint mismatch");
    expect(tls.requests).toEqual(["/download"]);
  } finally {
    await tls.close();
  }
});

test("HTTPS does not follow a pinned download's redirect", async () => {
  const tls = startTlsFixture();
  try {
    const response = await createFetchNodeHttpClient().download({ url: tls.redirect, bearerToken, fingerprint: tls.fingerprint });
    expect(response).toEqual({ ok: false, status: 302 });
    expect(tls.requests).toEqual(["/redirect"]);
  } finally {
    await tls.close();
  }
});

test("WSS rejects a different key before sending the WebSocket upgrade", async () => {
  const tls = startTlsFixture();
  try {
    const opening = createBunWsDialer().dial({ url: tls.wss, bearerToken, fingerprint: wrongPin });
    await expect(opening.then((conn) => conn.close())).rejects.toThrow("fingerprint mismatch");
    expect(tls.requests).toEqual([]);
  } finally {
    await tls.close();
  }
});

test("WSS with the pinned self-signed key carries both text and binary messages", async () => {
  const tls = startTlsFixture();
  try {
    await expect(createBunWsDialer().dial({ url: tls.wss })).rejects.toThrow();
    expect(tls.requests).toEqual([]);
    const conn = await createBunWsDialer().dial({ url: tls.wss, bearerToken, fingerprint: tls.fingerprint });
    try {
      const texts: string[] = [];
      const text = new Promise<string[]>((resolve) => {
        conn.onText((value) => {
          texts.push(value);
          if (texts.length === 2) resolve(texts);
        });
      });
      const large = new Uint8Array(70_000).fill(235);
      const binary = new Promise<Uint8Array>((resolve) => conn.onBinary(resolve));
      conn.sendText("loopback frame");
      conn.sendBinary(large);
      expect(await text).toEqual(["fixture ready", "loopback frame"]);
      expect(await binary).toEqual(large);
      expect(tls.requests).toEqual(["/socket"]);
    } finally {
      conn.close();
    }
  } finally {
    await tls.close();
  }
});

test("POST /node/join verifies hub SPKI fingerprint before sending token bytes", async () => {
  const tls = startTlsFixture();
  try {
    const poster = createNodeJsonPoster();
    await expect(poster.postJson({ url: tls.join, body: { token: "secret-join-tok" }, fingerprint: wrongPin })).rejects.toThrow("fingerprint mismatch");
    expect(tls.requests).toEqual([]);
    const ok = await poster.postJson({ url: tls.join, body: { token: "secret-join-tok" }, fingerprint: tls.fingerprint });
    expect(ok).toEqual({ ok: true, status: 200, body: { token: "secret-join-tok" } });
    expect(tls.requests).toEqual(["/node/join"]);
  } finally {
    await tls.close();
  }
});

test("PUT /node/blobs verifies hub SPKI fingerprint before uploading file bytes", async () => {
  const tls = startTlsFixture();
  try {
    const client = createFetchNodeHttpClient();
    const upload = client.upload;
    expect(upload).toBeDefined();
    if (!upload) return;
    let chunksTaken = 0;
    const body = async function* () {
      chunksTaken += 1;
      yield fixtureBytes.subarray(0, 2);
      chunksTaken += 1;
      yield fixtureBytes.subarray(2);
    };
    await expect(upload({ url: tls.blob, bearerToken, body: body(), size: fixtureBytes.length, fingerprint: wrongPin })).rejects.toThrow("fingerprint mismatch");
    expect(tls.requests).toEqual([]);
    expect(chunksTaken).toBe(0);
    const ok = await upload({ url: tls.blob, bearerToken, body: body(), size: fixtureBytes.length, fingerprint: tls.fingerprint });
    expect(chunksTaken).toBe(2);
    expect(ok).toEqual({ ok: true, status: 204 });
    expect(tls.requests).toEqual(["/node/blobs/dl-1"]);
  } finally {
    await tls.close();
  }
});

test("WSS delivers a close frame sent immediately after upgrade", async () => {
  const tls = startTlsFixture();
  try {
    const conn = await createBunWsDialer().dial({ url: tls.wssClose, bearerToken, fingerprint: tls.fingerprint });
    try {
      const closed = await new Promise((resolve) => conn.onClose(resolve));
      expect(closed).toEqual({ code: 1000, reason: "fixture goodbye" });
    } finally {
      conn.close();
    }
  } finally {
    await tls.close();
  }
});
