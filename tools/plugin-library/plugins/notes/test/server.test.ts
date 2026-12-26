import { expect, test } from "bun:test";

import { due, tick } from "../src/server.ts";

test("goes on after the last minute it sent, without a gap or a double", () => {
  expect(due(null, 600_000)).toEqual([]);
  expect(due("7", 600_000)).toEqual([8, 9, 10]);
  expect(due("10", 600_000)).toEqual([]);
});

test("the same minute is the same event", () => {
  expect(tick(10)).toEqual(tick(10));
  expect(tick(10)).toMatchObject({ id: "tick-10", cursor: "10", at: "1970-01-01T00:10:00.000Z" });
});
