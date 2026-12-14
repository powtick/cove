// Use a checked TLS stream for both HTTPS and WSS. Bun's built-in clients can skip the identity
// callback for a self-signed peer when CA enforcement is disabled.
import { type ClientRequest, type OutgoingHttpHeaders, request } from "node:http";
import { isIP } from "node:net";
import { connect, type TLSSocket } from "node:tls";

import { HUB_TRANSPORT_TIMEOUT_MS } from "../shared/constants.js";
import { matchesSpkiFingerprint } from "./crypto.js";

const httpProtocol = "http/1.1";
const tlsPort = 443;

function openPinned(url: URL, fingerprint: string): Promise<TLSSocket> {
  if (url.protocol !== "https:" && url.protocol !== "wss:") return Promise.reject(new Error("a pinned hub connection requires TLS"));
  const host = url.hostname.startsWith("[") ? url.hostname.slice(1, -1) : url.hostname;
  return new Promise((resolve, reject) => {
    const socket = connect({
      host,
      port: url.port ? Number(url.port) : tlsPort,
      ...(isIP(host) === 0 ? { servername: host } : {}),
      // This handshake may accept a self-signed leaf. It is not trusted until the check below succeeds.
      rejectUnauthorized: false,
      minVersion: "TLSv1.2",
      ALPNProtocols: [httpProtocol],
    });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    const timedOut = () => fail(new Error("hub TLS handshake timed out"));
    socket.setTimeout(HUB_TRANSPORT_TIMEOUT_MS, timedOut);
    socket.on("error", fail);
    socket.once("close", () => reject(new Error("hub closed the TLS connection before validation")));
    socket.once("secureConnect", () => {
      try {
        const raw = socket.getPeerCertificate().raw;
        if (!raw || !matchesSpkiFingerprint(raw, fingerprint)) return fail(new Error("hub TLS certificate fingerprint mismatch"));
        if (socket.alpnProtocol && socket.alpnProtocol !== httpProtocol) return fail(new Error("hub did not agree to HTTP/1.1"));
        socket.removeListener("timeout", timedOut);
        socket.setTimeout(0);
        resolve(socket);
      } catch (error) {
        fail(error instanceof Error ? error : new Error("could not check the hub TLS certificate"));
      }
    });
  });
}

/** Starts an HTTP request on the very same TLS socket whose peer SPKI was checked. No agent or pool. */
export async function pinnedRequest<T>(method: "GET" | "POST" | "PUT", url: URL, fingerprint: string, headers: OutgoingHttpHeaders, use: (req: ClientRequest) => Promise<T>): Promise<T> {
  const socket = await openPinned(url, fingerprint);
  try {
    const req = request({
      method,
      path: url.pathname + url.search,
      headers: { ...headers, host: url.host },
      createConnection: () => socket,
    });
    req.setTimeout(HUB_TRANSPORT_TIMEOUT_MS, () => req.destroy(new Error("hub HTTP request timed out")));
    return await use(req);
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

/** Starts reading or upgrading a GET on the very same socket whose peer was checked. No agent or pool. */
export function pinnedGet<T>(url: URL, fingerprint: string, headers: OutgoingHttpHeaders, use: (req: ClientRequest) => Promise<T>): Promise<T> {
  return pinnedRequest("GET", url, fingerprint, headers, use);
}
