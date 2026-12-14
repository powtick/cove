import { expect, test } from "bun:test";

import { ERRORS } from "../../src/ops/index.js";
import { type ContractPeer, type ContractTarget, expectError, type RpcRequest, rpc, runCase } from "./case.js";
import { CASES } from "./cases.js";
import { ids } from "./fixtures.js";
import { checkPagination } from "./replay.js";
import { continuous } from "./topics.js";

function peer(answer: (request: RpcRequest) => unknown): ContractPeer {
  return { exchange: async (request) => answer(request), drain: () => [], close: async () => undefined };
}

function target(answer: (request: RpcRequest) => unknown): ContractTarget {
  return { open: async () => peer(answer), close: async () => undefined };
}

const success = (id: number, result: unknown) => ({ jsonrpc: "2.0", id, result });

test("the contract runner rejects a response for a different request", async () => {
  const call = rpc(peer((request) => success(request.id + 1, {})));
  await expect(call("_cove/domain/get", {})).rejects.toThrow();
});

test("the contract runner checks a named error's raw wire class and retryability", async () => {
  const call = rpc(
    peer(({ id }) => ({
      jsonrpc: "2.0",
      id,
      error: { code: ERRORS.forbidden.code, message: "fixture", data: { name: "not_found", retryable: false } },
    })),
  );
  const wrong = await call("_cove/device/get", { device: ids.missing });
  expect(() => expectError(wrong, "not_found")).toThrow();
});

test("the contract runner does not turn an invalid result into a valid one", async () => {
  const c = CASES.find((c) => c.op === "device/get" && "result" in c.expect);
  if (c === undefined) throw new Error("missing device/get success case");
  const malformed = target(({ id }) => success(id, { device: { id: ids.personalDevice } }));
  await expect(runCase(malformed, c)).rejects.toThrow();
});

test("pagination fails if the implementation returns the same entry on both pages", async () => {
  const a = { id: "a", provider: "p", name: "first", context_window: 1000, efforts: [], default_effort: null, image_input: false, version: 1 };
  const b = { ...a, id: "b", name: "second" };
  const repeated = target(({ id, params }) => {
    if (Array.isArray(params)) throw new Error("expected page parameters");
    if (params.limit !== 1) return success(id, { items: [a, b] });
    return success(id, params.after === undefined ? { items: [a], next: "second" } : { items: [a] });
  });
  await expect(checkPagination(repeated, "model/list")).rejects.toThrow();
});

test("the replay verifier rejects gaps and duplicate sequence numbers", () => {
  const from = { epoch: 3, seq: 10 };
  expect(continuous([{ cursor: { epoch: 3, seq: 11 }, raw: {} }], from)).toEqual({ epoch: 3, seq: 11 });
  expect(() => continuous([{ cursor: { epoch: 3, seq: 12 }, raw: {} }], from)).toThrow();
  expect(() => continuous([{ cursor: from, raw: {} }], from)).toThrow();
});
