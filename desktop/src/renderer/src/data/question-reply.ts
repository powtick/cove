// The reply a question card sends (components §8): the answered questions only, as skipping them at the agent's
// terminal leaves them out, or `decline` when none was answered. Pure: the card keeps the drafts.

import type { Card, Question } from "../conversation";
import type { InteractionReply, QuestionReplyAnswer } from "./session-actions";

/** One question on the card: the options picked (by index), what was written, whether it was skipped. */
export interface QuestionDraft {
  readonly picked: readonly number[];
  readonly text: string;
  readonly skipped: boolean;
}

export const hasAnswer = (d: QuestionDraft): boolean => d.picked.length > 0 || d.text.trim() !== "";

/** `answered` counts the questions with an answer; the reply carries those of them that have ABP ids. */
export function questionReply(questions: readonly Question[], drafts: readonly QuestionDraft[]): { reply: Extract<InteractionReply, { kind: "question" }>; answered: number } {
  const given = drafts.map((d) => !d.skipped && hasAnswer(d));
  const answers: QuestionReplyAnswer[] = drafts.flatMap((d, idx) => {
    const q = questions[idx];
    if (!q?.id || !given[idx]) return [];
    const text = d.text.trim();
    const options = d.picked.map((k) => q.options[k]?.id).filter((id): id is string => typeof id === "string");
    return [{ question: q.id, ...(options.length > 0 ? { options } : {}), ...(text ? { text } : {}) }];
  });
  const answered = given.filter(Boolean).length;
  return { answered, reply: { kind: "question", action: answered === 0 ? "decline" : "accept", ...(answers.length > 0 ? { answers } : {}) } };
}

/** “Skip”: × on a lone question; on one of several, leaving it out where the agent takes that (`card.skip`), else none. */
export const skipOf = <T>(card: Extract<Card, { kind: "question" }>, dismiss: T, leaveOut: T): T | undefined => (card.questions.length === 1 ? dismiss : card.skip === true ? leaveOut : undefined);
