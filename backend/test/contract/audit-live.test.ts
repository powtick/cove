import { expect, test } from "bun:test";
import { CliSocketClient } from "../../src/cli/client.js";
import { parseCliArgs } from "../../src/cli/parse.js";
import { insertAudit } from "../../src/hub/db/repos/audit.js";
import { OPS, opMethod } from "../../src/ops/index.js";
import { createLogger } from "../../src/shared/log.js";
import { RealHubNodeFixture } from "../node/real-hub-fixture.js";
import { readResult } from "./case.js";
import { ids } from "./fixtures.js";

test("cove audit --limit 8 reads a populated log, pages newest first and applies both filters", async () => {
  const f = await RealHubNodeFixture.create();
  const errors: string[] = [];
  try {
    await f.startHub(createLogger({ now: () => f.clock.now(), minLevel: "error", write: (line) => errors.push(line) }));
    const node = await f.startNode();
    await f.waitForLinks(node);
    const cli = new CliSocketClient({ socketPath: f.paths.cliSocketFile, transport: f.unix, scheduler: f.scheduler });
    const audit = async (...args: string[]) => {
      const action = parseCliArgs(["audit", ...args], { resolveCwd: () => f.homeDir, generateRequestId: () => ids.request });
      if (action.kind !== "call") throw new Error("expected an audit call");
      const reply = await cli.call(action);
      if (!reply.ok) throw new Error(JSON.stringify({ error: reply.error.name, errors }));
      return OPS["audit/list"].result.parse(reply.result);
    };
    for (let i = 0; i < 10; i++) {
      await insertAudit(f.db, {
        id: `audit-${i}`,
        at: new Date(f.clock.now()),
        actor: i % 2 ? { kind: "agent", session: ids.secondSession } : { kind: "device", device: ids.personalDevice },
        op: "session/prompt",
        category: "write",
        session: i % 3 === 0 ? ids.session : ids.secondSession,
        target: i % 2 ? ids.personalDevice : ids.linuxDevice,
        ...(i === 9 ? { outcome: "error", error: "forbidden" } : { outcome: "ok" }),
        request_id: `send-${i}`,
      });
    }
    const first = await audit("--limit", "8");
    expect(first.items.map((row) => row.id)).toEqual(["audit-9", "audit-8", "audit-7", "audit-6", "audit-5", "audit-4", "audit-3", "audit-2"]);
    expect(first.items[0]).toMatchObject({
      actor: { kind: "agent", session: ids.secondSession },
      session: ids.session,
      op: "session/prompt",
      outcome: "error",
      error: "forbidden",
      request_id: "send-9",
    });
    expect(first.next).toBeDefined();
    const second = await audit("--after", first.next!, "--limit", "8");
    expect(second.items.map((row) => row.id)).toEqual(["audit-1", "audit-0"]);
    expect(second.next).toBeUndefined();
    const selected = await audit("--session", ids.session, "--target", ids.personalDevice, "--limit", "2");
    expect(selected.items.map((row) => row.id)).toEqual(["audit-9", "audit-3"]);
    expect(selected.next).toBeUndefined();
    expect(await cli.call({ op: "audit/list", params: { after: "bad-cursor" } })).toMatchObject({ ok: false, error: { name: "invalid_params" } });
    const owner = await f.openOwner();
    const peers = readResult(await owner.call(opMethod("session/ops"), { session: ids.session }), OPS["session/ops"].result);
    expect(peers.items.map((row) => row.id)).toEqual(["audit-3"]);
    expect(errors).toEqual([]);
  } finally {
    await f.close();
  }
});
