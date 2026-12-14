// A card stays the same request while moving between the conversation, an Agent and the plan reader.
import type { Interaction } from "@agent-bridge/protocol";
import { create } from "zustand";
import type { InteractionReply } from "./session-actions";
import { unscoped } from "./view";

interface Answer {
  readonly key: string;
  readonly request: string;
  readonly failure?: { code: string; reply: InteractionReply };
}

export const useAnswers = create<ReadonlyMap<string, Answer>>(() => new Map());

export function interactionSendKey(session: string, interaction: Pick<Interaction, "id" | "occurrence">) {
  return JSON.stringify([session, interaction.id, interaction.occurrence]);
}

function replace(session: string, value?: Answer) {
  const next = new Map(useAnswers.getState());
  if (value) next.set(session, value);
  else next.delete(session);
  useAnswers.setState(next, true);
}

/** The same explicit retry keeps the original body and key. A newly chosen answer is a new request. */
export function beginInteractionSend(session: string, interaction: Interaction, reply: InteractionReply, nextId: () => string) {
  if (interaction.state === "resolving") return;
  const key = interactionSendKey(session, interaction);
  const last = useAnswers.getState().get(session);
  if (last?.key === key && !last.failure) return;
  const request = last?.key === key && last.failure?.reply === reply ? last.request : nextId();
  const answer = { key, request };
  replace(session, answer);
  return answer;
}

/** A successful child answer is still busy until the subscription retires its occurrence. */
export function finishInteractionSend(session: string, answer: Answer, owned: boolean, failure?: Answer["failure"]) {
  if (useAnswers.getState().get(session) !== answer) return;
  if (!owned) replace(session);
  else if (failure) replace(session, { ...answer, failure });
}

export function observeInteraction(session: string, interaction: Interaction | undefined) {
  const active = useAnswers.getState().get(session);
  if (active && (!interaction || interactionSendKey(session, interaction) !== active.key)) replace(session);
}

export function clearAnswers(hub: string) {
  for (const session of useAnswers.getState().keys()) if (unscoped(session)?.hub === hub) replace(session);
}
