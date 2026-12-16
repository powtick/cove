// Run the daemon in its own event loop. Only its local sockets and the files under the test home are real.
import { generateKeyPairSync, sign } from "node:crypto";
import { join } from "node:path";
import echo from "@agent-bridge/adapter-echo";
import { runNodeCommand } from "../../src/node/cli.js";
import type { NodeRuntime } from "../../src/node/runtime.js";
import { createFakeWsPair, FakeClock, FakeWsDialer } from "./helpers.js";

const [homeDir, mode] = process.argv.slice(2);
if (!homeDir || !mode) throw new Error("missing daemon fixture arguments");
const target = "0.2.0";
const nodeVersion = mode === "fail" || mode === "stop" ? target : "0.1.0";
const runner = { exec: async () => ({ exitCode: 127, stdout: "", stderr: "", notFound: true }) };
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const binary = Buffer.from("fixture upgrade");
const signature = sign(null, binary, privateKey);
const wsDialer = new FakeWsDialer((options) => {
  const { client, server } = createFakeWsPair(options);
  if (mode === "remove") server.onText(() => server.sendText(JSON.stringify({ type: "node_removed" })));
  return client;
});
const ready = Promise.withResolvers<NodeRuntime>();
const running = runNodeCommand(
  ["run"],
  { homeDir, nodeDir: join(homeDir, "node") },
  {
    nodeVersion,
    selfBin: join(homeDir, "cove"),
    baseEnv: { HOME: homeDir, HC_SOCKET: join(homeDir, "hc.sock") },
    clock: new FakeClock(),
    runner,
    registerSignals(stop) {
      if (mode === "stop") stop("SIGTERM");
      return () => undefined;
    },
    onRuntimeCreated: ready.resolve,
    runtimeOverrides: {
      adapters: [echo],
      catalog: {},
      commandRunner: runner,
      wsDialer,
      readFacts: async () => ({ node_version: nodeVersion, hostname: "fixture", platform: "linux", arch: "x64", os_version: "6", install: "direct" }),
      releasePublicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
      httpClient: { download: async ({ url }) => ({ ok: true, status: 200, bytes: url.endsWith(".sig") ? signature : binary }) },
      probeUpdateBinary: async () => ({ ok: true }),
      ...(mode === "fail" && {
        unixTransport: {
          connect: async () => {
            throw new Error("unexpected connect");
          },
          listen: async () => {
            throw new Error("fixture listen failure");
          },
        },
      }),
    },
  },
);

if (mode === "upgrade") {
  const node = await ready.promise;
  await node.terminals.start({ session: "keep", run: "keep.1", agent: echo.id, program: "fixture", args: [], env: {}, cols: 80, rows: 24 });
  const result = await node.updater.applyUpdate({ version: target });
  if (result.state !== "updating") throw new Error(JSON.stringify(result));
}

// Match the CLI entry point. Returning from the command must be enough for Bun to exit.
process.exitCode = await running.catch((error: unknown) => {
  // An unhandled exception could force the process to exit even with open sockets.
  if (mode !== "fail" || !(error instanceof Error) || error.message !== "fixture listen failure") throw error;
  process.stderr.write(`${error.message}\n`);
  return 1;
});
process.stdout.write(`daemon returned ${process.exitCode}\n`);
