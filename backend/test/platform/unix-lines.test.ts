import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createBunUnixTransport } from "../../src/platform/socket.js";
import { NODE_TERMINAL_REPLAY_BYTES } from "../../src/shared/constants.js";

test("streams a welcome larger than one read, then hands the next line to the live listener", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cove-lines-"));
  const transport = createBunUnixTransport();
  const replay = "海線".repeat(NODE_TERMINAL_REPLAY_BYTES / 2);
  const server = await transport.listen(join(dir, "terminal.sock"), (peer) => {
    peer.onLine(() => {
      peer.sendLine(replay);
      peer.sendLine("ready");
    });
  });
  try {
    const client = await transport.connect(server.path);
    try {
      const welcome = new Promise<string>((resolve) => {
        const off = client.onLine((line) => {
          off();
          resolve(line);
        });
      });
      client.sendLine("hello");
      expect(await welcome).toBe(replay);
      const next = await new Promise<string>((resolve) => client.onLine(resolve));
      expect(next).toBe("ready");
    } finally {
      client.close();
    }
  } finally {
    await server.stop();
    await rm(dir, { recursive: true, force: true });
  }
});
