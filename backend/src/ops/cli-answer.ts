// CLI spelling of an answer. The gateway resolves choice IDs against the addressed occurrence before forwarding ABP.
import { type Answer, type Question, RespondParamsSchema } from "@agent-bridge/protocol";
import * as z from "zod";

export const CliAnswerParamsSchema = RespondParamsSchema.extend({
  choices: z.array(z.string()).optional(),
  texts: z.array(z.string()).optional(),
});

export function questionAnswers(questions: readonly Question[], choices: readonly string[], texts: readonly string[]): Answer[] | undefined {
  const answers: Answer[] = [];
  let option = 0;
  let text = 0;
  for (const q of questions) {
    const options = selectedOptions(q, choices, option);
    option += options.length;
    const value = q.mode === "text" || (q.allow_other && options.length === 0) ? texts[text] : undefined;
    if (value !== undefined) text++;
    if (!options.length && value === undefined && q.required !== false) return undefined;
    answers.push({ question: q.id, ...(options.length && { options }), ...(value !== undefined && { text: value }) });
  }
  return option === choices.length && text === texts.length ? answers : undefined;
}

function selectedOptions(question: Question, choices: readonly string[], start: number): string[] {
  const selected: string[] = [];
  for (const choice of choices.slice(start)) {
    if (!question.options?.some((option) => option.id === choice)) break;
    selected.push(choice);
    if (question.mode !== "multi") break;
  }
  return selected;
}

export function cardRef(id: string, occurrence: string): string {
  return encodeURIComponent(id) + ":" + encodeURIComponent(occurrence);
}

export function parseCardRef(ref: string, occurrence?: string): { interaction: string; occurrence: string } | undefined {
  if (occurrence) return { interaction: ref, occurrence };
  const at = ref.indexOf(":");
  if (at < 1 || at === ref.length - 1) return undefined;
  try {
    return { interaction: decodeURIComponent(ref.slice(0, at)), occurrence: decodeURIComponent(ref.slice(at + 1)) };
  } catch {
    return undefined;
  }
}
