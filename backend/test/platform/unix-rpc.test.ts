import { expect, test } from "bun:test";
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBunCommandRunner } from "../../src/platform/process.js";
import { callUnixRpc, listenUnixRpc } from "../../src/platform/unix-rpc.js";
import { posixHost } from "../support/platform.js";

test.skipIf(!posixHost)("takes over a stale Unix socket, never a live socket or a non-socket, and cleans up on stop", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cove-rpc-"));
  const path = join(dir, "admin.sock");
  try {
    await writeFile(path, "do not unlink");
    await expect(listenUnixRpc(path, async () => ({}))).rejects.toThrow("not a socket");
    expect(await readFile(path, "utf8")).toBe("do not unlink");
    await rm(path);
    // Closing a raw Unix socket does not unlink the filesystem entry, just like an abruptly stopped process.
    const stale = await createBunCommandRunner().exec("python3", ["-c", "import socket, sys\nwith socket.socket(socket.AF_UNIX) as s:\n s.bind(sys.argv[1])", path]);
    expect(stale.exitCode, stale.stderr).toBe(0);
    expect((await lstat(path)).isSocket()).toBe(true);

    await chmod(dir, 0o755);
    const listener = await listenUnixRpc(path, async (text) => JSON.parse(text));
    try {
      expect((await lstat(dir)).mode & 0o777).toBe(0o700);
      expect((await lstat(path)).mode & 0o777).toBe(0o600);
      await expect(listenUnixRpc(path, async () => ({}))).rejects.toThrow("already in use");
      expect(JSON.parse(await callUnixRpc(path, { message: "海" }))).toEqual({ message: "海" });
    } finally {
      await listener.stop();
    }
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
