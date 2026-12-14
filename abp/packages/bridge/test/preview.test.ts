import { expect, test } from "bun:test";
import { previewTargetKey, previewToken } from "../src/preview.js";

test("a replay can match a new event number only for the same preview target", () => {
  const cursor = { epoch: 1, seq: 7 };
  const token = previewToken("session/rewind", cursor, "turn.2");
  const next = previewToken("session/rewind", { ...cursor, seq: 8 }, "turn.2");
  const key = (value: string) => previewTargetKey("session/rewind", value);
  expect(next).not.toBe(token);
  expect(key(token)).toBeDefined();
  expect(key(next)).toBe(key(token));
  expect(key(previewToken("session/rewind", { ...cursor, epoch: 2 }, "turn.2"))).not.toBe(key(token));
  expect(key(previewToken("session/rewind", cursor, "turn.3"))).not.toBe(key(token));
  expect(key(previewToken("session/fork", cursor, "turn.2"))).toBeUndefined();
  expect(previewTargetKey("session/fork", previewToken("session/fork", cursor))).toBeDefined();
});
