import { describe, expect, test } from "bun:test";

import { type HubToNode, HubToNodeSchema, type NodeToHub, NodeToHubSchema } from "../../src/ops/node-control.js";

describe("request_status on /node", () => {
  const ask = { type: "request_status", id: "r1", request_ids: ["0193b6a0-req"] };
  const answer = { type: "request_status_result", id: "r1", ok: true, result: { requests: [{ request_id: "0193b6a0-req", state: "done", result: { session: "s1" } }] } };

  test("the hub asks, the node answers", () => {
    expect(HubToNodeSchema.safeParse(ask).success).toBe(true);
    expect(NodeToHubSchema.safeParse(answer).success).toBe(true);
  });

  test("not the other way round", () => {
    expect(NodeToHubSchema.safeParse(ask).success).toBe(false);
    expect(HubToNodeSchema.safeParse(answer).success).toBe(false);
  });
});

/** True only when A and B are the same type. */
type Equal<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;

test("request frames infer exact types, without an index signature", () => {
  const ask: Equal<keyof Extract<HubToNode, { type: "request_status" }>, "type" | "id" | "request_ids"> = true;
  const call: Equal<keyof Extract<NodeToHub, { type: "launch_params" }>, "type" | "id" | "session" | "launch_id"> = true;
  expect([ask, call]).toEqual([true, true]);
});

test("agent file reports preserve future kinds and states", () => {
  const frame: NodeToHub = { type: "agent_files", files: [{ agent: "sample", kind: "future_file", state: "future_state" }] };
  expect(NodeToHubSchema.parse(frame)).toEqual(frame);
});
