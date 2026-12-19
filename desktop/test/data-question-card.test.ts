import { describe, expect, test } from "bun:test";
import { InteractionSchema } from "@agent-bridge/protocol";
import { cardOf } from "../src/renderer/src/data/interaction-card";

const question = InteractionSchema.parse({
  id: "ask",
  rev: 1,
  turn: "t1",
  source: { decoder: "test", decoder_version: "1", channel: "hook" },
  occurrence: "o1",
  kind: "question",
  title: "Questions",
  prompt: "Which season do you prefer?",
  options: [],
  questions: [
    { id: "q1", text: "Which season do you prefer?", mode: "single", options: [{ id: "summer", label: "Summer" }] },
    { id: "q2", text: "Which drink do you prefer?", mode: "single", options: [{ id: "tea", label: "Tea" }] },
  ],
  state: "pending",
  answerable: ["client"],
  created_at: "2026-12-19T00:00:00.000Z",
});

const sessionWith = (params: Record<string, boolean>) => ({ capabilities: { "interaction.question@1": params } });

describe("question card", () => {
  test("a question of several can be skipped only where the agent takes skipped questions", () => {
    expect(cardOf(question, { items: [], session: sessionWith({ multi_question: true, skip_questions: true }) })).toMatchObject({ kind: "question", skip: true });
    for (const session of [sessionWith({ multi_question: true }), undefined]) {
      const card = cardOf(question, { items: [], ...(session ? { session } : {}) });
      expect(card?.kind).toBe("question");
      expect(card && "skip" in card).toBe(false);
    }
  });
});
