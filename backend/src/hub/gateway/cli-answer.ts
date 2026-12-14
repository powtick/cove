import type { Interaction, JsonObject } from "@agent-bridge/protocol";
import { CliAnswerParamsSchema, questionAnswers } from "../../ops/cli-answer.js";
import type { SqlRunner } from "../../platform/db.js";
import { jsonObject } from "../handlers/context.js";
import { ok, refuse } from "../outcome.js";

export async function cliAnswer(db: SqlRunner, params: JsonObject) {
  const parsed = CliAnswerParamsSchema.safeParse(params);
  if (!parsed.success) return refuse("invalid_params");
  const { choices, texts, ...base } = parsed.data;
  if (base.answers || base.values || (choices === undefined && texts === undefined && base.option === undefined)) return ok(params);
  // Keep resolved occurrences available to idempotent retries. ABP decides first-writer wins and stale occurrences.
  const { rows } = await db.query<{ interaction: string }>(
    "select i.interaction from abp_interactions i join abp_sessions s on s.session=i.session and s.epoch=i.epoch where i.session=$1 and i.id=$2",
    [base.session, base.interaction],
  );
  const raw = rows[0]?.interaction;
  const card: Interaction | undefined = raw === undefined ? undefined : JSON.parse(raw);
  if (!card || card.occurrence !== base.occurrence) {
    if (choices || texts) return refuse("stale_request");
    return ok(params);
  }
  if (card.kind !== "question") return choices || texts ? refuse("invalid_params") : ok(params);
  const { option, ...rest } = base;
  const answers = questionAnswers(card.questions ?? [], choices ?? (option ? [option] : []), texts ?? []);
  return answers ? ok(jsonObject({ ...rest, answers })) : refuse("invalid_params", { message: "use the option IDs and text fields shown by cove get, in question order" });
}
