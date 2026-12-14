import { describe, expect, test } from "bun:test";

import { capabilityCases, echoScript, hostedStoreCases, hostedStores, storeSuite } from "../src/index.js";

describe("a store kept at an aggregator keeps the storage rules (the store suite through the store link)", () => {
  const stores = hostedStores();
  for (const c of storeSuite(async () => {
    const store = stores.fresh();
    await (store as unknown as { ready: Promise<void> }).ready;
    return store;
  }))
    test(c.name, c.run);
});

describe("capability suites on echo, its bridge's store kept at an aggregator", () => {
  for (const c of capabilityCases(echoScript, { stores: hostedStores() })) {
    if (c.skip !== undefined) {
      test.skip(`${c.card}: ${c.title} (${c.skip})`, () => undefined);
      continue;
    }
    test(`${c.card}: ${c.title}`, async () => {
      await c.run();
      expect(true).toBe(true);
    });
  }
});

describe("bridge.hosted_store@1: an aggregator that keeps its hosts' stores", () => {
  for (const c of hostedStoreCases()) test(c.title, c.run);
});
