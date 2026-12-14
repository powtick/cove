// HTTPS + WSS Bun server wrapping `MockHub` with a self-signed TLS certificate and SPKI fingerprint.
import { connectLink as makeConnectLink } from "@cove/backend/ops";

import { MockHub } from "./hub.js";
import { MOCK_DEFAULTS, type SeedOptions } from "./seed.js";
import { ensureSelfSignedTls, type TlsMaterial } from "./tls.js";

export interface MockServerOptions extends Omit<SeedOptions, "addrs" | "fingerprint"> {
  readonly host?: string;
  readonly port?: number;
  /** Serve plain HTTP/WS instead of HTTPS/WSS when explicitly set to `false` (default `true`). */
  readonly tls?: boolean;
  /** Persistent directory for the self-signed cert/key so restarting keeps the same fingerprint. */
  readonly certDir?: string;
}

export interface RunningMockHub {
  readonly hub: MockHub;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly wsUrl: string;
  readonly fingerprint: string;
  readonly pinnedPubKey?: string;
  readonly connectLink: string;
  stop(): Promise<void>;
}

interface WsData {
  connId?: string;
  cred: NonNullable<Extract<ReturnType<MockHub["authenticate"]>, { ok: true }>["cred"]>;
}

/** Starts the development mock hub listener (HTTPS + WSS by default). */
export function startMockHub(options: MockServerOptions = {}): RunningMockHub {
  const host = options.host ?? MOCK_DEFAULTS.host;
  const requestedPort = options.port ?? MOCK_DEFAULTS.port;
  const useTls = options.tls !== false;
  const tlsMaterial: TlsMaterial | undefined = useTls
    ? ensureSelfSignedTls({
        ...(options.certDir === undefined ? {} : { certDir: options.certDir }),
        extraHosts: host === "0.0.0.0" || host === "::" ? [] : [host],
      })
    : undefined;

  const scheme = useTls ? "https" : "http";
  const wsScheme = useTls ? "wss" : "ws";
  const hub = new MockHub({
    ...options,
    ...(tlsMaterial ? { fingerprint: tlsMaterial.fingerprint } : {}),
    ...(options.certDir === undefined ? {} : { persistDir: options.certDir }),
  });

  const server = Bun.serve<WsData>({
    hostname: host,
    port: requestedPort,
    development: false,
    ...(tlsMaterial ? { tls: { cert: tlsMaterial.certPem, key: tlsMaterial.keyPem } } : {}),
    fetch(request, srv) {
      const url = new URL(request.url);
      if (url.pathname === "/abp") {
        const auth = hub.authenticate(request);
        if (!auth.ok) return auth.response;
        const upgraded = srv.upgrade(request, { data: { cred: auth.cred } });
        return upgraded ? undefined : new Response("WebSocket upgrade expected\n", { status: 426 });
      }
      if (url.pathname === "/notify" && request.method.toUpperCase() === "GET") {
        const auth = hub.authenticate(request);
        if (!auth.ok) return auth.response;
        return hub.createNotifyResponse(auth.cred);
      }
      return hub.handleHttp(request, srv.requestIP(request)?.address);
    },
    websocket: {
      open(ws) {
        ws.data.connId = hub.openClient(ws.data.cred, {
          send: (bytes) => {
            ws.send(bytes);
          },
          close: (reason) => {
            ws.close(1000, reason.slice(0, 120));
          },
        });
      },
      message(ws, message) {
        if (!ws.data.connId) return;
        if (typeof message !== "string") {
          hub.onClientBytes(ws.data.connId, new Uint8Array(message));
        }
      },
      close(ws) {
        if (ws.data.connId) hub.closeClient(ws.data.connId);
      },
    },
  });

  const boundPort = server.port ?? requestedPort;
  const shownHost = host === "0.0.0.0" || host === "::" ? MOCK_DEFAULTS.host : host;
  const authority = `${shownHost.includes(":") && !shownHost.startsWith("[") ? `[${shownHost}]` : shownHost}:${boundPort}`;
  const url = `${scheme}://${authority}`;
  const wsUrl = `${wsScheme}://${authority}/abp`;
  hub.state.domain = { ...hub.state.domain, addrs: [authority] };
  const { hub_id, addrs, fingerprint } = hub.state.domain;
  // The startup link carries a seeded one-time pairing code (a client asks for a fresh one with `client/create_pairing`).
  const pairingCode = [...hub.state.pairingCodes.values()].find((c) => !c.used)?.code;
  const connectLink = makeConnectLink({ hub_id, addrs, fingerprint, ...(pairingCode === undefined ? {} : { code: pairingCode }) });

  return {
    hub,
    host: shownHost,
    port: boundPort,
    url,
    wsUrl,
    fingerprint,
    ...(tlsMaterial ? { pinnedPubKey: tlsMaterial.pinnedPubKey } : {}),
    connectLink,
    async stop() {
      hub.announceRestart();
      await server.stop(true);
      tlsMaterial?.cleanup();
    },
  };
}
