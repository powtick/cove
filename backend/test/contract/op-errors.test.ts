import { expect, spyOn, test } from "bun:test";
import { CliSocketClient } from "../../src/cli/client.js";
import { OP_HANDLERS } from "../../src/hub/gateway/ops.js";
import { refuse } from "../../src/hub/outcome.js";
import { SQL_STATE } from "../../src/platform/db.js";
import { createLogger } from "../../src/shared/log.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { ids } from "./fixtures.js";

test("each internal operation failure logs one safe cause with the CLI request id", async () => {
  const f = await RealHubNodeFixture.create();
  const lines: string[] = [];
  const log = createLogger({ now: () => f.clock.now(), minLevel: "error", write: (line) => lines.push(line) });
  try {
    await f.startHub(log);
    const node = await f.startNode();
    await f.waitForLinks(node);
    const cli = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const handler = spyOn(OP_HANDLERS, "get");
    try {
      handler
        .mockReturnValueOnce(undefined)
        .mockReturnValueOnce(async () => refuse("internal", { message: "private body" }))
        .mockReturnValueOnce(async () => {
          throw Object.assign(new Error("Bearer private-token\nprivate body"), { code: "EIO" });
        });
      for (const code of ["op_handler_missing", "op_returned_internal", "EIO"]) {
        const result = await cli.call({ op: "audit/list", params: { limit: 8, session: ids.session } });
        expect(result).toMatchObject({ ok: false, error: { name: "internal" } });
        const request = f.wire.up.filter((frame) => frame.type === "cli_call").at(-1);
        if (request?.type !== "cli_call") throw new Error("missing forwarded request");
        expect(lines).toHaveLength(1);
        const line = lines.shift()!;
        expect(line).not.toContain("private");
        expect(JSON.parse(line)).toMatchObject({ level: "error", event: "op_failed", op: "audit/list", request_id: request.id, session: ids.session, code });
      }
      handler.mockReturnValueOnce(async () => {
        throw Object.assign(new Error("lock contention"), { errno: SQL_STATE.deadlockDetected });
      });
      expect(await cli.call({ op: "audit/list", params: {} })).toMatchObject({ ok: false, error: { name: "db_busy" } });
      expect(lines).toEqual([]);
    } finally {
      handler.mockRestore();
    }
  } finally {
    await f.close();
  }
});
