import { expect, onTestFinished, test } from "bun:test";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IdentityStore } from "../../src/node/storage/identity.js";
import { createNodePaths } from "../../src/node/storage/paths.js";
import { TerminalRecords } from "../../src/node/terminal/records.js";
import { NODE_LOCAL_FORMAT_VERSION, UPDATE_RESTART_EXIT } from "../../src/shared/constants.js";
import { SECURE_FILE_MODE } from "../../src/shared/json-file.js";
import { posixHost } from "../support/platform.js";
import { createFixtureCove } from "./helpers.js";
import { FakeByteTransport } from "./terminal-hosts/fake-bytes.js";
import { FakeHcServer } from "./terminal-hosts/fake-hc.js";

const fixture = join(import.meta.dir, "daemon-shutdown-fixture.ts");

async function runDaemon(home: string, hc: FakeHcServer, mode: "upgrade" | "stop" | "remove" | "fail", expected: number) {
  // Forward the child's private Unix socket to the same fake hc across daemon restarts. Each forward is done
  // once its socket has closed and the fake hc side with it: Bun calls `server.close`'s callback before the
  // server side of its sockets closes, so the count of hc connections below waits for these instead.
  const forwards: Promise<void>[] = [];
  const listener = createServer(async (socket) => {
    const dialed = hc.transport.dial(hc.path);
    const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()));
    forwards.push(closed.then(async () => (await dialed).close()));
    const peer = await dialed;
    socket.on("data", (bytes) => peer.write(typeof bytes === "string" ? Buffer.from(bytes) : bytes));
    peer.onData((bytes) => socket.write(bytes));
    peer.onClose(() => socket.end());
  });
  const path = join(home, "hc.sock");
  listener.listen(path);
  await once(listener, "listening");
  try {
    await chmod(path, SECURE_FILE_MODE);
    const child = Bun.spawn([process.execPath, "--conditions=source", fixture, home, mode], {
      env: { HOME: home },
      stdout: "pipe",
      stderr: "pipe",
      // Bound a leaked handle even if the daemon has already removed its signal handlers.
      timeout: 3000,
      killSignal: "SIGKILL",
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect({ code, signal: child.signalCode }, stdout + stderr).toEqual({ code: expected, signal: null });
    if (mode === "fail") expect(stderr).toContain("fixture listen failure");
    expect(stdout).toContain(`daemon returned ${expected}`);
  } finally {
    await new Promise<void>((resolve) => listener.close(() => resolve()));
    await Promise.all(forwards);
  }
  expect(hc.connections.size).toBe(0);
}

async function setup() {
  const home = await mkdtemp(posixHost ? "/tmp/cv-restart-" : join(tmpdir(), "cv-restart-"));
  const hc = new FakeHcServer(new FakeByteTransport());
  onTestFinished(async () => {
    hc.stop();
    await rm(home, { recursive: true, force: true });
  });
  const bin = createFixtureCove(home);
  const paths = createNodePaths(join(home, "node"));
  await new IdentityStore(paths.identityFile).save({
    format: NODE_LOCAL_FORMAT_VERSION,
    device_id: "device",
    host_id: "host",
    credential: "fixture",
    hub: { id: "hub", addrs: ["hub.invalid"], fingerprint: "fixture" },
  });
  return { home, hc, paths, bin };
}

test.skipIf(!posixHost)("a self-update exits naturally and the same terminal survives a failed restart and a clean stop", async () => {
  const { home, hc, paths, bin } = await setup();
  await runDaemon(home, hc, "upgrade", UPDATE_RESTART_EXIT);
  expect(await readFile(bin, "utf8")).toBe("fixture upgrade");
  const [terminal] = hc.terminals.values();
  if (!terminal) throw new Error("missing live terminal");
  expect(hc.detached).toEqual([terminal.address]);
  expect(await new TerminalRecords(paths.terminalsFile).load()).toMatchObject([{ session: "keep", terminal: terminal.address, pid: terminal.pid }]);
  // The CLI listener fails after reattachment. The next start must still find the program.
  await runDaemon(home, hc, "fail", 1);
  expect(hc.detached).toEqual([terminal.address, terminal.address]);
  expect(terminal.state).toBe("live");
  expect(terminal.signals).toEqual([]);

  await runDaemon(home, hc, "stop", 0);
  expect(hc.detached).toEqual([terminal.address, terminal.address, terminal.address]);
  expect(terminal.state).toBe("live");
  expect(terminal.signals).toEqual([]);
});

test("a removed daemon retires its identity and exits naturally", async () => {
  const { home, hc, paths } = await setup();
  await runDaemon(home, hc, "remove", 0);
  expect(await new IdentityStore(paths.identityFile).load()).toBeUndefined();
  expect(hc.calls.some(({ method }) => method === "terminal.list")).toBe(true);
});
