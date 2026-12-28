// Where a finished conversation opens (design/components.md §6): the same cases as CoveKit's FinalAnswerTests.
import { expect, test } from "bun:test";
import type { Block } from "../src/renderer/src/conversation";
import { answerStart } from "../src/renderer/src/detail/final-answer";

const reply = (block: Block) => ({ kind: "reply", block });
const said = reply({ md: "Text" });
const plan = reply({ plan: { title: "Plan", markdown: "# Plan" } });
const notice = { ...reply({ md: "Hook ran" }), notice: true as const };
const empty = reply({ md: "" });
const failed = reply({ error: { code: "api_error", detail: [] } });
const steps = { kind: "fold" };

test("starts at the first of the last replies and plans", () => {
  expect(answerStart([said, steps, said, plan])).toBe(2);
  expect(answerStart([said, said, steps])).toBe(0);
  expect(answerStart([steps, said, empty])).toBe(1);
});

test("notices and empty replies do not part it", () => {
  expect(answerStart([notice, said, notice, empty, said, notice])).toBe(1);
  expect(answerStart([notice])).toBe(-1);
});

test("there is none without an answer", () => {
  expect(answerStart([])).toBe(-1);
  expect(answerStart([steps])).toBe(-1);
  expect(answerStart([said, failed])).toBe(-1);
});
