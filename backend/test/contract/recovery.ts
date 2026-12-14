import { expect } from "bun:test";
import * as z from "zod";

import { Id, OPS, opMethod } from "../../src/ops/index.js";
import { HUB_REQUESTS, HubToNodeSchema, type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";
import { type ContractTarget, expectError, readResult, rpc } from "./case.js";
import { branch, ids, path } from "./fixtures.js";
import { operationFixtures } from "./operations.js";

/** The fake node finished this operation before disconnecting, but the hub never got its first reply. */
const localResult = {
  worktree: { id: ids.recoveredWorktree, name: "recovered", path: `${path.home}/recovered`, branch, main: false, live_sessions: 0 },
};

export const RecoveryQuerySchema = HUB_REQUESTS.request_status.params.extend({ type: z.literal("request_status"), id: Id });
export const RecoveryReplySchema = z.object({ type: z.literal("request_status_result"), id: Id, ok: z.literal(true), result: HUB_REQUESTS.request_status.result });

export function recoveryReply(queryId: string): NodeToHub {
  return {
    type: "request_status_result",
    id: queryId,
    ok: true,
    result: { requests: [{ request_id: ids.request, state: "done", result: localResult }] },
  };
}

export async function checkRequestRecovery(target: ContractTarget): Promise<void> {
  if (target.nodeControl === undefined || target.sendNode === undefined) throw new Error("request recovery needs a controllable in-process node link");
  const node = target.nodeControl(ids.personalDevice);
  const peer = await target.open("owner");
  try {
    const call = rpc(peer);
    const method = opMethod("worktree/create");
    const params = operationFixtures["worktree/create"].params;
    const get = async () => readResult(await call(opMethod("request/get"), { request_id: ids.request }), OPS["request/get"].result);

    const inFlight = call(method, params);
    const dispatched = HubToNodeSchema.parse(
      await Promise.race([
        node.waitFor("op_call"),
        inFlight.then(() => {
          throw new Error("the operation answered before the simulated node disconnected");
        }),
      ]),
    );
    expect(dispatched).toMatchObject({ type: "op_call", op: "worktree/create", request_id: ids.request });
    await node.setConnected(false);
    expectError(await inFlight, "result_unknown", { request_id: ids.request });
    expect(await get()).toMatchObject({ state: "unknown", op: method });
    expectError(await call(method, params), "result_unknown", { request_id: ids.request });

    await node.setConnected(true);
    const query = RecoveryQuerySchema.parse(HubToNodeSchema.parse(await node.waitFor("request_status")));
    expect(query.request_ids).toEqual([ids.request]);
    expect(await get()).toMatchObject({ state: "unknown", op: method });

    await target.sendNode(ids.personalDevice, NodeToHubSchema.parse(recoveryReply(query.id)));
    const reconciled = await get();
    expect(reconciled.state).toBe("done");
    expect(reconciled.op).toBe(method);
    expect(reconciled.result).toEqual(localResult);

    const replay = await call(method, params);
    expect(readResult(replay, OPS["worktree/create"].result)).toEqual(localResult);
    const mutations = node
      .trace()
      .map((frame) => HubToNodeSchema.parse(frame))
      .filter((frame) => frame.type === "op_call" && frame.op === "worktree/create");
    expect(mutations).toHaveLength(1);
  } finally {
    await peer.close();
  }
}
