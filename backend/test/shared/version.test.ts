import { describe, expect, test } from "bun:test";

import { compareVersions, olderThan } from "../../src/shared/version.js";

describe("compareVersions", () => {
  test.each([
    ["1.4.2", "1.4.10", -1],
    ["1.10.0", "1.9.9", 1],
    ["1.4", "1.4.0", 0],
    ["1.5.0-beta.1", "1.5.0", -1],
    ["1.5.0", "1.5.0-beta.1", 1],
    ["1.5.0-beta.1", "1.5.0-beta.2", -1],
    ["2.0.0-beta.2", "2.0.0-beta.10", -1],
    ["1.0.0-alpha", "1.0.0-alpha.1", -1],
    ["1.0.0-alpha.beta", "1.0.0-alpha.1", 1],
    ["1.0.0-rc.1", "1.0.0-beta.11", 1],
    ["1.0.0-20261201", "1.0.0-20261123", 1],
    ["1.5.0+build.7", "1.5.0", 0],
    ["2.0.0", "10.0.0", -1],
  ])("%p vs %p", (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b))).toBe(sign);
  });

  test("olderThan", () => {
    expect(olderThan("0.9.0", "1.0.0")).toBe(true);
    expect(olderThan("1.0.0", "1.0.0")).toBe(false);
  });
});
