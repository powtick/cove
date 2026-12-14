import { describe, expect, test } from "bun:test";

import { hubCases } from "../src/index.js";

describe("bridge.hosts@1: the aggregator with several echo bridges", () => {
  for (const c of hubCases()) {
    test(c.title, async () => {
      await c.run();
      expect(true).toBe(true);
    });
  }
});
