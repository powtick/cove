// TLS to a hub, trusted by its public key alone (docs/architecture/deployment.md): the hub's certificate is
// self-signed, so there is no CA to ask; the client accepts the one key whose SHA-256 it got when it joined
// the domain. The check runs before anything is written, so a credential never reaches a server that
// failed it.

import { createHash, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { connect, type TLSSocket } from "node:tls";

/** The fingerprint did not match; the server is not this domain's hub. */
export class PinError extends Error {
  override readonly name = "PinError";
}

/** SHA-256 of the certificate's public key (DER SPKI) in standard base64: the contract's `Fingerprint`. */
export function spkiFingerprint(certificate: X509Certificate | Uint8Array): string {
  const x509 = certificate instanceof X509Certificate ? certificate : new X509Certificate(certificate);
  const spki = x509.publicKey.export({ type: "spki", format: "der" });
  return createHash("sha256").update(spki).digest("base64");
}

/** The fingerprint of the key the peer presented, or null when it presented none. */
function peerFingerprint(socket: TLSSocket): string | null {
  const x509 = socket.getPeerX509Certificate();
  return x509 ? spkiFingerprint(x509) : null;
}

export interface HostPort {
  readonly host: string;
  readonly port: number;
}

/** A hub address, `host:port` as the contract has it (IPv6 in brackets); null for anything else. */
export function parseAddr(addr: string): HostPort | null {
  const match = /^\[([0-9a-fA-F:.]+)\]:(\d+)$/.exec(addr) ?? /^([^\s:/[\]@?#]+):(\d+)$/.exec(addr);
  if (!match?.[1] || !match[2]) return null;
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return null;
  return { host: match[1], port };
}

/** The `Host` header for `to`. */
export function hostHeader(to: HostPort): string {
  return isIP(to.host) === 6 ? `[${to.host}]:${to.port}` : `${to.host}:${to.port}`;
}

/**
 * A TLS socket to `to` whose certificate's public key hashes to `fingerprint`, or a rejection: PinError on a
 * different key, the socket's own error otherwise. Gives up after `timeoutMs` without progress.
 */
export function openPinned(to: HostPort, fingerprint: string, timeoutMs: number, signal?: AbortSignal): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const socket = connect({
      host: to.host,
      port: to.port,
      // SNI only carries names; the certificate is not checked against it anyway.
      ...(isIP(to.host) === 0 ? { servername: to.host } : {}),
      rejectUnauthorized: false,
      ALPNProtocols: ["http/1.1"],
      minVersion: "TLSv1.2",
    });
    const fail = (error: Error) => {
      socket.destroy();
      reject(error);
    };
    const abort = () => fail(new Error("cancelled"));
    signal?.addEventListener("abort", abort, { once: true });
    socket.once("close", () => signal?.removeEventListener("abort", abort));
    socket.setTimeout(timeoutMs, () => fail(new Error("timed out")));
    // Stays on: a later error destroys the socket, and its new owner hears of it through "close".
    socket.on("error", fail);
    socket.once("secureConnect", () => {
      if (peerFingerprint(socket) !== fingerprint) return fail(new PinError("the hub's key does not match the fingerprint"));
      socket.setTimeout(0);
      resolve(socket);
    });
  });
}
