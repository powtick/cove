import { expect, test } from "bun:test";
import { beginInteractionSend, clearAnswers, finishInteractionSend, observeInteraction, useAnswers } from "../src/renderer/src/data/interaction-send";
import { scoped } from "../src/renderer/src/data/view";
import { backgroundFixture, context } from "./background-fixture";

const reply = { kind: "permission", optionId: "once" } as const;

test("a moved card shares its pending, failed, retried and accepted answer until that occurrence retires", async () => {
  const snap = (await backgroundFixture()).snapshot();
  const card = snap.interactions[0]!;
  const session = scoped(context.hubId, snap.session.id);
  const attempt = beginInteractionSend(session, card, reply, () => "first")!;
  expect(beginInteractionSend(session, card, reply, () => "other")).toBeUndefined();
  finishInteractionSend(session, attempt, true, { code: "timed_out", reply });
  const failed = useAnswers.getState().get(session)?.failure;
  expect(failed?.code).toBe("timed_out");
  observeInteraction(session, { ...card });
  const retry = beginInteractionSend(session, card, failed!.reply, () => "other")!;
  expect(retry.request).toBe("first");
  finishInteractionSend(session, retry, true);
  expect(beginInteractionSend(session, card, reply, () => "other")).toBeUndefined();
  observeInteraction(session, undefined);
  expect(useAnswers.getState().has(session)).toBe(false);
});

test("a late refusal cannot attach to a new occurrence, to a removed domain or to an unowned card", async () => {
  const snap = (await backgroundFixture()).snapshot();
  const card = snap.interactions[0]!;
  const session = scoped(context.hubId, snap.session.id);
  const next = { ...card, occurrence: "next" };
  const attempt = beginInteractionSend(session, card, reply, () => "first")!;
  observeInteraction(session, next);
  const fresh = beginInteractionSend(session, next, reply, () => "second")!;
  finishInteractionSend(session, attempt, true, { code: "busy", reply });
  expect(useAnswers.getState().get(session)).toEqual(fresh);
  clearAnswers(context.hubId);
  finishInteractionSend(session, fresh, true, { code: "busy", reply });
  expect(useAnswers.getState().has(session)).toBe(false);
  delete card.subagent;
  const unowned = beginInteractionSend(session, card, reply, () => "third")!;
  finishInteractionSend(session, unowned, false);
  expect(useAnswers.getState().has(session)).toBe(false);
  expect(beginInteractionSend(session, { ...card, state: "resolving" }, reply, () => "fourth")).toBeUndefined();
});
