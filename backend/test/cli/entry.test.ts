// Exercise the process boundary, including writes still queued when the command returns.
import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { CliSocketServer } from "../../src/node/cli-socket/server.js";
import { createBunUnixTransport } from "../../src/platform/socket.js";

const entry = new URL("../../src/cli.ts", import.meta.url).pathname;

test("cove get writes a complete JSON response larger than 64 KiB through a pipe", async () => {
  const dir = await mkdtemp("/tmp/cv-pipe-");
  const size = 1024 * 1024;
  const result = { session: { id: "s1" }, items: [{ body: { type: "agent_message", text: "x".repeat(size) } }], interactions: [] };
  const server = new CliSocketServer({
    socketPath: join(dir, "cli.sock"),
    transport: createBunUnixTransport(),
    control: { requestCliCall: async () => result },
  });
  try {
    await server.start();
    // Use a shell pipe between the CLI and cat. Bun's own subprocess stream can mask the short write.
    const child = Bun.spawn(["/bin/bash", "-o", "pipefail", "-c", '"$@" | cat', "cli-pipe", process.execPath, "--conditions=source", entry, "get", "s1", "--json"], {
      env: { HOME: dir, COVE_NODE_DIR: dir },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
    expect(stdout.length).toBeGreaterThan(size);
    expect(JSON.parse(stdout)).toEqual(result);
  } finally {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});

test("a finished hub command exits even with a launcher IPC channel", async () => {
  const child = Bun.spawn([process.execPath, "--conditions=source", entry, "hub", "--help"], {
    ipc: () => undefined,
    serialization: "json",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect(stderr).toBe("");
  expect(code).toBe(0);
  expect(stdout).toContain("cove hub");
});
