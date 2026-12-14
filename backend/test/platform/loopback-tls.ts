// Real TLS I/O on an ephemeral loopback port. The fresh key is never installed in a trust store.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { spkiFingerprint } from "../../src/platform/crypto.js";

export function makeCertificate() {
  const dir = mkdtempSync(join(tmpdir(), "cove-test-tls-"));
  try {
    const config = join(dir, "openssl.cnf");
    const key = join(dir, "key.pem");
    const cert = join(dir, "cert.pem");
    writeFileSync(config, "[req]\nprompt = no\ndistinguished_name = subject\nx509_extensions = extensions\n[subject]\nCN = cove-loopback.test\n[extensions]\nsubjectAltName = IP:127.0.0.1\n");
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", key, "-out", cert, "-config", config, "-days", "2"], {
      stdio: "ignore",
    });
    return { key: readFileSync(key), cert: readFileSync(cert) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const fixtureBytes = Uint8Array.of(1, 2, 3, 255);
export const fixtureContentType = "application/octet-stream";
export const fixtureDisposition = 'attachment; filename="fixture.bin"';
export const wrongPin = Buffer.alloc(32).toString("base64");

export function startTlsFixture(material = makeCertificate()) {
  const requests: string[] = [];
  const server = Bun.serve<{ closeAfterOpen: boolean }>({
    hostname: "127.0.0.1",
    port: 0,
    development: false,
    tls: material,
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      requests.push(path);
      if ((path === "/socket" || path === "/socket/close") && server.upgrade(request, { data: { closeAfterOpen: path === "/socket/close" } })) return;
      if (path === "/redirect") return new Response(null, { status: 302, headers: { Location: "/download" } });
      if (path === "/node/join" && request.method === "POST") {
        const body = await request.text();
        return new Response(body, { headers: { "Content-Type": "application/json", Connection: "close" } });
      }
      if (path.startsWith("/node/blobs/") && request.method === "PUT") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        return new Response(String(bytes.byteLength), { status: 204, headers: { Connection: "close" } });
      }
      return new Response(fixtureBytes, { headers: { "Content-Disposition": fixtureDisposition, "Content-Type": fixtureContentType, Connection: "close" } });
    },
    websocket: {
      open(peer) {
        if (peer.data.closeAfterOpen) peer.close(1000, "fixture goodbye");
        else peer.send("fixture ready");
      },
      message(peer, data) {
        peer.send(data);
      },
    },
  });
  const authority = `127.0.0.1:${server.port}`;
  return {
    requests,
    https: `https://${authority}/download`,
    join: `https://${authority}/node/join`,
    blob: `https://${authority}/node/blobs/dl-1`,
    redirect: `https://${authority}/redirect`,
    wss: `wss://${authority}/socket`,
    wssClose: `wss://${authority}/socket/close`,
    fingerprint: spkiFingerprint(material.cert),
    close: () => server.stop(true),
  };
}
