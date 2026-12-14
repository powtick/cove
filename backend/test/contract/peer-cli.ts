import { expect } from "bun:test";
import { dirname } from "node:path";
import { runThinCli } from "../../src/cli/index.js";
import type { RealHubNodeFixture } from "../node/real-hub-fixture.js";

/** Run an ordinary command on the caller node, using the production CLI socket protocol. */
export function peerCli(f: RealHubNodeFixture, cwd: string, defaultSession?: string) {
  let seq = 0;
  return async (args: string[], sessionId = defaultSession) => {
    let out = "",
      err = "";
    const code = await runThinCli(
      args,
      { cwd, nodeDir: dirname(f.paths.cliSocketFile), isTTY: false, ...(sessionId && { sessionId }) },
      {
        transport: f.unix,
        scheduler: f.scheduler,
        clock: f.clock,
        generateRequestId: () => `peer-r${++seq}`,
        writeOut: (s) => {
          out += s;
        },
        writeErr: (s) => {
          err += s;
        },
      },
    );
    expect(code, err).toBe(0);
    return JSON.parse(out);
  };
}
