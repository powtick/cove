import { describe, expect, test } from "bun:test";
import type { Question } from "../src/renderer/src/conversation";
import { questionReply, skipOf } from "../src/renderer/src/data/question-reply";

const questions: Question[] = [
  { id: "q1", header: "", question: "Which season?", options: [{ id: "summer", label: "Summer" }] },
  {
    id: "q2",
    header: "",
    question: "Which drinks?",
    options: [
      { id: "tea", label: "Tea" },
      { id: "coffee", label: "Coffee" },
    ],
    multi: true,
  },
  { id: "q3", header: "", question: "Anything else?", options: [], free: true },
];
const skipped = { picked: [], text: "", skipped: true };

describe("the reply of a question card", () => {
  test("skipped questions are left out; the answered ones keep their options and trimmed words", () => {
    expect(questionReply(questions, [skipped, { picked: [0, 1], text: "", skipped: false }, { picked: [], text: "  short ", skipped: false }])).toEqual({
      answered: 2,
      reply: {
        kind: "question",
        action: "accept",
        answers: [
          { question: "q2", options: ["tea", "coffee"] },
          { question: "q3", text: "short" },
        ],
      },
    });
  });

  test("with no question answered the set is declined without answers", () => {
    expect(questionReply(questions, [skipped, skipped, { picked: [], text: "   ", skipped: false }])).toEqual({ answered: 0, reply: { kind: "question", action: "decline" } });
  });

  test("Skip is × on a lone question, and offered on one of several only where the agent takes skipped questions", () => {
    const card = (n: number, skip?: boolean) => ({ kind: "question" as const, questions: questions.slice(0, n), ...(skip === undefined ? {} : { skip }) });
    expect(skipOf(card(1), "dismiss", "leave out")).toBe("dismiss");
    expect(skipOf(card(2, true), "dismiss", "leave out")).toBe("leave out");
    expect(skipOf(card(2), "dismiss", "leave out")).toBeUndefined();
    expect(skipOf(card(2, false), "dismiss", "leave out")).toBeUndefined();
  });
});
