import { COVE_API_VERSION } from "@cove/backend/ops";
// A stand-in hub for the main process's tests: HTTPS on 127.0.0.1 with a self-signed certificate made for
// the run, GET /auth/info, POST /auth/pair and /auth/logout, and GET /abp upgraded to a WebSocket that
// echoes every binary message. It records what reached it, so a test can show what never did.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync, X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLIENT_ROUTES } from "@cove/backend/ops";
import { spkiFingerprint } from "../src/main/pin";
import { acceptKey } from "../src/main/ws";

export interface TestCert {
  readonly key: string;
  readonly cert: string;
  readonly fingerprint: string;
}

/** A fresh EC key and a self-signed certificate for it; openssl signs, as `cove hub setup` does. */
export function makeCert(): TestCert {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const key = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const dir = mkdtempSync(join(tmpdir(), "cove-desktop-test-"));
  try {
    writeFileSync(join(dir, "key.pem"), key);
    execFileSync("openssl", ["req", "-x509", "-new", "-key", join(dir, "key.pem"), "-subj", "/CN=cove-test", "-days", "2", "-out", join(dir, "cert.pem")], {
      stdio: "ignore",
    });
    const cert = readFileSync(join(dir, "cert.pem"), "utf8");
    return { key, cert, fingerprint: spkiFingerprint(new X509Certificate(cert)) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const HUB_ID = "0190a8f0-0000-7000-8000-0000000000aa";
export const CREDENTIAL = "cred-7f3a9c1e5b";
/** The one pairing code this stand-in hub takes; any other is `code_invalid`. */
export const PAIRING_CODE = "cvt_test_pair_0001";
export const CLIENT_ID = "0190a8f0-0000-7000-8000-000000000030";
export const DEVICE_ID = "0190a8f0-0000-7000-8000-000000000031";

export interface HubSettings {
  update?: { path: string; bytes: Uint8Array };
  hubId: string;
  minDesktop: string;
  /** The credential GET /abp takes; anything else gets 401 with `refuse`. */
  credential: string;
  refuse: string;
}

/** Client frames are masked: unmask whole frames from `buf`, leaving a partial one for later. */
function readClientFrames(buf: Buffer): { frames: { opcode: number; payload: Buffer }[]; rest: Buffer } {
  const frames: { opcode: number; payload: Buffer }[] = [];
  let at = 0;
  for (;;) {
    if (buf.length - at < 2) break;
    const opcode = (buf[at] ?? 0) & 0x0f;
    let len = (buf[at + 1] ?? 0) & 0x7f;
    let off = at + 2;
    if (len === 126) {
      if (buf.length - at < 4) break;
      len = buf.readUInt16BE(at + 2);
      off = at + 4;
    } else if (len === 127) {
      if (buf.length - at < 10) break;
      len = Number(buf.readBigUInt64BE(at + 2));
      off = at + 10;
    }
    if (buf.length < off + 4 + len) break;
    const mask = buf.subarray(off, off + 4);
    const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
    for (let i = 0; i < len; i++) payload[i] = (payload[i] ?? 0) ^ (mask[i & 3] ?? 0);
    frames.push({ opcode, payload });
    at = off + 4 + len;
  }
  return { frames, rest: buf.subarray(at) };
}

/** An unmasked server frame. */
export function serverFrame(opcode: number, payload: Uint8Array): Buffer {
  const len = payload.length;
  const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : Buffer.from([0x80 | opcode, 126, len >> 8, len & 0xff]);
  return Buffer.concat([head, payload]);
}

export class TestHub {
  readonly settings: HubSettings;
  /** Every request line and its Authorization header, in order. */
  readonly requests: { line: string; authorization: string | undefined; body: string }[] = [];
  /** Binary messages that reached /abp. */
  readonly received: Buffer[] = [];
  /** Open WebSocket sockets. */
  readonly sockets = new Set<Socket>();
  /** Poked whenever a request or message arrives or a WebSocket closes. */
  readonly changed = new Until();
  readonly #cert: TestCert;
  #server: Server | undefined;
  #port = 0;

  constructor(cert: TestCert, settings: Partial<HubSettings> = {}) {
    this.#cert = cert;
    this.settings = { hubId: HUB_ID, minDesktop: "0.1.0", credential: CREDENTIAL, refuse: "credential_revoked", ...settings };
  }

  get addr(): string {
    return `127.0.0.1:${this.#port}`;
  }

  /** Listens on `port` (0: any); again on the same one after a stop, like a restarted hub. */
  async start(port = this.#port): Promise<void> {
    const server = createServer({ key: this.#cert.key, cert: this.#cert.cert }, (req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk.toString("utf8");
      });
      req.on("end", () => {
        this.requests.push({ line: `${req.method} ${req.url}`, authorization: req.headers.authorization, body });
        this.changed.poke();
        const { update } = this.settings;
        if (update && req.method === "GET" && req.url === update.path) {
          res.writeHead(200, { "content-type": "application/octet-stream" });
          res.end(update.bytes);
          return;
        }
        const [status, json] = this.#answer(`${req.method} ${req.url}`, req.headers.authorization);
        res.writeHead(status, { "content-type": "application/json" });
        res.end(json === undefined ? undefined : JSON.stringify(json));
      });
    });
    server.on("upgrade", (req, socket: Socket) => {
      this.requests.push({ line: `${req.method} ${req.url}`, authorization: req.headers.authorization, body: "" });
      this.changed.poke();
      if (req.headers.authorization !== `Bearer ${this.settings.credential}`) {
        const json = JSON.stringify({ error: { name: this.settings.refuse } });
        socket.end(`HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: ${json.length}\r\n\r\n${json}`);
        return;
      }
      const accept = acceptKey(String(req.headers["sec-websocket-key"]));
      socket.write(`HTTP/1.1 101 Switching Protocols\r\nupgrade: websocket\r\nconnection: Upgrade\r\nsec-websocket-accept: ${accept}\r\n\r\n`);
      this.#echo(socket);
    });
    await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
    const address = server.address();
    this.#port = typeof address === "object" && address ? address.port : 0;
    this.#server = server;
  }

  /** Stops listening and drops every connection, as a hub going down does. */
  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Sends `payload` as one binary message on every open WebSocket. */
  push(payload: Uint8Array): void {
    for (const s of this.sockets) s.write(serverFrame(0x2, payload));
  }

  #answer(line: string, authorization: string | undefined): [number, unknown] {
    const { hubId, minDesktop, credential } = this.settings;
    if (line === "GET /auth/info") {
      return [
        200,
        { hub_id: hubId, domain_name: "Studio", hub_version: "0.2.0", api: { min: COVE_API_VERSION, max: COVE_API_VERSION }, min_client: { desktop: minDesktop, ios: "0.1.0" }, setup_done: true },
      ];
    }
    if (line === "POST /auth/pair") {
      let raw: unknown;
      try {
        raw = JSON.parse(this.requests.at(-1)?.body || "null");
      } catch {
        return [400, { error: { name: "invalid_params" } }];
      }
      const parsed = CLIENT_ROUTES["POST /auth/pair"].request.safeParse(raw);
      if (!parsed.success) return [400, { error: { name: "invalid_params" } }];
      const { code, client } = parsed.data;
      if (code !== PAIRING_CODE) return [400, { error: { name: "code_invalid" } }];
      if (client.app_version < minDesktop) return [400, { error: { name: "client_outdated", min_version: minDesktop } }];
      return [200, { credential, client_id: CLIENT_ID, device_id: DEVICE_ID }];
    }
    if (line === "POST /auth/logout") return authorization === `Bearer ${credential}` ? [204, undefined] : [401, { error: { name: "invalid_credentials" } }];
    return [404, { error: { name: "not_found" } }];
  }

  #echo(socket: Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => {
      this.sockets.delete(socket);
      this.changed.poke();
    });
    socket.on("error", () => socket.destroy());
    let buf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      const { frames, rest } = readClientFrames(Buffer.concat([buf, chunk]));
      buf = Buffer.from(rest);
      for (const f of frames) {
        if (f.opcode === 0x2) {
          this.received.push(f.payload);
          this.changed.poke();
          socket.write(serverFrame(0x2, f.payload));
        } else if (f.opcode === 0x9) socket.write(serverFrame(0xa, f.payload));
        else if (f.opcode === 0x8) socket.end(serverFrame(0x8, f.payload));
      }
    });
  }
}

/** Resolves when `check` holds, checked now and after every `poke`; no clock involved. */
export class Until {
  #waiting: { check: () => boolean; resolve: () => void }[] = [];

  poke(): void {
    this.#waiting = this.#waiting.filter((w) => {
      if (!w.check()) return true;
      w.resolve();
      return false;
    });
  }

  until(check: () => boolean): Promise<void> {
    if (check()) return Promise.resolve();
    return new Promise((resolve) => this.#waiting.push({ check, resolve }));
  }
}
