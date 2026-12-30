// Broken downloads over real TLS: the hub's own answer to a range, and a server that drops the connection half way.
import { expect, test } from "bun:test";
import { createServer, type TLSSocket } from "node:tls";

import { type ReleaseStore, serveRelease } from "../../src/hub/updates/releases.js";
import { spkiFingerprint } from "../../src/platform/crypto.js";
import { createFetchNodeHttpClient, PartialBody } from "../../src/platform/http.js";
import { createBunWsDialer } from "../../src/platform/socket.js";
import { runDetached } from "../../src/shared/detached.js";
import { makeCertificate, startTlsFixture } from "./loopback-tls.js";

const material = makeCertificate();
const fingerprint = spkiFingerprint(material.cert);
const path = "/releases/1.2.3/windows-x64/cove";
const file = Buffer.from("0123456789abcdef");

const store: ReleaseStore = {
  readFile: async () => file,
  size: async () => file.length,
  openDownload: async (_file, from = 0) => new Blob([file.subarray(from)]).stream(),
};

/** Answers with the head and `cut` bytes of the body as the hub makes them, then lets the socket drop. */
async function startHub(cuts: number[], serve = serveRelease) {
  const ranges: (string | undefined)[] = [];
  const answer = async (socket: TLSSocket, head: string) => {
    const range = /^range: (.*)\r$/im.exec(head)?.[1];
    ranges.push(range);
    const response = await serve(store, path, range);
    const body = Buffer.from(await response.arrayBuffer());
    const lines = [...response.headers].map(([name, value]) => `${name}: ${value}\r\n`).join("");
    socket.write(`HTTP/1.1 ${response.status} x\r\n${lines}content-length: ${body.length}\r\nconnection: close\r\n\r\n`);
    const cut = cuts.shift();
    if (cut === undefined) socket.end(body);
    else socket.write(body.subarray(0, cut), () => setImmediate(() => socket.destroy()));
  };
  const server = createServer(material, (socket) => {
    socket.on("error", () => undefined);
    socket.once("data", (head) => runDetached("resume_fixture", answer(socket, head.toString("latin1"))));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  return {
    ranges,
    url: `https://127.0.0.1:${address.port}${path}`,
    [Symbol.asyncDispose]: async () => {
      server.close();
    },
  };
}

test("a download that broke asks for the rest only, and the file is whole", async () => {
  await using hub = await startHub([5, 3]);
  const http = createFetchNodeHttpClient();
  const partial = new PartialBody();
  const request = { url: hub.url, fingerprint, partial };
  await expect(http.download(request)).rejects.toThrow();
  expect(partial.size).toBe(5);
  await expect(http.download(request)).rejects.toThrow();
  expect(partial.size).toBe(8);
  const done = await http.download(request);
  expect(done).toMatchObject({ ok: true, status: 206 });
  expect(Buffer.from(done.bytes ?? []).toString()).toBe(file.toString());
  expect(hub.ranges).toEqual([undefined, "bytes=5-", "bytes=8-"]);
  // Only the end of the answer was missing.
  expect(await http.download(request)).toMatchObject({ ok: true, status: 416, bytes: new Uint8Array(file) });
});

test("a hub that knows no ranges sends the file again from the start", async () => {
  await using hub = await startHub([5], (files, name) => serveRelease(files, name));
  const http = createFetchNodeHttpClient();
  const partial = new PartialBody();
  const request = { url: hub.url, fingerprint, partial };
  await expect(http.download(request)).rejects.toThrow();
  const done = await http.download(request);
  expect(done).toMatchObject({ ok: true, status: 200 });
  expect(Buffer.from(done.bytes ?? []).toString()).toBe(file.toString());
});

test("other ranges are ignored, and one past the end says how long the file is", async () => {
  for (const range of [null, "bytes=0-", "bytes=-4", "bytes=2-4", "bytes=1-,3-", "items=2-"]) {
    const response = await serveRelease(store, path, range);
    expect([range, response.status, await response.text()]).toEqual([range, 200, file.toString()]);
  }
  const past = await serveRelease(store, path, "bytes=16-");
  expect([past.status, past.headers.get("content-range")]).toEqual([416, "bytes */16"]);
});

test("a dial that is given up ends at once, even at an address that never answers", async () => {
  // Accepts the connection and says nothing, as a dead route through a proxy does.
  const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data: () => undefined } });
  const abort = new AbortController();
  const dialing = createBunWsDialer().dial({ url: `wss://127.0.0.1:${silent.port}/node`, fingerprint, signal: abort.signal });
  abort.abort();
  await expect(dialing).rejects.toThrow("given up");
  silent.stop(true);
});

test("a hub answers a ping, which shows as activity", async () => {
  const tls = startTlsFixture(material);
  const conn = await createBunWsDialer().dial({ url: tls.wss, fingerprint });
  try {
    await new Promise<void>((resolve) => conn.onText(() => resolve()));
    const answered = new Promise<string>((resolve) => conn.onActivity?.(() => resolve("active")));
    conn.ping?.();
    expect(await answered).toBe("active");
  } finally {
    conn.close();
    await tls.close();
  }
});
