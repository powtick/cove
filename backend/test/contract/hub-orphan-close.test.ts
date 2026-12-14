import { expect, test } from "bun:test";
import { METHODS } from "@agent-bridge/protocol";
import { COVE_EXT } from "../../src/hub/stamp.js";

import { OPS, opMethod } from "../../src/ops/index.js";
import { useDatabaseTemplate } from "../db/database.js";
import { readResult, rpc } from "./case.js";
import { ids, standard } from "./fixtures.js";
import { hubDatabaseTemplate } from "./hub-database.js";
import { hubTarget } from "./hub-target.js";

const hub = hubTarget(useDatabaseTemplate(hubDatabaseTemplate));

test("an authorized close archives an orphan discovered by the real hub and is idempotent", async () => {
  // The hub has ids.session in its database; the connected Node fixture never opened that session.
  const target = await hub.start(standard, "B4");
  try {
    const owner = await target.open("owner");
    const other = await target.open("other");
    const call = rpc(owner);
    const list = (archived = false) => call(opMethod("session/list"), { archived }).then((reply) => readResult(reply, OPS["session/list"].result).items);
    const params = { session: ids.session, mode: "terminate" };
    expect((await list()).some((row) => row.summary.id === ids.session)).toBe(true);
    // Every paired client sees the same sessions; a close from another connection is still only attempted below.
    const seen = readResult(await rpc(other)(opMethod("session/list"), {}), OPS["session/list"].result);
    expect(seen.items.some((row) => row.summary.id === ids.session)).toBe(true);
    expect((await call("session/close", { ...params, mode: "detach" })).error?.data).toMatchObject({ name: "unknown_session" });
    expect((await list()).some((row) => row.summary.id === ids.session)).toBe(true);

    readResult(await call("session/close", params), METHODS["session/close"].result);
    expect((await list()).some((row) => row.summary.id === ids.session)).toBe(false);
    const archived = (await list(true)).find((row) => row.summary.id === ids.session);
    expect(archived?.archived_at).toBeDefined();
    expect(archived?.summary).toMatchObject({ close: { at: expect.any(String), ext: { [COVE_EXT]: { by: { kind: "device", client: ids.ownerClient, via: "app" } } } } });
    readResult(await call("session/close", params), METHODS["session/close"].result);
    expect((await list(true)).find((row) => row.summary.id === ids.session)?.archived_at).toBe(archived?.archived_at);
  } finally {
    await target.close();
  }
});
