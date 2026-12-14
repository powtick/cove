import { describe, expect, test } from "bun:test";
import { METHODS } from "@agent-bridge/protocol";

import { ABP_POLICY, HelloParamsSchema, OPS, type OpSpec, TOPICS, WatchParamsSchema } from "../../src/ops/index.js";
import { NodeToHubSchema } from "../../src/ops/node-control.js";
import { COVE_API_VERSION } from "../../src/shared/constants.js";
import { abpMethods, abpParams } from "./gateway.js";
import { topicFixtures, topicNames } from "./topic-fixtures.js";

describe("subscription and gateway fixtures (no server)", () => {
  test("the subscription fixtures cover every topic", () => {
    expect<string[]>([...topicNames].sort()).toEqual(Object.keys(TOPICS).sort());
  });
  const table: Readonly<Record<string, OpSpec>> = OPS;
  const abp: Readonly<Record<string, { params: OpSpec["params"] }>> = METHODS;
  for (const topic of topicNames) {
    test(`${topic}: key and both mutation inputs fit the contract`, () => {
      const fixture = topicFixtures[topic];
      expect(fixture.key !== undefined).toBe(TOPICS[topic].keyed);
      expect(WatchParamsSchema.safeParse({ subscriptions: [{ topic, ...(fixture.key === undefined ? {} : { key: fixture.key }) }] }).success).toBe(true);
      expect(fixture.latest !== undefined).toBe(!("initial" in TOPICS[topic]));
      for (const { action } of [...fixture.steps, ...(fixture.clientSteps ?? [])]) {
        if ("device" in action) expect(NodeToHubSchema.safeParse(action.message).success).toBe(true);
        else {
          const method = action.method;
          const schema = method.startsWith("_cove/") ? table[method.slice("_cove/".length)]?.params : abp[method]?.params;
          expect(schema?.safeParse(action.params).success).toBe(true);
        }
      }
    });
  }

  test("the gateway fixtures cover all ABP methods", () => {
    expect<string[]>([...abpMethods].sort()).toEqual(Object.keys(ABP_POLICY).sort());
    expect(HelloParamsSchema.safeParse({ api: [COVE_API_VERSION], client: { kind: "desktop", version: "9.0.0" } }).success).toBe(true);
  });
  for (const method of abpMethods) test(`${method}: gateway input is valid ABP`, () => expect(METHODS[method].params.safeParse(abpParams[method]).success).toBe(true));
});
