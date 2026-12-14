import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { OPS } from "../../src/ops/index.js";
import { caseProblem } from "./case.js";
import { CASES, hasDeniedCaller, operations, ownerActor, pages, requestWrites } from "./cases.js";
import { operationFixtures } from "./operations.js";
import { type ContractRegistration, registerContract } from "./suite.js";

describe("operation contract fixtures (no server)", () => {
  test("each successful operation fixture uses an allowed caller", () => {
    for (const op of operations) {
      const actor = ownerActor(op);
      const caller = actor === "owner_cli" || actor === "owner_agent" ? "cli" : actor === "owner_task" ? "task" : "client";
      expect(OPS[op].callers, `${op} with ${actor}`).toContain(caller);
    }
  });

  test("all operations have valid, invalid-parameter and wrong-caller cases", () => {
    expect<string[]>([...operations].sort()).toEqual(Object.keys(OPS).sort());
    for (const op of operations) {
      const cases = CASES.filter((c) => c.op === op);
      expect(cases.some((c) => "result" in c.expect)).toBe(true);
      expect(cases.some((c) => "error" in c.expect && c.expect.error === "invalid_params")).toBe(true);
      if (hasDeniedCaller(op)) expect(cases.some((c) => "error" in c.expect && c.expect.error === "forbidden")).toBe(true);
    }
  });

  for (const c of CASES) {
    test(`${c.op}: ${c.title}`, () => expect(caseProblem(c)).toBeUndefined());
  }

  for (const op of pages) {
    test(`${op}: valid page size and opaque continuation inputs`, () => {
      expect(OPS[op].params.safeParse({ ...operationFixtures[op].params, limit: 1, after: "fixture-cursor" }).success).toBe(true);
    });
  }
  for (const op of requestWrites) {
    const { params, different } = operationFixtures[op];
    if (different === undefined) continue;
    test(`${op}: changed input retains the same request id`, () => {
      const changed = { ...params, ...different };
      expect(OPS[op].params.safeParse(changed).success).toBe(true);
      expect(changed.request_id).toBe(params.request_id);
      expect(changed).not.toEqual(params);
    });
  }
});

const adapterPath = Bun.env.COVE_CONTRACT_TARGET;
if (adapterPath !== undefined) {
  const adapter: { default?: ContractRegistration } = await import(pathToFileURL(resolve(adapterPath)).href);
  if (adapter.default === undefined) throw new Error("COVE_CONTRACT_TARGET must export a default ContractRegistration");
  registerContract(adapter.default);
}
