// Standalone diagnostic for Bun itself, separate from Cove's pinning regression tests.
// Run with `bun backend/test/platform/bun-tls-probe.ts`; this contacts only ephemeral loopback listeners.
import { matchesSpkiFingerprint } from "../../src/platform/crypto.js";
import { startTlsFixture, wrongPin } from "./loopback-tls.js";

let supportsPinning = true;
for (const protocol of ["https", "wss"] as const) {
  for (const policy of ["system_ca", "correct_pin", "wrong_pin"] as const) {
    const server = startTlsFixture();
    try {
      let callbackCalls = 0;
      const expected = policy === "correct_pin" ? server.fingerprint : wrongPin;
      const options =
        policy === "system_ca"
          ? {}
          : {
              tls: {
                rejectUnauthorized: false,
                checkServerIdentity(_host: string, cert: { raw?: Buffer }) {
                  callbackCalls += 1;
                  return cert.raw && matchesSpkiFingerprint(cert.raw, expected) ? undefined : new Error("unexpected certificate fingerprint");
                },
              },
            };
      const accepted =
        protocol === "https"
          ? await fetch(server.https, options).then(
              async (response) => {
                await response.arrayBuffer();
                return response.ok;
              },
              () => false,
            )
          : await new Promise<boolean>((resolve) => {
              const socket = new WebSocket(server.wss, options);
              socket.addEventListener("open", () => {
                socket.close();
                resolve(true);
              });
              socket.addEventListener("error", () => resolve(false));
              socket.addEventListener("close", () => resolve(false));
            });
      process.stdout.write(`${JSON.stringify({ bun: Bun.version, protocol, policy, callback_calls: callbackCalls, accepted, requests: server.requests.length })}\n`);
      const shouldAccept = policy === "correct_pin";
      if (accepted !== shouldAccept || (policy !== "system_ca" && callbackCalls === 0) || server.requests.length !== Number(shouldAccept)) supportsPinning = false;
    } finally {
      await server.close();
    }
  }
}
if (!supportsPinning) process.exitCode = 1;
