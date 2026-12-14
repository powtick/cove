import { expect, test } from "bun:test";

import { OPS } from "../../src/ops/index.js";
import { HubToNodeSchema, NodeToHubSchema } from "../../src/ops/node-control.js";
import { ids } from "./fixtures.js";
import { RecoveryQuerySchema, RecoveryReplySchema, recoveryReply } from "./recovery.js";

test("the recovery fixture returns a worktree result on the node's reply to the hub query", () => {
  const query = RecoveryQuerySchema.parse(HubToNodeSchema.parse({ type: "request_status", id: ids.secondRequest, request_ids: [ids.request] }));
  const reply = RecoveryReplySchema.parse(NodeToHubSchema.parse(recoveryReply(ids.secondRequest)));
  expect(reply.id).toBe(query.id);
  expect(reply.result.requests.map((entry) => entry.request_id)).toEqual(query.request_ids);
  expect(reply.result.requests[0]?.state).toBe("done");
  expect(OPS["worktree/create"].result.safeParse(reply.result.requests[0]?.result).success).toBe(true);
});
