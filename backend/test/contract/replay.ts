import { expect } from "bun:test";
import { type JsonObject, type JsonValue, JsonValueSchema } from "@agent-bridge/protocol";
import * as z from "zod";

import { OPS, type OpName, type OpSpec, opMethod } from "../../src/ops/index.js";
import { PAGE_MAX_LIMIT } from "../../src/shared/constants.js";
import { type ContractTarget, expectError, readResult, rpc } from "./case.js";
import { ownerActor } from "./cases.js";
import { operationFixtures } from "./operations.js";

const table: Readonly<Record<OpName, OpSpec>> = OPS;
const page = z.object({ items: z.array(JsonValueSchema), next: z.string().min(1).optional() });

/** A fixture includes at least two distinct visible entries of this query and fits in one maximum-sized page. */
export async function checkPagination(target: ContractTarget, op: OpName): Promise<void> {
  const peer = await target.open(ownerActor(op));
  try {
    const call = rpc(peer);
    const params: JsonObject = operationFixtures[op].params;
    const entries = async (limit: number, after?: string) => {
      const reply = await call(opMethod(op), { ...params, limit, ...(after === undefined ? {} : { after }) });
      readResult(reply, table[op].result);
      const parsed = page.parse(reply.result);
      expect(parsed.items.length).toBeLessThanOrEqual(limit);
      return parsed;
    };

    const full = await entries(PAGE_MAX_LIMIT);
    expect(full.next).toBeUndefined();
    expect(full.items.length).toBeGreaterThan(1);
    expect(new Set(full.items.map((item) => JSON.stringify(item))).size).toBe(full.items.length);

    let after: string | undefined;
    const used = new Set<string>();
    const items: JsonValue[] = [];
    for (let i = 0; i < full.items.length; i++) {
      const current = await entries(1, after);
      expect(current.items).toHaveLength(1);
      items.push(...current.items);
      if (i + 1 < full.items.length) {
        const next = current.next;
        if (next === undefined) throw new Error(`page ${i + 1} ended before all entries arrived`);
        expect(used.has(next)).toBe(false);
        used.add(next);
        after = next;
      } else expect(current.next).toBeUndefined();
    }
    expect(items).toEqual(full.items);
  } finally {
    await peer.close();
  }
}

export async function checkIdempotency(target: ContractTarget, op: OpName): Promise<void> {
  const peer = await target.open(ownerActor(op));
  try {
    const { params, different } = operationFixtures[op];
    const call = rpc(peer);
    const method = opMethod(op);
    const first = await call(method, params);
    readResult(first, table[op].result);
    const repeated = await call(method, params);
    if (table[op].secret_result) {
      // The secret was shown once and never kept: the repeat cannot get it back.
      expectError(repeated, "result_unknown", { request_id: String(params.request_id) });
    } else {
      readResult(repeated, table[op].result);
      expect(repeated.result).toEqual(first.result);
    }
    if (different !== undefined) expectError(await call(method, { ...params, ...different }), "idempotency_mismatch");
  } finally {
    await peer.close();
  }
}
